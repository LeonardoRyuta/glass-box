/**
 * Owner side of TEE registration. The agent, running in a Phala TDX VM, publishes:
 *   GET /api/attestation   its Solana key and a TDX quote whose report_data commits to that key
 *   GET /api/registration  a register_agent_quote transaction it has already co-signed
 * This script checks both, then signs as the vault owner and sends the transaction.
 * Nothing is signed unless every check passes.
 *
 *   OWNER_KEYPAIR=../keys/deployer.json pnpm register-tee --url https://<app>-8787.<gateway> [--fund 0.2]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  AccountRole,
  address,
  assertIsFullySignedTransaction,
  createKeyPairFromBytes,
  createKeyPairSignerFromBytes,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
} from "@solana/kit";
import { bytesToHex, hexToBytes, ixData, sha256Hex } from "@glass-box/shared";
import { GlassBoxChain } from "../src/chain.js";
import { parseTdxQuote, reportDataFor } from "../src/signer.js";

const { values: a } = parseArgs({ options: { url: { type: "string" }, fund: { type: "string", default: "0.2" }, "dry-run": { type: "boolean", default: false } } });
if (!a.url) throw new Error("--url is required (the agent's public base URL)");
const env = process.env;
const VAULT = env.VAULT;
if (!VAULT) throw new Error("VAULT must be set");
const base = a.url.replace(/\/+$/, "");
const get = async (p: string) => {
  const r = await fetch(`${base}${p}`);
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`);
  return r.json() as Promise<any>;
};

const chain = new GlassBoxChain(env.RPC_URL || "https://api.devnet.solana.com", env.PROGRAM_ID || undefined);
const ownerBytes = Uint8Array.from(JSON.parse(readFileSync(env.OWNER_KEYPAIR || "../keys/deployer.json", "utf8")));
const ownerKeys = await createKeyPairFromBytes(ownerBytes);
const owner = await createKeyPairSignerFromBytes(ownerBytes);

const fail = (m: string): never => {
  console.error(`REFUSED: ${m}`);
  process.exit(1);
};
const ok = (m: string) => console.log(`  ok  ${m}`);

console.log(`checking ${base}`);
const att = await get("/api/attestation");
if (att.kind !== "tdx" || !att.attestation) fail(`agent is not running in a TEE (kind: ${att.kind})`);
const quote = hexToBytes(att.attestation.quoteHex);
if (sha256Hex(quote) !== att.attestation.quoteHash) fail("quote hash does not match the quote");
ok(`quote hash ${att.attestation.quoteHash.slice(0, 16)}…`);
const q = parseTdxQuote(quote);
if (q.reportData !== bytesToHex(reportDataFor(att.agent))) fail("quote report_data does not commit to the agent key");
ok(`quote report_data commits to agent key ${att.agent}`);
if (q.rtmr3 !== att.attestation.measurement) fail("published measurement is not the quote's RTMR3");
ok(`RTMR3 ${q.rtmr3.slice(0, 16)}…${att.app?.composeHash ? ` (compose hash ${String(att.app.composeHash).slice(0, 16)}…)` : ""}`);

const reg = await get("/api/registration");
if (reg.vault !== VAULT) fail(`registration is for vault ${reg.vault}, not ${VAULT}`);
if (reg.owner !== owner.address) fail(`registration expects owner ${reg.owner}, but this key is ${owner.address}`);
if (reg.agent !== att.agent || reg.quoteHash !== att.attestation.quoteHash || reg.measurement !== q.rtmr3) fail("registration does not match the attestation");

// Decode the transaction and check it does exactly one thing.
const tx = getTransactionDecoder().decode(getBase64Encoder().encode(reg.tx)) as any;
const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as any;
const keys: string[] = msg.staticAccounts.map(String);
if (keys[0] !== owner.address) fail("fee payer is not the owner");
if (msg.instructions.length !== 1) fail(`transaction has ${msg.instructions.length} instructions, expected 1`);
const ix = msg.instructions[0];
if (keys[ix.programAddressIndex] !== String(chain.programId)) fail("instruction is not for the glass_box program");
const accts = (ix.accountIndices ?? []).map((i: number) => keys[i]);
if (accts.join() !== [owner.address, VAULT, att.agent].join()) fail(`unexpected accounts ${accts.join(", ")}`);
const expected = ixData.registerAgentQuote(5, hexToBytes(q.rtmr3), hexToBytes(att.attestation.quoteHash), BigInt(reg.expiresAt));
if (bytesToHex(new Uint8Array(ix.data)) !== bytesToHex(expected)) fail("instruction data is not register_agent_quote with these values");
if (!tx.signatures[att.agent]) fail("agent has not co-signed");
ok(`transaction: register_agent_quote(TDX, RTMR3, quote hash, expires ${new Date(Number(reg.expiresAt) * 1000).toISOString().slice(0, 10)}) on ${VAULT}`);

if (a["dry-run"]) {
  console.log("dry run: all checks passed, nothing signed");
  process.exit(0);
}

const signed = await partiallySignTransaction([ownerKeys], tx);
assertIsFullySignedTransaction(signed);
const sig = await chain.sendWire(getBase64EncodedWireTransaction(signed), getSignatureFromTransaction(signed));
console.log(`registered: ${sig}`);

// The agent pays fees for its own receipts, so give it a little devnet SOL.
const lamports = BigInt(Math.round(Number(a.fund) * 1e9));
if (lamports > 0n) {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true); // SystemProgram::Transfer
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  const transfer = {
    programAddress: address("11111111111111111111111111111111"),
    accounts: [
      { address: owner.address, role: AccountRole.WRITABLE_SIGNER, signer: owner },
      { address: address(att.agent), role: AccountRole.WRITABLE },
    ],
    data,
  };
  console.log(`funded agent with ${a.fund} SOL: ${await chain.send(owner, [transfer as any])}`);
}
const v = await chain.fetchVault(VAULT);
console.log(`vault agent is now ${v?.agent} (attestation mode ${v?.attestation.mode})`);
