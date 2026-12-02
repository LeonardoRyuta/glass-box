import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  Action,
  BlockReason,
  checkPolicy,
  decodeReceipt,
  sha256Hex,
  type Policy,
  type VaultAccount,
} from "@glass-box/shared";
import type { TransactionSigner } from "@solana/kit";
import type { GlassBoxChain } from "./chain.js";

export type Status = "Hold" | "Executed" | "Blocked";

export interface VaultView {
  address: string;
  agent: string;
  policy: Policy;
  paused: boolean;
  nonce: bigint;
  dayStart: bigint;
  spentTodayUsdMicros: bigint;
  holdings: { mint: string; amount: bigint }[];
  counts: { executed: bigint; blocked: bigint; holds: bigint };
  attestationMode: "dev" | "owner-registered" | "verifier-attested";
}

export interface SubmitResult {
  status: Status;
  blockReason: BlockReason;
  /** Transaction signature (chain) or "local:<nonce>". */
  ref: string;
  receiptAddress?: string;
}

export interface VaultBackend {
  readonly kind: "chain" | "local";
  view(): Promise<VaultView>;
  submit(payload: Uint8Array): Promise<SubmitResult>;
}

const MAX_HOLDINGS = 8;
const DAY = 86_400n;

function fromAccount(address: string, v: VaultAccount): VaultView {
  return {
    address,
    agent: v.agent,
    policy: v.policy,
    paused: v.paused,
    nonce: v.nonce,
    dayStart: v.dayStart,
    spentTodayUsdMicros: v.spentTodayUsdMicros,
    holdings: v.holdings,
    counts: { executed: v.executed, blocked: v.blocked, holds: v.holds },
    attestationMode: (["dev", "owner-registered", "verifier-attested"] as const)[v.attestation.mode],
  };
}

/** The real thing: the glass_box program on devnet enforces the policy. */
export class ChainVault implements VaultBackend {
  readonly kind = "chain";
  constructor(private chain: GlassBoxChain, private address: string, private agent: TransactionSigner) {}

  async view(): Promise<VaultView> {
    const v = await this.chain.fetchVault(this.address);
    if (!v) throw new Error(`vault ${this.address} not found on chain`);
    return fromAccount(this.address, v);
  }

  async submit(payload: Uint8Array): Promise<SubmitResult> {
    const p = decodeReceipt(payload);
    const { receipt, ix } = await this.chain.submitReceipt(this.agent, this.address, p.nonce, payload);
    const ref = await this.chain.send(this.agent, [ix]);
    const r = await this.chain.fetchReceipt(receipt);
    if (!r) throw new Error(`receipt ${receipt} missing after confirmed tx ${ref}`);
    const status = (["Hold", "Executed", "Blocked"] as const)[r.status];
    return { status, blockReason: r.blockReason as BlockReason, ref, receiptAddress: receipt };
  }
}

/**
 * Offline stand-in that applies the exact rules of `submit_receipt` in
 * programs/glass_box/src/lib.rs, persisted to a JSON file. Used for the keyless demo
 * and tests; receipts it produces are labelled "local" everywhere.
 */
export class LocalVault implements VaultBackend {
  readonly kind = "local";
  private s: VaultView;

  constructor(private file: string, init: { address: string; agent: string; policy: Policy; fund: { mint: string; amount: bigint }[] }) {
    if (existsSync(file)) {
      this.s = JSON.parse(readFileSync(file, "utf8"), (_, v) => (typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
    } else {
      this.s = {
        address: init.address,
        agent: init.agent,
        policy: init.policy,
        paused: false,
        nonce: 0n,
        dayStart: BigInt(Math.floor(Date.now() / 1000)),
        spentTodayUsdMicros: 0n,
        holdings: init.fund.map((f) => ({ ...f })),
        counts: { executed: 0n, blocked: 0n, holds: 0n },
        attestationMode: "dev",
      };
      this.save();
    }
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.s, (_, v) => (typeof v === "bigint" ? `${v}n` : v), 2));
  }

  async view(): Promise<VaultView> {
    return structuredClone(this.s);
  }

  setPaused(paused: boolean) {
    this.s.paused = paused;
    this.save();
  }

  async submit(payload: Uint8Array): Promise<SubmitResult> {
    const p = decodeReceipt(payload);
    const s = this.s;
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (p.vault !== s.address) throw new Error("WrongVault");
    if (p.agent !== s.agent) throw new Error("WrongAgent");
    if (p.nonce !== s.nonce + 1n) throw new Error("BadNonce");
    const age = now > p.timestamp ? now - p.timestamp : p.timestamp - now;
    if (age > BigInt(s.policy.maxReceiptAgeSecs)) throw new Error("StaleReceipt");
    if (p.action !== Action.Hold) {
      if (p.inputMint === p.outputMint) throw new Error("BadPayload");
      if (p.inputMint !== s.policy.baseMint && p.outputMint !== s.policy.baseMint) throw new Error("BadPayload");
    }
    const bal = s.holdings.find((h) => h.mint === p.inputMint)?.amount ?? 0n;
    let reason = checkPolicy(s.policy, p, { dayStart: s.dayStart, spentTodayUsdMicros: s.spentTodayUsdMicros, paused: s.paused }, bal);
    const hasSlot = s.holdings.some((h) => h.mint === p.outputMint) || s.holdings.length < MAX_HOLDINGS;
    if (reason === BlockReason.None && p.action !== Action.Hold && !hasSlot) reason = BlockReason.HoldingsFull;

    let status: Status;
    if (p.action === Action.Hold) {
      s.counts.holds++;
      status = "Hold";
    } else if (reason !== BlockReason.None) {
      s.counts.blocked++;
      status = "Blocked";
    } else {
      if (p.timestamp - s.dayStart >= DAY) {
        s.dayStart = p.timestamp;
        s.spentTodayUsdMicros = 0n;
      }
      s.spentTodayUsdMicros += p.notionalUsdMicros;
      const inH = s.holdings.find((h) => h.mint === p.inputMint)!;
      inH.amount -= p.amountIn;
      const outH = s.holdings.find((h) => h.mint === p.outputMint);
      if (outH) outH.amount += p.quoteOut;
      else s.holdings.push({ mint: p.outputMint, amount: p.quoteOut });
      s.holdings = s.holdings.filter((h) => h.amount > 0n);
      s.counts.executed++;
      status = "Executed";
    }
    s.nonce = p.nonce;
    this.save();
    return { status, blockReason: reason, ref: `local:${p.nonce}:${sha256Hex(payload).slice(0, 16)}` };
  }
}
