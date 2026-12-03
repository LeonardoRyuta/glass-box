import type { Fact } from "./facts.js";

/**
 * Grounding check: a decision may only state numbers that come from cited facts.
 *
 * Rules
 *  1. Every claim cites a fact id that exists, and its stated value matches the
 *     fact (rounding to the precision written is allowed, nothing more).
 *  2. Every number written in the thesis must be adjacent to a [fN] citation
 *     whose fact value matches it. Durations like "24h", "7d", "5m" are exempt.
 * A decision that fails is not executed; the agent records a HOLD instead.
 */
export interface Claim {
  fact_id: string;
  value_as_stated: string;
  statement: string;
}

export interface GroundingResult {
  ok: boolean;
  problems: string[];
  checkedNumbers: number;
}

function decimals(s: string): number {
  const m = s.match(/\.(\d+)/);
  return m ? m[1].length : 0;
}

function toNum(s: string): number | undefined {
  const cleaned = s.replace(/[$,%\s]/g, "");
  const mult = /k$/i.test(cleaned) ? 1e3 : /m$/i.test(cleaned) ? 1e6 : /b$/i.test(cleaned) ? 1e9 : 1;
  const n = Number(cleaned.replace(/[kmb]$/i, ""));
  return Number.isFinite(n) ? n * mult : undefined;
}

/** Does the written number match the fact value, allowing rounding to the written precision? */
export function matchesValue(written: string, fact: Fact): boolean {
  if (typeof fact.value === "string" || typeof fact.value === "boolean" || fact.value === null) {
    return written.trim().toLowerCase() === String(fact.value).toLowerCase();
  }
  const w = toNum(written);
  if (w === undefined) return false;
  const v = fact.value;
  const suffix = written.trim().match(/[kmb]$/i)?.[0]?.toLowerCase();
  const scale = suffix === "k" ? 1e3 : suffix === "m" ? 1e6 : suffix === "b" ? 1e9 : 1;
  const halfStep = (0.5 * 10 ** -decimals(written.replace(/[kmb]$/i, ""))) * scale;
  const tol = Math.max(halfStep, Math.abs(v) * 1e-9);
  return Math.abs(w - v) <= tol + 1e-12;
}

// The optional space belongs to the unit group: "5 %" and "3 M" are units, but the space in "500 now"
// must not be swallowed, or the following word looks attached and the number is skipped.
// A number hyphenated onto a word ("top-10", "Layer-2") is part of a name, not a figure.
const NUM = /(?<![\w.])(?<![A-Za-z]-)-?\$?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|[kKmMbB](?![a-zA-Z])))?/g;

export function checkGrounding(thesis: string, claims: Claim[], facts: Fact[]): GroundingResult {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const problems: string[] = [];
  let checked = 0;

  for (const c of claims) {
    const f = byId.get(c.fact_id);
    if (!f) {
      problems.push(`claim cites unknown fact ${c.fact_id}`);
      continue;
    }
    checked++;
    if (!matchesValue(c.value_as_stated, f)) {
      problems.push(`claim "${c.value_as_stated}" does not match ${c.fact_id} (${f.key} = ${JSON.stringify(f.value)})`);
    }
  }

  // Remove citation markers before scanning, but remember where they were.
  const cite = /\[(f\d+)\]/g;
  const citeSpans: { id: string; start: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = cite.exec(thesis))) citeSpans.push({ id: m[1], start: m.index });
  const scrubbed = thesis.replace(cite, (s) => " ".repeat(s.length));

  NUM.lastIndex = 0;
  while ((m = NUM.exec(scrubbed))) {
    const raw = m[0].trim();
    const end = m.index + m[0].length;
    const after = scrubbed.slice(end, end + 2);
    if (/^\s?(h|d|m|min|hr|hrs|days?|hours?)\b/i.test(scrubbed.slice(end, end + 6)) && !/[%$]/.test(raw)) continue;
    if (/^[a-zA-Z]/.test(after) && !/^\s/.test(after)) continue; // part of an identifier like "x402"
    checked++;
    // nearest citation within 40 chars after the number (or 12 before it)
    const near = citeSpans.filter((c) => c.start >= end - 1 && c.start - end <= 40 || (end - c.start <= 12 && c.start < m!.index));
    if (near.length === 0) {
      problems.push(`number "${raw}" in thesis has no [fN] citation`);
      continue;
    }
    // "BTC is down 9.6%" states a negative figure in words. Accept the magnitude of a negative fact
    // only when an unsigned number directly follows a word that says the value fell.
    const fallWord = /\b(down|fell|fallen|falls?|dropped|drops?|lost|loses|declined|declines|slid|slipped|off)\s+((by|about|roughly|around|nearly|almost|approximately|some)\s+){0,2}$/i.test(scrubbed.slice(Math.max(0, m.index - 32), m.index));
    const unsigned = !raw.startsWith("-");
    const ok = near.some((c) => {
      const f = byId.get(c.id);
      if (!f) return false;
      if (matchesValue(raw, f)) return true;
      return fallWord && unsigned && typeof f.value === "number" && f.value < 0 && matchesValue(raw, { ...f, value: -f.value });
    });
    if (!ok) problems.push(`number "${raw}" does not match its cited fact (${near.map((c) => c.id).join(", ")})`);
  }

  return { ok: problems.length === 0, problems, checkedNumbers: checked };
}
