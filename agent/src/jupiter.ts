import { EvidenceLog } from "./evidence.js";
import type { Evidence } from "@glass-box/shared";

/**
 * Jupiter quote (mainnet). The quote is what the vault would have received;
 * the program checks it against the CoinGecko-implied output before filling.
 */
export interface Quote {
  inAmount: bigint;
  outAmount: bigint;
  minOut: bigint; // otherAmountThreshold
  priceImpactPct: number;
  route: string;
  ev: Evidence;
}

const BASE = process.env.JUPITER_QUOTE_URL || "https://lite-api.jup.ag/swap/v1/quote";

export async function jupiterQuote(
  log: EvidenceLog,
  inputMint: string,
  outputMint: string,
  amount: bigint,
  slippageBps: number,
): Promise<Quote> {
  const url = `${BASE}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.JUPITER_API_KEY) headers["x-api-key"] = process.env.JUPITER_API_KEY;
  const res = await fetch(url, { headers });
  const body = await res.text();
  const ev = log.add({
    source: "jupiter", mode: "public", method: "GET", url, fetchedAt: new Date().toISOString(), status: res.status, body,
  });
  if (!res.ok) throw new Error(`Jupiter quote ${res.status}: ${body.slice(0, 200)}`);
  const j = JSON.parse(body);
  return {
    inAmount: BigInt(j.inAmount),
    outAmount: BigInt(j.outAmount),
    minOut: BigInt(j.otherAmountThreshold),
    priceImpactPct: Number(j.priceImpactPct),
    route: (j.routePlan ?? []).map((r: any) => r.swapInfo?.label).filter(Boolean).join(" > "),
    ev,
  };
}
