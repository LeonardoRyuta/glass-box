/**
 * Publishes the agent's decision bundles as a static snapshot for the web verifier:
 *   web/public/demo/index.json and web/public/demo/<vault>/<nonce>.json
 * Usage: pnpm export-demo [vault] [--label "..."] [--rpc url]
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DATA = resolve(process.env.GLASS_BOX_DATA ?? "data");
const OUT = resolve("../web/public/demo");
const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const vaults = readdirSync(join(DATA, "bundles"));
const vault = args[0] && !args[0].startsWith("--") ? args[0] : vaults[0];
if (!vault) throw new Error("no bundles to export");
const src = join(DATA, "bundles", vault);
const files = readdirSync(src).filter((f) => /^\d+\.json$/.test(f));
const nonces = files.map((f) => f.replace(".json", "")).sort((a, b) => Number(b) - Number(a));
const first = JSON.parse(readFileSync(join(src, files[0]), "utf8"));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, vault), { recursive: true });
for (const f of files) copyFileSync(join(src, f), join(OUT, vault, f));
writeFileSync(join(OUT, "index.json"), JSON.stringify({
  label: flag("--label") ?? "Published snapshot",
  vault,
  network: first.network,
  rpc: flag("--rpc"),
  nonces,
  exportedAt: new Date().toISOString(),
}, null, 2));
console.log(`exported ${files.length} bundles for ${vault} to ${OUT}`);
