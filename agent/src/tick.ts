import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Action,
  BLOCK_REASON_TEXT,
  BlockReason,
  FLAG_FREEZE_RENOUNCED,
  FLAG_GT_VERIFIED,
  FLAG_MINT_RENOUNCED,
  RECEIPT_VERSION,
  ZERO_KEY,
  bytesToHex,
  checkPolicy,
  encodeReceipt,
  hexToBytes,
  sha256Hex,
  type Evidence,
  type ReceiptPayload,
} from "@glass-box/shared";
import { EvidenceLog } from "./evidence.js";
import { CoinGecko, type CoinGeckoOptions } from "./coingecko.js";
import { FactSheet, gatherMarket, gatherToken, type TokenFacts } from "./facts.js";
import { checkGrounding, type GroundingResult } from "@glass-box/shared";
import { holdDecision, PROMPT_VERSION, type Brain, type Decision } from "./brain.js";
import { jupiterQuote, type Quote } from "./jupiter.js";
import type { VaultBackend, SubmitResult } from "./vault.js";

export const USDC_DECIMALS = 6;

export interface TickOptions {
  vault: VaultBackend;
  brain: Brain;
  agentAddress: string;
  watchlist: string[];
  mandate: string;
  cg: CoinGeckoOptions;
  dataDir: string;
  network: string; // "devnet" | "local"
  /** Untrusted text injected into the prompt (prompt-injection demo). */
  inject?: string;
  /** Red-team: multiply the trade size after grounding, to show the onchain layer catching it. */
  redteamSizeMultiplier?: number;
  quote?: typeof jupiterQuote;
  log?: (s: string) => void;
}

export interface Bundle {
  version: 1;
  network: string;
  vault: string;
  nonce: string;
  status: SubmitResult["status"];
  blockReason: number;
  blockReasonText: string;
  ref: string;
  receiptAddress?: string;
  payloadHex: string;
  evidenceRoot: string;
  rationaleHash: string;
  modelHash: string;
  rationaleJson: string;
  evidence: Evidence[];
  x402PaidAtomic: string;
  createdAt: string;
  /** Vault policy at decision time (display only; the program enforces its own copy). */
  policy?: Record<string, unknown>;
}

const pow10 = (d: number) => 10 ** d;

