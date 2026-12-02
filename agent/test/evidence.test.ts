import { test } from "node:test";
import assert from "node:assert/strict";
import { redactUrl, EvidenceLog } from "../src/evidence.js";

test("credentials are redacted, ordinary params are not", () => {
  assert.equal(redactUrl("https://x/q?restrictIntermediateTokens=true"), "https://x/q?restrictIntermediateTokens=true");
  assert.equal(redactUrl("https://x/q?x_cg_pro_api_key=CG-abc"), "https://x/q?x_cg_pro_api_key=REDACTED");
  assert.match(redactUrl("https://x/q?apiKey=1&access_token=2"), /apiKey=REDACTED&access_token=REDACTED/);
});

test("evidence is redacted before it is hashed", () => {
  const log = new EvidenceLog();
  const e = log.add({ source: "coingecko", mode: "pro", method: "GET", url: "https://x/q?x_cg_pro_api_key=CG-abc", fetchedAt: "t", status: 200, body: "{}" });
  assert.doesNotMatch(e.url, /CG-abc/);
});
