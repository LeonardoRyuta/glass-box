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