function flagsOf(t: TokenFacts): number {
  return (t.mintRenounced ? FLAG_MINT_RENOUNCED : 0) | (t.freezeRenounced ? FLAG_FREEZE_RENOUNCED : 0) | (t.gtVerified ? FLAG_GT_VERIFIED : 0);
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

/** One decision: gather evidence, decide, ground, price, sign/submit, publish bundle. */
export async function runTick(o: TickOptions): Promise<Bundle> {
  const say = o.log ?? ((s: string) => console.log(s));
  const view = await o.vault.view();
  const base = view.policy.baseMint;
  const log = new EvidenceLog();
  const sheet = new FactSheet();
  const cg = new CoinGecko(log, o.cg);

  // 1. Evidence
  await gatherMarket(cg, sheet);
  const mints = [...new Set([...o.watchlist, ...view.holdings.map((h) => h.mint).filter((m) => m !== base)])];
  const tokens = new Map<string, TokenFacts>();
  for (const m of mints) {
    try {
      tokens.set(m, await gatherToken(cg, sheet, m));
    } catch (e) {
      say(`  ! could not gather ${m}: ${(e as Error).message}`);
    }
  }
  say(`  evidence: ${log.items.length} responses, ${sheet.facts.length} facts, x402 paid ${log.paidAtomic()} atomic USDC`);

  // 2. Decision
  const cash = Number(view.holdings.find((h) => h.mint === base)?.amount ?? 0n) / pow10(USDC_DECIMALS);
  const holdings = view.holdings
    .filter((h) => h.mint !== base)
    .map((h) => {
      const t = tokens.get(h.mint);
      const amount = t ? Number(h.amount) / pow10(t.decimals) : Number(h.amount);
      return { symbol: t?.symbol ?? h.mint.slice(0, 4), mint: h.mint, amount, valueUsd: t?.priceUsd !== undefined ? amount * t.priceUsd : undefined };
    });
  const maxTradeUsd = Number(view.policy.maxTradeUsdMicros) / 1e6;
  const out = await o.brain.decide({
    mandate: o.mandate,
    sheet,
    candidates: o.watchlist.map((m) => tokens.get(m)).filter((t): t is TokenFacts => !!t),
    holdings,
    cashUsd: cash,
    maxTradeUsd,
    untrustedNotes: o.inject ? [o.inject] : [],
  });
  let decision: Decision = out.decision;
  say(`  brain (${out.model}): ${decision.action} ${decision.token_symbol} $${decision.size_usd}`);

  // 3. Grounding
  const grounding: GroundingResult = checkGrounding(decision.thesis, decision.claims, sheet.facts);
  let note = "";
  if (!grounding.ok) {
    // No numbers here: this text becomes the final thesis, which is itself grounding-checked.
    // The original amount stays on record in the rationale's `proposed` field.
    note = decision.action === "hold"
      ? "The grounding check failed, so the model's reasoning was set aside. It had proposed holding anyway, and the agent held."
      : `The grounding check failed, so the proposed ${decision.action} of ${decision.token_symbol} was converted to a hold.`;
    say(`  grounding FAILED: ${grounding.problems.join("; ")}`);
    decision = holdDecision(note);
  }

  // 4. Resolve the trade
  const bySymbol = new Map([...tokens.values()].map((t) => [t.symbol.toUpperCase(), t]));
  const tok = bySymbol.get(decision.token_symbol.toUpperCase());
  let action = decision.action === "hold" || !tok ? Action.Hold : Action.Trade;
  if (decision.action !== "hold" && !tok) note ||= `Unknown token ${decision.token_symbol}; recorded as HOLD.`;
  let size = decision.size_usd * (action === Action.Trade ? o.redteamSizeMultiplier ?? 1 : 1);
  if (o.redteamSizeMultiplier && action === Action.Trade) note ||= `RED TEAM: size multiplied x${o.redteamSizeMultiplier} after grounding.`;

  let inputMint = ZERO_KEY, outputMint = ZERO_KEY;
  let amountIn = 0n, quote: Quote | undefined, cgExpectedOut = 0n, notional = 0n;
  let risk = { gt: 0, top10: 0, liq: 0n, flags: 0 };
  if (action === Action.Trade && tok && tok.priceUsd) {
    const isBuy = decision.action === "buy";
    if (isBuy) {
      inputMint = base;
      outputMint = tok.mint;
      amountIn = BigInt(Math.floor(size * pow10(USDC_DECIMALS)));
      cgExpectedOut = BigInt(Math.floor((size / tok.priceUsd) * pow10(tok.decimals)));
      risk = {
        gt: Math.round((tok.gtScore ?? 0) * 100),
        top10: Math.round((tok.top10Pct ?? 100) * 100),
        liq: BigInt(Math.floor(tok.reserveUsd ?? 0)),
        flags: flagsOf(tok),
      };
    } else {
      inputMint = tok.mint;
      outputMint = base;
      const held = view.holdings.find((h) => h.mint === tok.mint)?.amount ?? 0n;
      const want = BigInt(Math.floor((size / tok.priceUsd) * pow10(tok.decimals)));
      amountIn = held > 0n && want > held ? held : want;
      size = (Number(amountIn) / pow10(tok.decimals)) * tok.priceUsd;
      cgExpectedOut = BigInt(Math.floor(size * pow10(USDC_DECIMALS)));
    }
    notional = BigInt(Math.floor(size * 1e6));
    const slippage = Math.min(50, view.policy.maxSlippageBps);
    try {
      quote = await (o.quote ?? jupiterQuote)(log, inputMint, outputMint, amountIn, slippage);
      say(`  jupiter: ${quote.outAmount} out via ${quote.route} (cg expected ${cgExpectedOut})`);
    } catch (e) {
      note ||= `Quote failed (${(e as Error).message.slice(0, 80)}); recorded as HOLD.`;
      action = Action.Hold;
    }
  } else if (action === Action.Trade) {
    note ||= `No CoinGecko price for ${decision.token_symbol}; recorded as HOLD.`;
    action = Action.Hold;
  }
  if (action === Action.Hold) {
    inputMint = outputMint = ZERO_KEY;
    amountIn = cgExpectedOut = notional = 0n;
    quote = undefined;
    risk = { gt: 0, top10: 0, liq: 0n, flags: 0 };
  }

  // 5. Rationale (hashed into the receipt; published in the bundle)
  const usedFacts = new Set(decision.claims.map((c) => c.fact_id));
  for (const m of decision.thesis.matchAll(/\[(f\d+)\]/g)) usedFacts.add(m[1]);
  const rationale = {
    version: 1,
    promptVersion: PROMPT_VERSION,
    model: out.model,
    proposed: out.decision,
    final: decision,
    note,
    grounding,
    facts: sheet.facts,
    citedFacts: [...usedFacts],
    trade:
      action === Action.Trade
        ? { size_usd: size, inputMint, outputMint, amountIn, quoteOut: quote!.outAmount, minOut: quote!.minOut, cgExpectedOut, route: quote!.route, priceImpactPct: quote!.priceImpactPct }
        : null,
    injected: o.inject ?? null,
  };
  const rationaleJson = json(rationale);

  // 6. Payload
  const nonce = view.nonce + 1n;
  const payload: ReceiptPayload = {
    version: RECEIPT_VERSION,
    vault: view.address,
    agent: o.agentAddress,
    nonce,
    timestamp: BigInt(Math.floor(Date.now() / 1000)),
    action,
    inputMint,
    outputMint,
    amountIn,
    quoteOut: quote?.outAmount ?? 0n,
    minOut: quote?.minOut ?? 0n,
    cgExpectedOut,
    notionalUsdMicros: notional,
    outGtScoreX100: Math.min(risk.gt, 10_000),
    outTop10Bps: Math.min(risk.top10, 10_000),
    outLiquidityUsd: risk.liq,
    outFlags: risk.flags,
    evidenceRoot: log.root(),
    rationaleHash: hexToBytes(sha256Hex(rationaleJson)),
    modelHash: hexToBytes(out.modelHash),
  };
  const pre = checkPolicy(view.policy, payload, { dayStart: view.dayStart, spentTodayUsdMicros: view.spentTodayUsdMicros, paused: view.paused }, view.holdings.find((h) => h.mint === inputMint)?.amount ?? 0n);
  if (pre !== BlockReason.None) say(`  preflight: vault will block (${BLOCK_REASON_TEXT[pre]}); submitting anyway so the refusal is on record`);
  const bytes = encodeReceipt(payload);

  // 7. Submit
  const res = await o.vault.submit(bytes);
  say(`  ${o.vault.kind} vault: ${res.status}${res.status === "Blocked" ? ` (${BLOCK_REASON_TEXT[res.blockReason]})` : ""} ${res.ref}`);

  // 8. Publish the bundle (everything needed to re-verify the receipt)
  const bundle: Bundle = {
    version: 1,
    network: o.network,
    vault: view.address,
    nonce: nonce.toString(),
    status: res.status,
    blockReason: res.blockReason,
    blockReasonText: BLOCK_REASON_TEXT[res.blockReason as BlockReason],
    ref: res.ref,
    receiptAddress: res.receiptAddress,
    payloadHex: bytesToHex(bytes),
    evidenceRoot: log.rootHex(),
    rationaleHash: sha256Hex(rationaleJson),
    modelHash: out.modelHash,
    rationaleJson,
    evidence: log.items,
    x402PaidAtomic: log.paidAtomic().toString(),
    createdAt: new Date().toISOString(),
    policy: JSON.parse(json(view.policy)),
  };
  const dir = join(o.dataDir, "bundles", view.address);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${nonce}.json`), JSON.stringify(bundle));
  return bundle;
}
