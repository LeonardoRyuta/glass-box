import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import {
  decodeVault, decodeReceiptAccount, VAULT_ACCOUNT_SIZE, RECEIPT_ACCOUNT_SIZE,
  AttestationMode, ReceiptStatus, ixData, ixDiscriminator, accountDiscriminator,
} from "../src/accounts.js";
import { hexToBytes, bytesToHex } from "../src/merkle.js";

// Fixtures are produced by `cargo test -p glass_box` (programs/glass_box/src/state.rs, mod golden).
const fx = JSON.parse(readFileSync(new URL("./fixtures/accounts.json", import.meta.url), "utf8"));
const k = (b: number) => bs58.encode(new Uint8Array(32).fill(b));

test("sizes match the program's INIT_SPACE", () => {
  assert.equal(VAULT_ACCOUNT_SIZE, fx.vaultSize);
  assert.equal(RECEIPT_ACCOUNT_SIZE, fx.receiptSize);
});

test("decodes a Vault serialized by the Rust program", () => {
  const v = decodeVault(hexToBytes(fx.vault));
  assert.equal(v.owner, k(1));
  assert.equal(v.vaultId, 42n);
  assert.equal(v.agent, k(2));
  assert.equal(v.attestation.mode, AttestationMode.OwnerRegistered);
  assert.equal(v.attestation.teeType, 5);
  assert.equal(bytesToHex(v.attestation.measurement), "ab".repeat(48));
  assert.equal(v.attestation.expiresAt, 1_900_000_000n);
  assert.equal(v.policy.baseMint, k(7));
  assert.equal(v.policy.maxTradeUsdMicros, 50_000_000n);
  assert.equal(v.policy.maxDeviationBps, 150);
  assert.equal(v.policy.minLiquidityUsd, 250_000n);
  assert.equal(v.policy.requireRenounced, true);
  assert.equal(v.policy.maxReceiptAgeSecs, 120);
  assert.deepEqual(v.policy.allowedMints, [k(9)]);
  assert.equal(v.nonce, 3n);
  assert.equal(v.spentTodayUsdMicros, 25_000_000n);
  assert.deepEqual(v.holdings, [
    { mint: k(7), amount: 75_000_000n },
    { mint: k(9), amount: 106_526_093n },
  ]);
  assert.equal(v.createdAt, 1_764_633_000n);
  assert.equal(v.bump, 254);
});

test("decodes a Receipt serialized by the Rust program", () => {
  const r = decodeReceiptAccount(hexToBytes(fx.receipt));
  assert.equal(r.vault, k(4));
  assert.equal(r.status, ReceiptStatus.Blocked);
  assert.equal(r.blockReason, 5);
  assert.equal(r.quoteOut, 106_526_093n);
  assert.equal(r.deviationBps, 21);
  assert.equal(bytesToHex(r.evidenceRoot), "02".repeat(32));
  assert.equal(bytesToHex(r.modelHash), "04".repeat(32));
  assert.equal(r.bump, 253);
});

test("rejects the wrong account type", () => {
  assert.throws(() => decodeVault(hexToBytes(fx.receipt)));
});

test("instruction data layout", () => {
  const d = ixData.submitReceipt(7n, new Uint8Array(295).fill(1));
  assert.equal(d.length, 8 + 8 + 4 + 295);
  assert.deepEqual(d.slice(0, 8), ixDiscriminator("submit_receipt"));
  assert.equal(bytesToHex(accountDiscriminator("Vault")), fx.vault.slice(0, 16));
});
