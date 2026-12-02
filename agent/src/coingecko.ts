import { EvidenceLog, redactUrl } from "./evidence.js";
import type { Evidence } from "@glass-box/shared";

/**
 * CoinGecko data access with three routes:
 *  - "x402":   pay $0.005 USDC per call on Solana, no API key (only some endpoints support it)
 *  - "pro":    Pro/Analyst API key (pro-api.coingecko.com)
 *  - "public": keyless public CoinGecko + GeckoTerminal API, for development only
 *
 * Every response is recorded verbatim in the EvidenceLog. Decisions may only use
 * numbers that are extracted from recorded evidence (see facts.ts).
 */
export type Route = "x402" | "pro" | "public";

export interface X402Payer {
  /** Performs the request, paying if the server answers 402. Returns the response and the payment made. */
  fetch(url: string): Promise<{ res: Response; payment?: Evidence["payment"] }>;
}

export interface CoinGeckoOptions {
  apiKey?: string;
  x402?: X402Payer;
  /** Prefer x402 for endpoints that support it. */
  preferX402?: boolean;
  fetchImpl?: typeof fetch;
}

const PRO = "https://pro-api.coingecko.com/api/v3";
const PUBLIC_CG = "https://api.coingecko.com/api/v3";
const PUBLIC_GT = "https://api.geckoterminal.com/api/v2";

/** Onchain paths (relative to /onchain on pro, or to GeckoTerminal v2 when public). */
const X402_ONCHAIN = [
  /^\/simple\/networks\/[^/]+\/token_price\//,
  /^\/search\/pools/,
  /^\/networks\/[^/]+\/trending_pools/,
  /^\/networks\/[^/]+\/tokens\/[^/]+$/,
];

export class CoinGecko {
  constructor(private log: EvidenceLog, private opts: CoinGeckoOptions = {}) {}

  get defaultRoute(): Route {
    if (this.opts.preferX402 && this.opts.x402) return "x402";
    if (this.opts.apiKey) return "pro";
    return "public";
  }

  /** Aggregated CoinGecko (CEX + DEX) endpoints, e.g. /simple/price, /global. */
  async core(path: string, params: Record<string, string> = {}): Promise<{ json: any; ev: Evidence }> {
    const qs = new URLSearchParams(params).toString();
    const rel = `${path}${qs ? `?${qs}` : ""}`;
    const x402ok = path === "/simple/price";
    if (this.opts.preferX402 && this.opts.x402 && x402ok) return this.viaX402(`${PRO}/x402${rel}`);
    if (this.opts.apiKey) return this.viaKey(`${PRO}${rel}`, "coingecko");
    return this.plain(`${PUBLIC_CG}${rel}`, "coingecko");
  }

  /** Onchain (GeckoTerminal-powered) endpoints, e.g. /networks/solana/tokens/{a}/info. */
  async onchain(path: string, params: Record<string, string> = {}): Promise<{ json: any; ev: Evidence }> {
    const qs = new URLSearchParams(params).toString();
    const rel = `${path}${qs ? `?${qs}` : ""}`;
    const x402ok = X402_ONCHAIN.some((r) => r.test(path));
    if (this.opts.preferX402 && this.opts.x402 && x402ok) return this.viaX402(`${PRO}/x402/onchain${rel}`);
    if (this.opts.apiKey) return this.viaKey(`${PRO}/onchain${rel}`, "coingecko");
    return this.plain(`${PUBLIC_GT}${rel}`, "geckoterminal");
  }

  private get f() {
    return this.opts.fetchImpl ?? fetch;
  }

  private async record(url: string, res: Response, source: Evidence["source"], mode: Evidence["mode"], payment?: Evidence["payment"]) {
    const body = await res.text();
    const ev = this.log.add({
      source, mode, method: "GET", url: redactUrl(url), fetchedAt: new Date().toISOString(),
      status: res.status, body, ...(payment ? { payment } : {}),
    });
    if (!res.ok) throw new CoinGeckoError(res.status, url, body.slice(0, 300), ev);
    return { json: JSON.parse(body), ev };
  }

  private async plain(url: string, source: Evidence["source"]) {
    const res = await withRetry(() => this.f(url, { headers: { accept: "application/json" } }));
    return this.record(url, res, source, "public");
  }

  private async viaKey(url: string, source: Evidence["source"]) {
    const res = await withRetry(() =>
      this.f(url, { headers: { accept: "application/json", "x-cg-pro-api-key": this.opts.apiKey! } }),
    );
    return this.record(url, res, source, "pro");
  }

  private async viaX402(url: string) {
    const { res, payment } = await this.opts.x402!.fetch(url);
    return this.record(url, res, "coingecko", "x402", payment);
  }
}

export class CoinGeckoError extends Error {
  constructor(public status: number, public url: string, public bodyStart: string, public evidence: Evidence) {
    super(`CoinGecko ${status} for ${redactUrl(url)}: ${bodyStart}`);
  }
}

/** Retries 429 and 5xx with backoff; public GeckoTerminal allows ~30 calls/minute. */
async function withRetry(fn: () => Promise<Response>, tries = 4): Promise<Response> {
  let last: Response | undefined;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (last.status !== 429 && last.status < 500) return last;
    const ra = Number(last.headers.get("retry-after"));
    await new Promise((r) => setTimeout(r, (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000 * 2 ** i)));
  }
  return last!;
}
