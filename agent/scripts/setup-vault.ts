/**
 * Creates a devnet vault owned by OWNER_KEYPAIR, funds it with paper USDC and admits
 * the agent key. Prints the VAULT address to put in .env.
 *
 *   OWNER_KEYPAIR=../keys/deployer.json pnpm setup-vault [--id 1] [--fund 250]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { MINTS, defaultPolicy, hexToBytes } from "@glass-box/shared";
import { GlassBoxChain } from "../src/chain.js";
import { loadIdentity } from "../src/signer.js";

const { values: a } = parseArgs({ options: { id: { type: "string", default: "1" }, fund: { type: "string", default: "250" } } });
const env = process.env;
const chain = new GlassBoxChain(env.RPC_URL || "https://api.devnet.solana.com", env.PROGRAM_ID || undefined);
const owner = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(env.OWNER_KEYPAIR || "../keys/deployer.json", "utf8"))));
const id = await loadIdentity();
const vaultId = BigInt(a.id!);

console.log(`owner ${owner.address}\nagent ${id.signer.address} (${id.kind})`);
const { vault, ix } = await chain.createVault(owner, vaultId, defaultPolicy(MINTS.USDC));
if (await chain.fetchVault(vault)) {
  console.log(`vault ${vault} already exists`);
} else {
  const fund = chain.fundPaper(owner, vault, MINTS.USDC, BigInt(Math.round(Number(a.fund) * 1e6)));
  console.log(`create + fund: ${await chain.send(owner, [ix, fund])}`);
}

const register =
  id.kind === "tdx" && id.attestation
    ? chain.registerAgentQuote(owner, vault, id.signer, {
        teeType: id.attestation.teeType,
        measurement: hexToBytes(id.attestation.measurement),
        quoteHash: hexToBytes(id.attestation.quoteHash),
        expiresAt: 0n,
      })
    : chain.registerAgentDev(owner, vault, id.signer);
console.log(`register agent: ${await chain.send(owner, [register])}`);

const v = await chain.fetchVault(vault);
console.log(`\nVAULT=${vault}`);
console.log(`agent=${v?.agent} nonce=${v?.nonce} holdings=${v?.holdings.map((h) => `${h.amount}@${h.mint.slice(0, 4)}`).join(",")}`);
