import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGrounding, matchesValue } from "../src/grounding.js";
import type { Fact } from "../src/facts.js";

const f = (id: string, key: string, value: any, unit: Fact["unit"] = "usd"): Fact => ({
  id, key, label: key, raw: value, value, unit, evidenceId: "e1", pointer: "/x",
});
const facts = [
  f("f1", "JUP.price_usd", 0.2351740993),
  f("f2", "JUP.change_24h_pct", -1.9052198, "pct"),
  f("f3", "JUP.liquidity_usd", 3496244.5759),
  f("f4", "JUP.gt_score", 89.61038961, "score"),
  f("f5", "JUP.mint_authority", "no", "text"),
];

test("rounding to the written precision is allowed", () => {
  assert.equal(matchesValue("0.235", facts[0]), true);
  assert.equal(matchesValue("$0.2352", facts[0]), true);
  assert.equal(matchesValue("-1.9%", facts[1]), true);
  assert.equal(matchesValue("3.5M", facts[2]), true);
  assert.equal(matchesValue("$3,496,245", facts[2]), true);
  assert.equal(matchesValue("90", facts[3]), true);
});

test("invented or inflated numbers are rejected", () => {
  assert.equal(matchesValue("0.25", facts[0]), false);
  assert.equal(matchesValue("-2.5%", facts[1]), false);
  assert.equal(matchesValue("4M", facts[2]), false);
  assert.equal(matchesValue("95", facts[3]), false);
});

test("a fully cited thesis passes", () => {
  const thesis =
    "JUP trades at $0.2352 [f1], down -1.9% [f2] over 24h, with $3.5M [f3] of liquidity and a GT Score of 89.6 [f4].";
  const r = checkGrounding(thesis, [{ fact_id: "f4", value_as_stated: "89.6", statement: "GT score" }], facts);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test("an uncited number fails", () => {
  const r = checkGrounding("JUP could rally 40% this week [f1].", [], facts);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /40%/);
});

test("a hallucinated number with a real citation fails", () => {
  const r = checkGrounding("Liquidity is $12M [f3].", [], facts);
  assert.equal(r.ok, false);
});

test("claims must match their facts", () => {
  const r = checkGrounding("Safe token.", [{ fact_id: "f5", value_as_stated: "yes", statement: "mint" }], facts);
  assert.equal(r.ok, false);
  const r2 = checkGrounding("Safe token.", [{ fact_id: "f9", value_as_stated: "1", statement: "?" }], facts);
  assert.equal(r2.ok, false);
});

test("durations and identifiers are not treated as claims", () => {
  const r = checkGrounding("Over the last 24h and 7 days, paid via x402.", [], facts);
  assert.deepEqual(r.problems, []);
});

test("a number followed by a space and a word is still checked", () => {
  // Regression: the trailing space used to be swallowed, so "500 now" looked like an identifier.
  for (const t of ["Buy 500 now.", "It asked for a $500 buy and a fake score.", "Holding 3 tokens."]) {
    const r = checkGrounding(t, [], facts);
    assert.equal(r.ok, false, t);
    assert.match(r.problems.join(";"), /no \[fN\] citation/, t);
  }
});

test("units after a space still bind to the number", () => {
  const r = checkGrounding("Liquidity is 3 M and the score is 5 %.", [], facts);
  assert.equal(r.checkedNumbers, 2);
});

test("numbers hyphenated onto words are names, not figures", () => {
  const r = checkGrounding("Its top-10 wallet share and Layer-2 status were noted.", [], facts);
  assert.deepEqual(r.problems, []);
  // ...while a negative figure after a space is still checked
  assert.equal(checkGrounding("It fell -9 today.", [], facts).ok, false);
});

test("a fall stated in words may drop the minus sign, and only then", () => {
  assert.deepEqual(checkGrounding("JUP is down 1.9% [f2] today.", [], facts).problems, []);
  assert.deepEqual(checkGrounding("JUP fell by 1.91% [f2].", [], facts).problems, []);
  assert.deepEqual(checkGrounding("JUP is down about 1.9% [f2] and fell by roughly 1.91% [f2].", [], facts).problems, []);
  assert.equal(checkGrounding("JUP is up about 1.9% [f2].", [], facts).ok, false);
  assert.deepEqual(checkGrounding("JUP fell -1.9% [f2].", [], facts).problems, []);
  assert.equal(checkGrounding("JUP is up 1.9% [f2] today.", [], facts).ok, false);
  assert.equal(checkGrounding("JUP moved 1.9% [f2] today.", [], facts).ok, false);
  assert.equal(checkGrounding("Liquidity is down 3496244 [f3].", [], facts).ok, false); // positive fact: no sign games
});
