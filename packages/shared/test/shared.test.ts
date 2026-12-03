import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Action,
  BlockReason,
  FLAG_FREEZE_RENOUNCED,
  FLAG_MINT_RENOUNCED,
  MINTS,
  RECEIPT_SIZE,
  RECEIPT_VERSION,
  ReceiptPayload,
  checkPolicy,
  decodeReceipt,
  deviationBps,
  encodeReceipt,
  evidenceRoot,
  sha256Hex,
  verifyEvidence,
  bytesToHex,
  Evidence,
  Policy,
} from "../src/index.js";

const VAULT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const AGENT = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";

function sample(over: Partial<ReceiptPayload> = {}): ReceiptPayload {
  return {
    version: RECEIPT_VERSION,
    vault: VAULT,
    agent: AGENT,
    nonce: 7n,
    timestamp: 1_796_000_000n,
    action: Action.Trade,
    inputMint: MINTS.USDC,
    outputMint: MINTS.JUP,
    amountIn: 25_000_000n,
    quoteOut: 106_000_000n,
    minOut: 105_500_000n,
    cgExpectedOut: 106_300_000n,
    notionalUsdMicros: 25_000_000n,
    outGtScoreX100: 8961,
    outTop10Bps: 6463,
    outLiquidityUsd: 3_496_244n,
    outFlags: FLAG_MINT_RENOUNCED | FLAG_FREEZE_RENOUNCED,
    evidenceRoot: new Uint8Array(32).fill(1),
    rationaleHash: new Uint8Array(32).fill(2),
    modelHash: new Uint8Array(32).fill(3),
    ...over,
  };
}

const policy: Policy = {
  baseMint: MINTS.USDC,
  maxTradeUsdMicros: 50_000_000n,
  dailyLimitUsdMicros: 200_000_000n,
  maxDeviationBps: 150,
  maxSlippageBps: 100,
  minGtScoreX100: 6000,
  maxTop10Bps: 7000,
  minLiquidityUsd: 250_000n,
  requireRenounced: true,
  maxReceiptAgeSecs: 120,
  allowedMints: [],
};
const counters = { dayStart: 1_796_000_000n - 100n, spentTodayUsdMicros: 0n, paused: false };

test("receipt encodes to fixed size and round-trips", () => {
  const r = sample();
  const bytes = encodeReceipt(r);
  assert.equal(bytes.length, RECEIPT_SIZE);
  assert.deepEqual(decodeReceipt(bytes), r);
});

test("receipt layout puts nonce right after vault and agent", () => {
  const bytes = encodeReceipt(sample({ nonce: 0x0102n }));
  assert.equal(bytes[0], 1);
  assert.equal(bytes[65], 0x02);
  assert.equal(bytes[66], 0x01);
});

test("deviation is symmetric in bps", () => {
  assert.equal(deviationBps(101n, 100n), 100);
  assert.equal(deviationBps(99n, 100n), 100);
  assert.equal(deviationBps(5n, 0n), 10_000);
});

test("evidence root detects a tampered body", () => {
  const mk = (id: string, body: string): Evidence => ({
    id, source: "coingecko", mode: "public", method: "GET", url: `https://x/${id}`,
    fetchedAt: "2026-12-02T00:00:00Z", status: 200, bodySha256: sha256Hex(body), body,
  });
  const items = [mk("e1", '{"a":1}'), mk("e2", '{"b":2}'), mk("e3", '{"c":3}')];
  const root = bytesToHex(evidenceRoot(items));
  assert.equal(verifyEvidence(items, root).ok, true);
  const tampered = items.map((e) => (e.id === "e2" ? { ...e, body: '{"b":3}' } : e));
  const res = verifyEvidence(tampered, root);
  assert.equal(res.ok, false);
  assert.deepEqual(res.bodyMismatches, ["e2"]);
  const reordered = [items[1], items[0], items[2]];
  assert.notEqual(bytesToHex(evidenceRoot(reordered)), root);
});

