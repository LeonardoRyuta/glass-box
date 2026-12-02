import { sha256 } from "@noble/hashes/sha2.js";
import bs58 from "bs58";

/**
 * Decision receipt signed by the enclave key and verified onchain.
 *
 * The byte layout below is the single source of truth shared by the agent,
 * the web verifier and the Anchor program (programs/glass_box/src/receipt.rs).
 * All integers are little-endian (Borsh-compatible, fixed size, no options).
 */
export const RECEIPT_VERSION = 1;
export const RECEIPT_SIZE = 295;

export enum Action {
  Hold = 0,
  Trade = 1,
}

/** Bit flags describing the output token's onchain safety facts. */
export const FLAG_MINT_RENOUNCED = 1 << 0;
export const FLAG_FREEZE_RENOUNCED = 1 << 1;
export const FLAG_GT_VERIFIED = 1 << 2;

export interface ReceiptPayload {
  version: number;
  vault: string; // base58 pubkey
  agent: string; // base58 pubkey of the enclave signer
  nonce: bigint;
  timestamp: bigint; // unix seconds
  action: Action;
  inputMint: string;
  outputMint: string;
  amountIn: bigint; // base units of inputMint
  quoteOut: bigint; // base units of outputMint the venue quoted
  minOut: bigint; // quoteOut minus slippage tolerance
  cgExpectedOut: bigint; // what amountIn is worth in outputMint at CoinGecko prices
  notionalUsdMicros: bigint; // trade value in USD * 1e6 at CoinGecko prices
  outGtScoreX100: number; // GT score of outputMint * 100 (0..10000)
  outTop10Bps: number; // % of supply held by top 10 wallets, in bps
  outLiquidityUsd: bigint; // total reserve in USD across outputMint pools
  outFlags: number;
  evidenceRoot: Uint8Array; // 32 bytes, merkle root of evidence leaves
  rationaleHash: Uint8Array; // 32 bytes, sha256 of the decision rationale JSON
  modelHash: Uint8Array; // 32 bytes, sha256 of model id + prompt version
}

export const ZERO_KEY = "11111111111111111111111111111111";

function pk(b58: string): Uint8Array {
  const b = bs58.decode(b58);
  if (b.length !== 32) throw new Error(`bad pubkey ${b58}`);
  return b;
}

class Writer {
  buf = new Uint8Array(RECEIPT_SIZE);
  view = new DataView(this.buf.buffer);
  o = 0;
  u8(v: number) { this.view.setUint8(this.o, v); this.o += 1; }
  u16(v: number) { this.view.setUint16(this.o, v, true); this.o += 2; }
  u64(v: bigint) { this.view.setBigUint64(this.o, BigInt.asUintN(64, v), true); this.o += 8; }
  i64(v: bigint) { this.view.setBigInt64(this.o, v, true); this.o += 8; }
  bytes(b: Uint8Array, n: number) {
    if (b.length !== n) throw new Error(`expected ${n} bytes, got ${b.length}`);
    this.buf.set(b, this.o); this.o += n;
  }
}

class Reader {
  view: DataView;
  o = 0;
  constructor(public buf: Uint8Array) { this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  u8() { const v = this.view.getUint8(this.o); this.o += 1; return v; }
  u16() { const v = this.view.getUint16(this.o, true); this.o += 2; return v; }
  u64() { const v = this.view.getBigUint64(this.o, true); this.o += 8; return v; }
  i64() { const v = this.view.getBigInt64(this.o, true); this.o += 8; return v; }
  bytes(n: number) { const b = this.buf.slice(this.o, this.o + n); this.o += n; return b; }
}

export function encodeReceipt(r: ReceiptPayload): Uint8Array {
  const w = new Writer();
  w.u8(r.version);
  w.bytes(pk(r.vault), 32);
  w.bytes(pk(r.agent), 32);
  w.u64(r.nonce);
  w.i64(r.timestamp);
  w.u8(r.action);
  w.bytes(pk(r.inputMint), 32);
  w.bytes(pk(r.outputMint), 32);
  w.u64(r.amountIn);
  w.u64(r.quoteOut);
  w.u64(r.minOut);
  w.u64(r.cgExpectedOut);
  w.u64(r.notionalUsdMicros);
  w.u16(r.outGtScoreX100);
  w.u16(r.outTop10Bps);
  w.u64(r.outLiquidityUsd);
  w.u8(r.outFlags);
  w.bytes(r.evidenceRoot, 32);
  w.bytes(r.rationaleHash, 32);
  w.bytes(r.modelHash, 32);
  if (w.o !== RECEIPT_SIZE) throw new Error(`receipt size ${w.o} != ${RECEIPT_SIZE}`);
  return w.buf;
}

export function decodeReceipt(buf: Uint8Array): ReceiptPayload {
  if (buf.length !== RECEIPT_SIZE) throw new Error(`receipt must be ${RECEIPT_SIZE} bytes`);
  const r = new Reader(buf);
  return {
    version: r.u8(),
    vault: bs58.encode(r.bytes(32)),
    agent: bs58.encode(r.bytes(32)),
    nonce: r.u64(),
    timestamp: r.i64(),
    action: r.u8() as Action,
    inputMint: bs58.encode(r.bytes(32)),
    outputMint: bs58.encode(r.bytes(32)),
    amountIn: r.u64(),
    quoteOut: r.u64(),
    minOut: r.u64(),
    cgExpectedOut: r.u64(),
    notionalUsdMicros: r.u64(),
    outGtScoreX100: r.u16(),
    outTop10Bps: r.u16(),
    outLiquidityUsd: r.u64(),
    outFlags: r.u8(),
    evidenceRoot: r.bytes(32),
    rationaleHash: r.bytes(32),
    modelHash: r.bytes(32),
  };
}

export function receiptHash(r: ReceiptPayload): Uint8Array {
  return sha256(encodeReceipt(r));
}

/** Deviation between the venue quote and the CoinGecko-implied output, in bps. */
export function deviationBps(quoteOut: bigint, cgExpectedOut: bigint): number {
  if (cgExpectedOut === 0n) return 10_000;
  const diff = quoteOut > cgExpectedOut ? quoteOut - cgExpectedOut : cgExpectedOut - quoteOut;
  return Number((diff * 10_000n) / cgExpectedOut);
}
