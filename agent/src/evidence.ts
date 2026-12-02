import { Evidence, evidenceRoot, sha256Hex, bytesToHex } from "@glass-box/shared";

/**
 * Collects every raw response the agent looks at during one decision.
 * Ids are short ("e1", "e2", ...) so the model can cite them and humans can read them.
 */
export class EvidenceLog {
  readonly items: Evidence[] = [];

  add(e: Omit<Evidence, "id" | "bodySha256">): Evidence {
    // Redact before hashing so the published URL is exactly what the Merkle root commits to.
    const item: Evidence = { ...e, url: redactUrl(e.url), id: `e${this.items.length + 1}`, bodySha256: sha256Hex(e.body) };
    this.items.push(item);
    return item;
  }

  get(id: string): Evidence | undefined {
    return this.items.find((e) => e.id === id);
  }

  root(): Uint8Array {
    return evidenceRoot(this.items);
  }

  rootHex(): string {
    return bytesToHex(this.root());
  }

  /** x402 spend recorded in this log, in USDC atomic units. */
  paidAtomic(): bigint {
    return this.items.reduce((s, e) => s + (e.payment ? BigInt(e.payment.amount) : 0n), 0n);
  }
}

/** Strip anything that looks like a credential before a URL is stored or shown. */
export function redactUrl(url: string): string {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) {
    // Credential-shaped names only ("x_cg_pro_api_key", "apiKey", "access_token"...), not e.g. "restrictIntermediateTokens".
    if (/(^|[_-])(api[_-]?key|apikey|key|access[_-]?token|token|secret|password)$/i.test(k) || /^(x[_-]cg[_-]\w+)$/i.test(k))
      u.searchParams.set(k, "REDACTED");
  }
  return u.toString();
}
