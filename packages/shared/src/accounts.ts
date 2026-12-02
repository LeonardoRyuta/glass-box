import { sha256 } from "@noble/hashes/sha2.js";
import bs58 from "bs58";
import type { Policy } from "./policy.js";

/**
 * Borsh layouts of the glass_box program's accounts and instruction data.
 * Hand-written (no IDL client) so both the agent and the browser verifier can
 * decode accounts with zero extra dependencies. Mirrors programs/glass_box/src/state.rs.
 */
export const PROGRAM_ID = "61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8";

const te = new TextEncoder();
export const accountDiscriminator = (name: string) => sha256(te.encode(`account:${name}`)).slice(0, 8);
export const ixDiscriminator = (name: string) => sha256(te.encode(`global:${name}`)).slice(0, 8);

export enum AttestationMode {
  Dev = 0,
  OwnerRegistered = 1,
  VerifierAttested = 2,
}
export enum ReceiptStatus {
  Hold = 0,
  Executed = 1,
  Blocked = 2,
}

export interface VaultAccount {
  owner: string;
  vaultId: bigint;
  agent: string;
  attestation: {
    mode: AttestationMode;
    teeType: number;
    measurement: Uint8Array;
    quoteHash: Uint8Array;
    verifier: string;
    expiresAt: bigint;
  };
  policy: Policy;
  paused: boolean;
  nonce: bigint;
  dayStart: bigint;
  spentTodayUsdMicros: bigint;
  executed: bigint;
  blocked: bigint;
  holds: bigint;
  holdings: { mint: string; amount: bigint }[];
  createdAt: bigint;
  bump: number;
}

export interface ReceiptAccount {
  vault: string;
  agent: string;
  nonce: bigint;
  timestamp: bigint;
  slot: bigint;
  status: ReceiptStatus;
  blockReason: number;
  inputMint: string;
  outputMint: string;
  amountIn: bigint;
  quoteOut: bigint;
  cgExpectedOut: bigint;
  notionalUsdMicros: bigint;
  deviationBps: number;
  attestationMode: AttestationMode;
  payloadHash: Uint8Array;
  evidenceRoot: Uint8Array;
  rationaleHash: Uint8Array;
  modelHash: Uint8Array;
  bump: number;
}

class Reader {
  o = 0;
  private dv: DataView;
  constructor(private b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u8() { return this.b[this.o++]; }
  bool() { return this.u8() !== 0; }
  u16() { const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  u32() { const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.o, true); this.o += 8; return v; }
  i64() { const v = this.dv.getBigInt64(this.o, true); this.o += 8; return v; }
  bytes(n: number) { const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }
  key() { return bs58.encode(this.bytes(32)); }
}

class Writer {
  private parts: number[] = [];
  u8(v: number) { this.parts.push(v & 0xff); return this; }
  bool(v: boolean) { return this.u8(v ? 1 : 0); }
  u16(v: number) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return this.raw(b); }
  u32(v: number) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return this.raw(b); }
  u64(v: bigint) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v, true); return this.raw(b); }
  i64(v: bigint) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, v, true); return this.raw(b); }
  raw(b: Uint8Array) { for (const x of b) this.parts.push(x); return this; }
  key(k: string) { const b = bs58.decode(k); if (b.length !== 32) throw new Error(`bad pubkey ${k}`); return this.raw(b); }
  vec(b: Uint8Array) { return this.u32(b.length).raw(b); }
  done() { return Uint8Array.from(this.parts); }
}

const ZERO_KEY = "11111111111111111111111111111111";
export const MAX_ALLOWED = 8;
export const MAX_HOLDINGS = 8;

function checkDisc(data: Uint8Array, name: string) {
  const d = accountDiscriminator(name);
  for (let i = 0; i < 8; i++) if (data[i] !== d[i]) throw new Error(`not a ${name} account`);
}

function readPolicy(r: Reader): Policy {
  const baseMint = r.key();
  const maxTradeUsdMicros = r.u64();
  const dailyLimitUsdMicros = r.u64();
  const maxDeviationBps = r.u16();
  const maxSlippageBps = r.u16();
  const minGtScoreX100 = r.u16();
  const maxTop10Bps = r.u16();
  const minLiquidityUsd = r.u64();
  const requireRenounced = r.bool();
  const maxReceiptAgeSecs = r.u32();
  const count = r.u8();
  const all = Array.from({ length: MAX_ALLOWED }, () => r.key());
  return {
    baseMint, maxTradeUsdMicros, dailyLimitUsdMicros, maxDeviationBps, maxSlippageBps, minGtScoreX100,
    maxTop10Bps, minLiquidityUsd, requireRenounced, maxReceiptAgeSecs, allowedMints: all.slice(0, count),
  };
}

