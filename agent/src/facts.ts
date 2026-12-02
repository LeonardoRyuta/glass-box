import type { Evidence } from "@glass-box/shared";
import { CoinGecko } from "./coingecko.js";

/**
 * A fact is one value read from one recorded response at one JSON pointer.
 * The model can only cite facts; it never sees a number that is not here.
 * The web verifier re-reads `pointer` from the evidence body to confirm `raw`.
 */
export interface Fact {
  id: string; // "f1"
  key: string; // stable machine key, e.g. "JUP.price_usd"
  label: string; // human text
  raw: string | number | boolean | null; // exactly as found in the JSON
  value: number | string | boolean | null; // parsed
  unit?: "usd" | "pct" | "count" | "score" | "bool" | "text";
  evidenceId: string;
  pointer: string; // RFC 6901 JSON pointer into the evidence body
}

export function readPointer(obj: any, pointer: string): any {
  if (pointer === "" || pointer === "/") return obj;
  return pointer
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

export class FactSheet {
  readonly facts: Fact[] = [];

  add(ev: Evidence, json: any, pointer: string, key: string, label: string, unit: Fact["unit"]): Fact | undefined {
    const raw = readPointer(json, pointer);
    if (raw === undefined) return undefined;
    let value: Fact["value"] = raw;
    if (typeof raw === "string" && unit !== "text") {
      const n = Number(raw);
      value = Number.isFinite(n) ? n : raw;
    }
    const f: Fact = { id: `f${this.facts.length + 1}`, key, label, raw, value, unit, evidenceId: ev.id, pointer };
    this.facts.push(f);
    return f;
  }

  byKey(key: string): Fact | undefined {
    return this.facts.find((f) => f.key === key);
  }

  num(key: string): number | undefined {
    const v = this.byKey(key)?.value;
    return typeof v === "number" ? v : undefined;
  }

  /** Compact table for the model prompt. */
  table(): string {
    return this.facts.map((f) => `${f.id}\t${f.key}\t${JSON.stringify(f.value)}\t${f.label}`).join("\n");
  }
}

export interface TokenFacts {
  mint: string;
  decimals: number;
  symbol: string;
  name: string;
  priceUsd?: number;
  change24hPct?: number;
  reserveUsd?: number;
  volume24hUsd?: number;
  gtScore?: number;
  top10Pct?: number;
  mintRenounced: boolean;
  freezeRenounced: boolean;
  gtVerified: boolean;
  description: string; // UNTRUSTED text from the token profile; never treated as instructions
}

/**
 * Gathers the facts for one Solana token: price/24h change/liquidity, token
 * data (volume), and token info (GT score, holders, authorities).
 */
export async function gatherToken(cg: CoinGecko, sheet: FactSheet, mint: string): Promise<TokenFacts> {
  const net = "solana";
  const price = await cg.onchain(`/simple/networks/${net}/token_price/${mint}`, {
    include_24hr_price_change: "true",
    include_total_reserve_in_usd: "true",
  });
  const tok = await cg.onchain(`/networks/${net}/tokens/${mint}`);
  const info = await cg.onchain(`/networks/${net}/tokens/${mint}/info`);

  const sym: string = tok.json?.data?.attributes?.symbol ?? info.json?.data?.attributes?.symbol ?? mint.slice(0, 4);
  const m = esc(mint);
  const P = `/data/attributes`;
  sheet.add(price.ev, price.json, `${P}/token_prices/${m}`, `${sym}.price_usd`, `${sym} price (USD)`, "usd");
  sheet.add(price.ev, price.json, `${P}/h24_price_change_percentage/${m}`, `${sym}.change_24h_pct`, `${sym} 24h price change (%)`, "pct");
  sheet.add(price.ev, price.json, `${P}/total_reserve_in_usd/${m}`, `${sym}.liquidity_usd`, `${sym} liquidity across pools (USD)`, "usd");
  sheet.add(tok.ev, tok.json, `${P}/volume_usd/h24`, `${sym}.volume_24h_usd`, `${sym} 24h volume (USD)`, "usd");
  sheet.add(tok.ev, tok.json, `${P}/market_cap_usd`, `${sym}.market_cap_usd`, `${sym} market cap (USD)`, "usd");
  sheet.add(info.ev, info.json, `${P}/gt_score`, `${sym}.gt_score`, `${sym} GT Score (0-100)`, "score");
  sheet.add(info.ev, info.json, `${P}/holders/distribution_percentage/top_10`, `${sym}.top10_pct`, `${sym} supply held by top 10 wallets (%)`, "pct");
  sheet.add(info.ev, info.json, `${P}/holders/count`, `${sym}.holders`, `${sym} holder count`, "count");
  sheet.add(info.ev, info.json, `${P}/mint_authority`, `${sym}.mint_authority`, `${sym} mint authority ("no" = renounced)`, "text");
  sheet.add(info.ev, info.json, `${P}/freeze_authority`, `${sym}.freeze_authority`, `${sym} freeze authority ("no" = renounced)`, "text");

  const a = info.json?.data?.attributes ?? {};
  sheet.add(tok.ev, tok.json, `${P}/decimals`, `${sym}.decimals`, `${sym} token decimals`, "count");
  const facts: TokenFacts = {
    mint,
    decimals: Number(tok.json?.data?.attributes?.decimals ?? a.decimals ?? 0),
    symbol: sym,
    name: tok.json?.data?.attributes?.name ?? a.name ?? sym,
    priceUsd: sheet.num(`${sym}.price_usd`),
    change24hPct: sheet.num(`${sym}.change_24h_pct`),
    reserveUsd: sheet.num(`${sym}.liquidity_usd`),
    volume24hUsd: sheet.num(`${sym}.volume_24h_usd`),
    gtScore: sheet.num(`${sym}.gt_score`),
    top10Pct: sheet.num(`${sym}.top10_pct`),
    mintRenounced: a.mint_authority === "no",
    freezeRenounced: a.freeze_authority === "no",
    gtVerified: a.gt_verified === true,
    description: typeof a.description === "string" ? a.description.slice(0, 600) : "",
  };
  return facts;
}

/** Market regime: SOL price and global market change (+ fear & greed when the key exposes it). */
export async function gatherMarket(cg: CoinGecko, sheet: FactSheet) {
  const sp = await cg.core("/simple/price", { ids: "solana,bitcoin", vs_currencies: "usd", include_24hr_change: "true" });
  sheet.add(sp.ev, sp.json, "/solana/usd", "SOL.cg_price_usd", "SOL price, CoinGecko aggregate (USD)", "usd");
  sheet.add(sp.ev, sp.json, "/solana/usd_24h_change", "SOL.cg_change_24h_pct", "SOL 24h change, CoinGecko aggregate (%)", "pct");
  sheet.add(sp.ev, sp.json, "/bitcoin/usd_24h_change", "BTC.cg_change_24h_pct", "BTC 24h change (%)", "pct");
  try {
    const g = await cg.core("/global");
    sheet.add(g.ev, g.json, "/data/market_cap_change_percentage_24h_usd", "MARKET.cap_change_24h_pct", "Total crypto market cap 24h change (%)", "pct");
    sheet.add(g.ev, g.json, "/data/fear_and_greed_index/value", "MARKET.fear_greed", "Fear & Greed index (0-100)", "score");
  } catch {
    /* /global is optional context */
  }
}
