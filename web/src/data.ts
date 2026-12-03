import bs58 from "bs58";
import {
  PROGRAM_ID,
  bytesToHex,
  decodeReceiptAccount,
  decodeVault,
  sha256Hex,
  hexToBytes,
  type ReceiptAccount,
  type VaultAccount,
  type TeeAttestation,
} from "@glass-box/shared";

export interface Bundle {
  version: 1;
  network: string;
  vault: string;
  nonce: string;
  status: "Hold" | "Executed" | "Blocked";
  blockReason: number;
  blockReasonText: string;
  ref: string;
  receiptAddress?: string;
  payloadHex: string;
  evidenceRoot: string;
  rationaleHash: string;
  modelHash: string;
  rationaleJson: string;
  evidence: import("@glass-box/shared").Evidence[];
  x402PaidAtomic: string;
  createdAt: string;
  policy?: Record<string, any>;
}

export interface Source {
  label: string;
  vault: string;
  network: string;
  rpc?: string;
  list(): Promise<string[]>; // nonces, newest first
  bundle(nonce: string): Promise<Bundle>;
  /** Agent key -> Intel TDX attestation, for agents that ran in a TEE. */
  attestations(): Promise<Record<string, TeeAttestation>>;
}

const BASE = import.meta.env.BASE_URL;

/** Snapshot published with the site (web/public/demo), exported by `pnpm export-demo`. */
export async function staticSource(): Promise<Source | undefined> {
  const res = await fetch(`${BASE}demo/index.json`);
  if (!res.ok) return undefined;
  const idx = await res.json();
  return {
    label: idx.label ?? "Published snapshot",
    vault: idx.vault,
    network: idx.network,
    rpc: idx.rpc,
    list: async () => idx.nonces,
    bundle: async (n) => (await fetch(`${BASE}demo/${idx.vault}/${n}.json`)).json(),
    attestations: async () => {
      const r = await fetch(`${BASE}demo/attestations.json`);
      return r.ok ? r.json() : {};
    },
  };
}

/** A running agent's evidence API (agent --serve). */
export async function apiSource(api: string): Promise<Source> {
  const root = api.replace(/\/$/, "");
  const vault = await (await fetch(`${root}/vault`)).json();
  return {
    label: `Agent API ${new URL(root).host}`,
    vault: vault.address,
    network: "live",
    list: async () => ((await (await fetch(`${root}/bundles/${vault.address}`)).json()) as { nonce: string }[]).map((x) => x.nonce),
    bundle: async (n) => (await fetch(`${root}/bundles/${vault.address}/${n}`)).json(),
    attestations: async () => {
      const a = await (await fetch(`${root}/attestation`)).json();
      if (a.kind !== "tdx" || !a.attestation) return {};
      return { [a.agent]: { agent: a.agent, quoteHex: a.attestation.quoteHex, quoteHash: a.attestation.quoteHash, measurement: a.attestation.measurement, app: a.app } };
    },
  };
}

export const RPC = {
  devnet: "https://api.devnet.solana.com",
} as Record<string, string>;

async function rpc(url: string, method: string, params: unknown[]) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function fetchVault(url: string, vault: string): Promise<VaultAccount | undefined> {
  const r = await rpc(url, "getAccountInfo", [vault, { encoding: "base64", commitment: "confirmed" }]);
  return r.value ? decodeVault(b64(r.value.data[0])) : undefined;
}

/** Cross-checks a bundle against the Receipt account the program wrote. */
export interface ChainCheck {
  found: boolean;
  ownerOk: boolean;
  payloadHashOk: boolean;
  rootOk: boolean;
  statusOk: boolean;
  receipt?: ReceiptAccount;
  slot?: bigint;
}

const STATUS = ["Hold", "Executed", "Blocked"] as const;

export async function checkOnchain(url: string, b: Bundle): Promise<ChainCheck> {
  if (!b.receiptAddress) return { found: false, ownerOk: false, payloadHashOk: false, rootOk: false, statusOk: false };
  const r = await rpc(url, "getAccountInfo", [b.receiptAddress, { encoding: "base64", commitment: "confirmed" }]);
  if (!r.value) return { found: false, ownerOk: false, payloadHashOk: false, rootOk: false, statusOk: false };
  const acct = decodeReceiptAccount(b64(r.value.data[0]));
  return {
    found: true,
    ownerOk: r.value.owner === PROGRAM_ID,
    payloadHashOk: bytesToHex(acct.payloadHash) === sha256Hex(hexToBytes(b.payloadHex)),
    rootOk: bytesToHex(acct.evidenceRoot) === b.evidenceRoot,
    statusOk: STATUS[acct.status] === b.status && acct.blockReason === b.blockReason && acct.vault === b.vault && String(acct.nonce) === b.nonce,
    receipt: acct,
    slot: acct.slot,
  };
}

/** Every receipt the program holds for a vault (to spot receipts with no published bundle). */
export async function listOnchainReceipts(url: string, vault: string): Promise<ReceiptAccount[]> {
  const r = await rpc(url, "getProgramAccounts", [
    PROGRAM_ID,
    { encoding: "base64", commitment: "confirmed", filters: [{ dataSize: 326 }, { memcmp: { offset: 8, bytes: vault } }] },
  ]);
  return (r as any[]).map((x) => decodeReceiptAccount(b64(x.account.data[0]))).sort((a, b) => Number(b.nonce - a.nonce));
}

export const short = (s: string, n = 4) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
export const explorer = (kind: "tx" | "address", id: string, network: string) =>
  `https://explorer.solana.com/${kind}/${id}${network === "devnet" ? "?cluster=devnet" : ""}`;
export const isBase58Key = (s: string) => {
  try { return bs58.decode(s).length === 32; } catch { return false; }
};