export function writePolicy(w: Writer, p: Policy) {
  if (p.allowedMints.length > MAX_ALLOWED) throw new Error("too many allowed mints");
  w.key(p.baseMint).u64(p.maxTradeUsdMicros).u64(p.dailyLimitUsdMicros).u16(p.maxDeviationBps).u16(p.maxSlippageBps)
    .u16(p.minGtScoreX100).u16(p.maxTop10Bps).u64(p.minLiquidityUsd).bool(p.requireRenounced).u32(p.maxReceiptAgeSecs)
    .u8(p.allowedMints.length);
  for (let i = 0; i < MAX_ALLOWED; i++) w.key(p.allowedMints[i] ?? ZERO_KEY);
}

export function decodeVault(data: Uint8Array): VaultAccount {
  checkDisc(data, "Vault");
  const r = new Reader(data);
  r.o = 8;
  const owner = r.key();
  const vaultId = r.u64();
  const agent = r.key();
  const attestation = {
    mode: r.u8() as AttestationMode,
    teeType: r.u8(),
    measurement: r.bytes(48),
    quoteHash: r.bytes(32),
    verifier: r.key(),
    expiresAt: r.i64(),
  };
  const policy = readPolicy(r);
  const paused = r.bool();
  const nonce = r.u64();
  const dayStart = r.i64();
  const spentTodayUsdMicros = r.u64();
  const executed = r.u64();
  const blocked = r.u64();
  const holds = r.u64();
  const holdings = Array.from({ length: MAX_HOLDINGS }, () => ({ mint: r.key(), amount: r.u64() })).filter((h) => h.amount > 0n);
  const createdAt = r.i64();
  const bump = r.u8();
  return { owner, vaultId, agent, attestation, policy, paused, nonce, dayStart, spentTodayUsdMicros, executed, blocked, holds, holdings, createdAt, bump };
}

export function decodeReceiptAccount(data: Uint8Array): ReceiptAccount {
  checkDisc(data, "Receipt");
  const r = new Reader(data);
  r.o = 8;
  return {
    vault: r.key(),
    agent: r.key(),
    nonce: r.u64(),
    timestamp: r.i64(),
    slot: r.u64(),
    status: r.u8() as ReceiptStatus,
    blockReason: r.u8(),
    inputMint: r.key(),
    outputMint: r.key(),
    amountIn: r.u64(),
    quoteOut: r.u64(),
    cgExpectedOut: r.u64(),
    notionalUsdMicros: r.u64(),
    deviationBps: r.u16(),
    attestationMode: r.u8() as AttestationMode,
    payloadHash: r.bytes(32),
    evidenceRoot: r.bytes(32),
    rationaleHash: r.bytes(32),
    modelHash: r.bytes(32),
    bump: r.u8(),
  };
}

/** Instruction data encoders (accounts are assembled by the caller). */
export const ixData = {
  createVault: (vaultId: bigint, p: Policy) => {
    const w = new Writer().raw(ixDiscriminator("create_vault")).u64(vaultId);
    writePolicy(w, p);
    return w.done();
  },
  setPolicy: (p: Policy) => {
    const w = new Writer().raw(ixDiscriminator("set_policy"));
    writePolicy(w, p);
    return w.done();
  },
  setPaused: (paused: boolean) => new Writer().raw(ixDiscriminator("set_paused")).bool(paused).done(),
  fundPaper: (mint: string, amount: bigint) => new Writer().raw(ixDiscriminator("fund_paper")).key(mint).u64(amount).done(),
  registerAgentDev: () => new Writer().raw(ixDiscriminator("register_agent_dev")).done(),
  registerAgentQuote: (teeType: number, measurement: Uint8Array, quoteHash: Uint8Array, expiresAt: bigint) =>
    new Writer().raw(ixDiscriminator("register_agent_quote")).u8(teeType).raw(pad(measurement, 48)).raw(pad(quoteHash, 32)).i64(expiresAt).done(),
  registerAgentAttested: (verifier: string, measurement: Uint8Array) =>
    new Writer().raw(ixDiscriminator("register_agent_attested")).key(verifier).raw(pad(measurement, 48)).done(),
  submitReceipt: (nonce: bigint, payload: Uint8Array) =>
    new Writer().raw(ixDiscriminator("submit_receipt")).u64(nonce).vec(payload).done(),
};

function pad(b: Uint8Array, n: number) {
  if (b.length > n) throw new Error(`expected at most ${n} bytes`);
  const out = new Uint8Array(n);
  out.set(b);
  return out;
}

export const VAULT_ACCOUNT_SIZE = 8 + 32 + 8 + 32 + 122 + 326 + 1 + 8 * 6 + MAX_HOLDINGS * 40 + 8 + 1;
export const RECEIPT_ACCOUNT_SIZE = 8 + 32 + 32 + 8 + 8 + 8 + 1 + 1 + 32 + 32 + 8 * 4 + 2 + 1 + 32 * 4 + 1;
