import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Evidence = one raw API response the agent used for a decision.
 * The body is kept verbatim so anyone can re-hash it and compare.
 */
export interface Evidence {
  id: string; // short id used in rationale citations, e.g. "e3"
  source: "coingecko" | "geckoterminal" | "jupiter";
  mode: "pro" | "x402" | "public" | "fixture";
  method: "GET";
  url: string; // never contains an API key
  fetchedAt: string; // ISO timestamp
  status: number;
  bodySha256: string; // hex sha256 of the exact response bytes
  body: string; // exact response text
  payment?: {
    network: string; // e.g. solana
    amount: string; // atomic units of asset
    asset: string; // mint
    payTo: string;
    txSignature?: string; // settlement tx reported by the facilitator
  };
}

export function sha256Hex(data: string | Uint8Array): string {
  return bytesToHex(sha256(typeof data === "string" ? utf8ToBytes(data) : data));
}

/** Leaf commits to identity, source URL, time and body hash. Domain-separated from inner nodes. */
export function evidenceLeaf(e: Pick<Evidence, "id" | "url" | "fetchedAt" | "bodySha256">): Uint8Array {
  const canon = JSON.stringify([e.id, e.url, e.fetchedAt, e.bodySha256]);
  const inner = utf8ToBytes(canon);
  const buf = new Uint8Array(inner.length + 1);
  buf[0] = 0x00;
  buf.set(inner, 1);
  return sha256(buf);
}

function node(l: Uint8Array, r: Uint8Array): Uint8Array {
  const buf = new Uint8Array(65);
  buf[0] = 0x01;
  buf.set(l, 1);
  buf.set(r, 33);
  return sha256(buf);
}

/** Binary merkle root over leaves in the given order. Odd node is carried up unchanged. */
export function merkleRoot(leaves: Uint8Array[]): Uint8Array {
  if (leaves.length === 0) return new Uint8Array(32);
  let level = leaves;
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? node(level[i], level[i + 1]) : level[i]);
    }
    level = next;
  }
  return level[0];
}

export function evidenceRoot(items: Evidence[]): Uint8Array {
  return merkleRoot(items.map(evidenceLeaf));
}

export interface VerifyResult {
  ok: boolean;
  bodyMismatches: string[]; // evidence ids whose body does not hash to bodySha256
  computedRoot: string;
}

/** Re-hash every body and recompute the root. Used by the web verifier and tests. */
export function verifyEvidence(items: Evidence[], expectedRootHex: string): VerifyResult {
  const bodyMismatches = items.filter((e) => sha256Hex(e.body) !== e.bodySha256).map((e) => e.id);
  const computedRoot = bytesToHex(evidenceRoot(items));
  return { ok: bodyMismatches.length === 0 && computedRoot === expectedRootHex.toLowerCase(), bodyMismatches, computedRoot };
}

export { bytesToHex, hexToBytes };