test("policy passes a sane buy", () => {
  assert.equal(checkPolicy(policy, sample(), counters, 100_000_000n), BlockReason.None);
});

test("policy blocks in program order", () => {
  assert.equal(checkPolicy(policy, sample({ notionalUsdMicros: 60_000_000n }), counters, 1n << 40n), BlockReason.TradeTooLarge);
  assert.equal(checkPolicy(policy, sample(), { ...counters, spentTodayUsdMicros: 190_000_000n }, 1n << 40n), BlockReason.DailyLimit);
  assert.equal(checkPolicy(policy, sample(), { ...counters, dayStart: 0n, spentTodayUsdMicros: 190_000_000n }, 1n << 40n), BlockReason.None);
  assert.equal(checkPolicy(policy, sample({ quoteOut: 90_000_000n, minOut: 89_500_000n }), counters, 1n << 40n), BlockReason.PriceDeviation);
  assert.equal(checkPolicy(policy, sample({ minOut: 100_000_000n }), counters, 1n << 40n), BlockReason.SlippageTooWide);
  assert.equal(checkPolicy(policy, sample({ outGtScoreX100: 3000 }), counters, 1n << 40n), BlockReason.LowGtScore);
  assert.equal(checkPolicy(policy, sample({ outTop10Bps: 9500 }), counters, 1n << 40n), BlockReason.HolderConcentration);
  assert.equal(checkPolicy(policy, sample({ outLiquidityUsd: 1000n }), counters, 1n << 40n), BlockReason.LowLiquidity);
  assert.equal(checkPolicy(policy, sample({ outFlags: FLAG_MINT_RENOUNCED }), counters, 1n << 40n), BlockReason.AuthorityNotRenounced);
  assert.equal(checkPolicy({ ...policy, allowedMints: [MINTS.SOL] }, sample(), counters, 1n << 40n), BlockReason.MintNotAllowed);
  assert.equal(checkPolicy(policy, sample(), counters, 1n), BlockReason.InsufficientBalance);
  assert.equal(checkPolicy(policy, sample(), { ...counters, paused: true }, 1n << 40n), BlockReason.Paused);
});

test("sells into the base mint skip token risk checks", () => {
  const sell = sample({ inputMint: MINTS.JUP, outputMint: MINTS.USDC, outGtScoreX100: 0, outTop10Bps: 10_000, outLiquidityUsd: 0n, outFlags: 0 });
  assert.equal(checkPolicy(policy, sell, counters, 1n << 40n), BlockReason.None);
});

test("hold never blocks", () => {
  assert.equal(checkPolicy(policy, sample({ action: Action.Hold }), { ...counters, paused: true }, 0n), BlockReason.None);
});

test("x402 check: claimed payments need a settlement tx and must add up", async () => {
  const { verifyBundle } = await import("../src/verify.js");
  const { readFileSync, existsSync } = await import("node:fs");
  const p = new URL("../../../web/public/demo/3VBT6TKtN3EXkxG9WZQqU1PaUWDz14Ubd43xFysAhv22/13.json", import.meta.url);
  assert.ok(existsSync(p), "published x402 bundle is missing");
  const b = JSON.parse(readFileSync(p, "utf8"));
  const ok = verifyBundle(b).checks.find((c) => c.id === "x402")!;
  if (!ok.ok) throw new Error(`expected x402 ok: ${ok.detail}`);
  const t1 = structuredClone(b);
  t1.evidence.find((e: any) => e.payment).payment.txSignature = undefined;
  if (verifyBundle(t1).checks.find((c) => c.id === "x402")!.ok) throw new Error("missing settlement tx must fail");
  const t2 = structuredClone(b);
  t2.x402PaidAtomic = "999999";
  if (verifyBundle(t2).checks.find((c) => c.id === "x402")!.ok) throw new Error("wrong total must fail");
});
