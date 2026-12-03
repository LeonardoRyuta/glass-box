import { Action, decodeReceipt, deviationBps, type ReceiptPayload } from "./receipt.js";
import { bytesToHex, sha256Hex, verifyEvidence, type Evidence } from "./merkle.js";
import { readPointer, type Fact } from "./facts.js";
import { checkGrounding } from "./grounding.js";

/**
 * Independent re-verification of a published decision bundle. Runs unchanged in
 * Node and in the browser. Trusts nothing the agent says about itself: every hash is
 * recomputed, every fact is re-read from the raw response it claims to come from,
 * and the grounding check is re-run.
 */
export interface BundleLike {
  payloadHex: string;
  rationaleJson: string;
  evidence: Evidence[];
  /** Total the agent says it paid over x402, in atomic USDC (optional for older bundles). */
  x402PaidAtomic?: string;
}

export interface Check {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface VerifyReport {
  ok: boolean;
  checks: Check[];
  payload: ReceiptPayload;
  rationale: any;
}

const near = (a: bigint, b: bigint, bps: number) => {
  if (a === b) return true;
  const hi = a > b ? a : b;
  const diff = a > b ? a - b : b - a;
  return hi > 0n && diff * 10_000n <= hi * BigInt(bps);
};

export function verifyBundle(b: BundleLike): VerifyReport {
  const checks: Check[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, ok, detail });
  const payload = decodeReceipt(hexToBytesSafe(b.payloadHex));
  const rationale = JSON.parse(b.rationaleJson);

  // 1. Evidence integrity: bodies match their hashes and the leaves rebuild the signed root.
  const ev = verifyEvidence(b.evidence, bytesToHex(payload.evidenceRoot));
  add(
    "evidence-root",
    "Raw API responses rebuild the Merkle root in the signed receipt",
    ev.ok,
    ev.ok
      ? `${b.evidence.length} responses, root ${bytesToHex(payload.evidenceRoot).slice(0, 16)}…`
      : `computed ${ev.computedRoot.slice(0, 16)}…, body mismatches: ${ev.bodyMismatches.join(", ") || "none"}`,
  );

  // 2. Rationale integrity.
  const rh = sha256Hex(b.rationaleJson);
  add("rationale-hash", "Published rationale matches the hash in the receipt", rh === bytesToHex(payload.rationaleHash), rh.slice(0, 16) + "…");

  // 3. Every fact is really in the response it cites.
  const byId = new Map(b.evidence.map((e) => [e.id, e]));
  const parsed = new Map<string, any>();
  const facts: Fact[] = rationale.facts ?? [];
  const bad: string[] = [];
  for (const f of facts) {
    const e = byId.get(f.evidenceId);
    if (!e) { bad.push(`${f.id}: no evidence ${f.evidenceId}`); continue; }
    if (!parsed.has(e.id)) {
      try { parsed.set(e.id, JSON.parse(e.body)); } catch { parsed.set(e.id, undefined); }
    }
    const v = readPointer(parsed.get(e.id), f.pointer);
    if (JSON.stringify(v) !== JSON.stringify(f.raw)) bad.push(`${f.id} (${f.key}): evidence has ${JSON.stringify(v)}, fact says ${JSON.stringify(f.raw)}`);
  }
  add("facts", "Every fact shown to the model is in the raw response it cites", bad.length === 0, bad.length ? bad.slice(0, 3).join("; ") : `${facts.length} facts re-read from evidence`);

  // 4. Grounding, re-run here rather than trusted.
  const d = rationale.final;
  const g = checkGrounding(d.thesis, d.claims, facts);
  add("grounding", "Every number in the final rationale cites a matching fact", g.ok, g.ok ? `${g.checkedNumbers} numbers checked` : g.problems.slice(0, 3).join("; "));
  if (rationale.proposed && JSON.stringify(rationale.proposed) !== JSON.stringify(rationale.final)) {
    const gp = checkGrounding(rationale.proposed.thesis, rationale.proposed.claims, facts);
    add("proposal", "Model's original proposal (overridden)", true, gp.ok ? "was grounded" : `was rejected: ${gp.problems.slice(0, 2).join("; ")}`);
  }

  // 5. Decision and payload agree.
  const isHold = d.action === "hold" || !rationale.trade;
  add("action", "Signed action matches the rationale", isHold === (payload.action === Action.Hold), `${d.action}${d.token_symbol ? " " + d.token_symbol : ""}`);

  // 6. Trade numbers come from the evidence.
  if (payload.action === Action.Trade && rationale.trade) {
    const t = rationale.trade;
    const quoteEv = b.evidence.find((e) => e.source === "jupiter");
    let qOk = false, qDetail = "no Jupiter quote in evidence";
    if (quoteEv) {
      const q = JSON.parse(quoteEv.body);
      qOk = BigInt(q.outAmount) === payload.quoteOut && BigInt(q.otherAmountThreshold) === payload.minOut && BigInt(q.inAmount) === payload.amountIn && q.inputMint === payload.inputMint && q.outputMint === payload.outputMint;
      qDetail = `Jupiter quoted ${q.outAmount} for ${q.inAmount}`;
    }
    add("quote", "Quote in the receipt is the recorded Jupiter response", qOk, qDetail);

    const sym = String(d.token_symbol).toUpperCase();
    const price = facts.find((f) => f.key.toUpperCase() === `${sym}.PRICE_USD`);
    const dec = facts.find((f) => f.key.toUpperCase() === `${sym}.DECIMALS`);
    if (price && dec && typeof price.value === "number" && typeof dec.value === "number") {
      const isBuy = payload.outputMint !== payload.inputMint && d.action === "buy";
      const size = Number(t.size_usd);
      const exp = isBuy
        ? BigInt(Math.floor((size / price.value) * 10 ** dec.value))
        : BigInt(Math.floor(size * 1e6));
      add("cg-expected", "CoinGecko-implied output recomputed from the cited price", near(exp, payload.cgExpectedOut, 1), `price ${price.value} → expected ${exp}`);
    } else {
      add("cg-expected", "CoinGecko-implied output recomputed from the cited price", false, "price or decimals fact missing");
    }
    add("deviation", "Venue vs CoinGecko deviation", true, `${deviationBps(payload.quoteOut, payload.cgExpectedOut)} bps`);
  }

  // 7. Every payment the record claims is backed by a settlement transaction, and the total matches.
  // An x402 request the server answered without settling a charge is allowed; it is reported, not counted.
  const viaX402 = b.evidence.filter((e) => e.mode === "x402");
  if (viaX402.length) {
    const claimed = b.evidence.filter((e) => e.payment);
    const settled = claimed.filter((e) => e.payment?.txSignature);
    const total = claimed.reduce((s, e) => s + BigInt(e.payment!.amount), 0n);
    const totalOk = b.x402PaidAtomic === undefined || BigInt(b.x402PaidAtomic) === total;
    const free = viaX402.length - claimed.length;
    add(
      "x402",
      "x402 payments are backed by settlement transactions",
      settled.length === claimed.length && totalOk,
      `${claimed.length} payments, ${settled.length} with a settlement tx, total ${total} atomic USDC${free ? `; ${free} x402 response${free > 1 ? "s" : ""} served without a charge` : ""}`,
    );
  }

  return { ok: checks.every((c) => c.ok), checks, payload, rationale };
}

function hexToBytesSafe(h: string): Uint8Array {
  if (!/^[0-9a-f]*$/i.test(h) || h.length % 2) throw new Error("payload is not hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
