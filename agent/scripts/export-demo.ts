/**
 * Publishes the agent's decision bundles as a static snapshot for the web verifier:
 *   web/public/demo/index.json, web/public/demo/<vault>/<nonce>.json
 *   web/public/demo/attestations.json  (agent key -> TDX attestation, when --tee is given)
 *
 * Usage: pnpm export-demo [vault] [--label "..."] [--rpc url] [--tee https://<agent-api>]
 *
 * --tee pulls the bundles a TEE agent wrote inside its CVM, saves its attestation, and asks
 * Phala's public DCAP verifier to check the quote's Intel signature chain.
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkTeeAttestation, type TeeAttestation } from "@glass-box/shared";

const DATA = resolve(process.env.GLASS_BOX_DATA || "data");
const OUT = resolve("../web/public/demo");
const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const vault = args[0] && !args[0].startsWith("--") ? args[0] : readdirSync(join(DATA, "bundles"))[0];
if (!vault) throw new Error("no bundles to export");
const src = join(DATA, "bundles", vault);
mkdirSync(src, { recursive: true });

// Attestations already published stay published: a decision signed in a TEE remains so after the CVM is gone.
const attFile = join(OUT, "attestations.json");
const attestations: Record<string, TeeAttestation> = existsSync(attFile) ? JSON.parse(readFileSync(attFile, "utf8")) : {};

const tee = flag("--tee")?.replace(/\/+$/, "");
if (tee) {
  const get = async (p: string) => {
    const r = await fetch(`${tee}${p}`);
    if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
    return r.json() as Promise<any>;
  };
  const list: { nonce: string }[] = await get(`/api/bundles/${vault}`);
  let pulled = 0;
  for (const { nonce } of list) {
    const f = join(src, `${nonce}.json`);
    if (existsSync(f)) continue;
    writeFileSync(f, JSON.stringify(await get(`/api/bundles/${vault}/${nonce}`), null, 2));
    pulled++;
  }
  console.log(`pulled ${pulled} bundles from the TEE agent`);

  const att = await get("/api/attestation");
  if (att.kind !== "tdx") throw new Error(`--tee agent is not running in a TEE (kind ${att.kind})`);
  const a: TeeAttestation = {
    agent: att.agent,
    quoteHex: att.attestation.quoteHex,
    quoteHash: att.attestation.quoteHash,
    measurement: att.attestation.measurement,
    app: att.app,
  };
  const c = checkTeeAttestation(a, a.agent);
  if (!c.quoteHashOk || !c.bindsKey || !c.measurementOk) throw new Error(`attestation does not check out: ${JSON.stringify(c)}`);

  // Independent check of Intel's signature chain (DCAP), via Phala's public verifier.
  const v = await fetch("https://cloud-api.phala.com/api/v1/attestations/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hex: a.quoteHex }),
  }).then((r) => r.json() as Promise<any>);
  a.verifier = {
    name: "Phala TEE Attestation Explorer (DCAP)",
    verified: v?.quote?.verified === true,
    reportUrl: v?.checksum ? `https://proof.t16z.com/reports/${v.checksum}` : undefined,
    checkedAt: new Date().toISOString(),
  };
  if (!a.verifier.verified) throw new Error("Phala's verifier did not verify the quote");
  attestations[a.agent] = a;
  console.log(`attestation for ${a.agent}: verified by ${a.verifier.name} (${a.verifier.reportUrl})`);
}

const files = readdirSync(src).filter((f) => /^\d+\.json$/.test(f));
const nonces = files.map((f) => f.replace(".json", "")).sort((x, y) => Number(y) - Number(x));
const first = JSON.parse(readFileSync(join(src, files[0]), "utf8"));

rmSync(join(OUT, vault), { recursive: true, force: true });
mkdirSync(join(OUT, vault), { recursive: true });
for (const f of files) copyFileSync(join(src, f), join(OUT, vault, f));
writeFileSync(attFile, JSON.stringify(attestations, null, 2));
writeFileSync(join(OUT, "index.json"), JSON.stringify({
  label: flag("--label") ?? "Published snapshot",
  vault,
  network: first.network,
  rpc: flag("--rpc"),
  nonces,
  exportedAt: new Date().toISOString(),
}, null, 2));
console.log(`exported ${files.length} bundles for ${vault} to ${OUT}`);
