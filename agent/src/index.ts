import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import bs58 from "bs58";
import { address, createNoopSigner } from "@solana/kit";
import { MINTS, defaultPolicy, hexToBytes, sha256Hex } from "@glass-box/shared";
import { loadIdentity } from "./signer.js";
import { ClaudeBrain, RuleBrain, ScenarioBrain, type Brain } from "./brain.js";
import { ChainVault, LocalVault, type VaultBackend } from "./vault.js";
import { GlassBoxChain } from "./chain.js";
import { createX402Payer } from "./x402.js";
import { runTick } from "./tick.js";
import { startServer } from "./server.js";

const { values: a } = parseArgs({
  options: {
    once: { type: "boolean", default: false },
    interval: { type: "string", default: "300" },
    local: { type: "boolean", default: false },
    "rule-brain": { type: "boolean", default: false },
    scenario: { type: "string" },
    inject: { type: "string" },
    redteam: { type: "string" },
    serve: { type: "boolean", default: false },
    port: { type: "string", default: "8787" },
  },
});

const env = process.env;
const DATA = resolve(env.GLASS_BOX_DATA || "data");
const WATCHLIST = (env.WATCHLIST || `${MINTS.JUP},DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263,EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm`)
  .split(",").map((s) => s.trim()).filter(Boolean);
if (WATCHLIST.length === 0) console.warn("! WATCHLIST is empty: the agent has no tokens to consider.");
const MANDATE = env.MANDATE || "Grow a small USDC paper vault by taking only well-supported momentum trades in liquid Solana tokens. Capital preservation first.";

function loadSecret(v: string): Uint8Array {
  const s = v.trim();
  if (s.startsWith("[")) return Uint8Array.from(JSON.parse(s));
  if (/\.(json)$/.test(s)) return Uint8Array.from(JSON.parse(readFileSync(s, "utf8")));
  return bs58.decode(s);
}

async function main() {
  const id = await loadIdentity();
  console.log(`agent ${id.signer.address} (${id.kind})`);

  let vault: VaultBackend;
  let chain: GlassBoxChain | undefined;
  let network: string;
  if (a.local || !env.VAULT) {
    network = "local";
    vault = new LocalVault(resolve(DATA, "local-vault.json"), {
      address: bs58.encode(hexToBytes(sha256Hex(`glass-box/local-vault/${id.signer.address}`))),
      agent: id.signer.address,
      policy: defaultPolicy(MINTS.USDC),
      fund: [{ mint: MINTS.USDC, amount: 250_000_000n }],
    });
  } else {
    network = env.CLUSTER || "devnet";
    chain = new GlassBoxChain(env.RPC_URL || "https://api.devnet.solana.com", env.PROGRAM_ID || undefined);
    vault = new ChainVault(chain, env.VAULT, id.signer);
  }

  let brain: Brain;
  if (a.scenario) {
    brain = new ScenarioBrain(a.scenario);
  } else if (!a["rule-brain"] && (env.ANTHROPIC_API_KEY || env.GLASS_BOX_BRAIN === "claude")) {
    brain = new ClaudeBrain(env.CLAUDE_MODEL || "claude-opus-5-5");
  } else {
    brain = new RuleBrain();
  }

  const x402 = env.X402_SECRET
    ? await createX402Payer({
        secretKey: loadSecret(env.X402_SECRET),
        rpcUrl: env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com",
        budgetAtomic: BigInt(Math.round(Number(env.X402_BUDGET_USDC || "0.25") * 1e6)),
      })
    : undefined;
  if (x402) console.log(`x402 payer ${x402.address}, budget ${env.X402_BUDGET_USDC || "0.25"} USDC`);

  const cgOpts = { apiKey: env.COINGECKO_API_KEY, x402, preferX402: !!x402 };
  console.log(`vault ${(await vault.view()).address} (${vault.kind}), brain ${brain.model ?? "claude"}, data: ${x402 ? "CoinGecko via x402" : cgOpts.apiKey ? "CoinGecko Pro API" : "CoinGecko/GeckoTerminal public API"}`);

  if (a.serve) {
    // Public: the key, and for a TEE identity the quote binding it to the measured code. No secrets.
    // A TEE agent publishes a registration transaction it has already co-signed; the owner checks it and signs.
    const registration =
      chain && id.attestation && env.VAULT
        ? async () => {
            const v = await chain!.fetchVault(env.VAULT!);
            if (!v) throw new Error("vault not found");
            const days = Number(env.ATTESTATION_DAYS || "14");
            const expiresAt = BigInt(Math.floor(Date.now() / 1000) + days * 86400);
            const ix = chain!.registerAgentQuote(createNoopSigner(address(v.owner)), env.VAULT!, id.signer, {
              teeType: id.attestation!.teeType,
              measurement: hexToBytes(id.attestation!.measurement),
              quoteHash: hexToBytes(id.attestation!.quoteHash),
              expiresAt,
            });
            return { vault: env.VAULT, owner: v.owner, agent: id.signer.address, quoteHash: id.attestation!.quoteHash, measurement: id.attestation!.measurement, expiresAt: expiresAt.toString(), tx: await chain!.partiallySigned(v.owner, [ix]) };
          }
        : undefined;
    startServer(DATA, Number(a.port), vault, { kind: id.kind, agent: id.signer.address, attestation: id.attestation, app: id.app }, registration);
  }
  if (id.attestation) {
    console.log(`TDX quote ${id.attestation.quoteHash.slice(0, 16)}…, RTMR3 ${id.attestation.measurement.slice(0, 16)}…${id.app?.appId ? `, app ${id.app.appId}` : ""}`);
  }

  const tick = async () => {
    console.log(`\n[${new Date().toISOString()}] tick`);
    try {
      // On chain, a new key (e.g. one just generated in a TEE) can't submit until the owner registers it.
      if (vault.kind === "chain") {
        const v = await vault.view();
        if (v.agent !== id.signer.address) {
          console.log(`  waiting: the owner has not registered ${id.signer.address} on this vault yet`);
          return;
        }
      }
      await runTick({
        vault, brain, agentAddress: id.signer.address, watchlist: WATCHLIST, mandate: MANDATE,
        cg: cgOpts, dataDir: DATA, network, inject: a.inject,
        redteamSizeMultiplier: a.redteam ? Number(a.redteam) : undefined,
      });
    } catch (e) {
      console.error(`  tick failed: ${(e as Error).stack ?? e}`);
      if (a.once) process.exitCode = 1;
    }
  };

  await tick();
  if (!a.once) setInterval(tick, Number(a.interval) * 1000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
