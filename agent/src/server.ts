import { createServer } from "node:http";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { VaultBackend } from "./vault.js";

/**
 * Read-only evidence API so anyone can fetch the raw bundle behind a receipt and
 * re-verify it. No secrets live in bundles (URLs are redacted before hashing).
 *   GET /api/vault                 -> current vault view
 *   GET /api/bundles/:vault        -> [{nonce, status, ...summary}]
 *   GET /api/bundles/:vault/:nonce -> full bundle
 *   GET /api/attestation           -> the agent's key and, inside a TEE, its TDX quote
 *   GET /api/registration          -> (TEE only) a register_agent_quote tx the agent has co-signed,
 *                                     for the vault owner to check, sign and send
 */
export function startServer(dataDir: string, port: number, vault: VaultBackend, identity?: unknown, registration?: () => Promise<unknown>) {
  const bundles = (v: string) => join(dataDir, "bundles", v);
  const safe = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
  const send = (res: any, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(typeof body === "string" ? body : JSON.stringify(body, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
  };
  createServer(async (req, res) => {
    const parts = (req.url ?? "/").split("?")[0].split("/").filter(Boolean);
    try {
      if (parts[0] !== "api") return send(res, 404, { error: "not found" });
      if (parts[1] === "vault") return send(res, 200, await vault.view());
      if (parts[1] === "attestation") return send(res, 200, identity ?? { kind: "unknown" });
      if (parts[1] === "registration") return registration ? send(res, 200, await registration()) : send(res, 404, { error: "not a TEE agent on chain" });
      if (parts[1] === "bundles" && parts[2] && safe(parts[2])) {
        const dir = bundles(parts[2]);
        if (!existsSync(dir)) return send(res, 200, []);
        if (parts[3]) {
          if (!/^\d+$/.test(parts[3])) return send(res, 400, { error: "bad nonce" });
          const f = join(dir, `${parts[3]}.json`);
          return existsSync(f) ? send(res, 200, readFileSync(f, "utf8")) : send(res, 404, { error: "no bundle" });
        }
        const list = readdirSync(dir)
          .filter((f) => /^\d+\.json$/.test(f))
          .map((f) => {
            const b = JSON.parse(readFileSync(join(dir, f), "utf8"));
            const r = JSON.parse(b.rationaleJson);
            return { nonce: b.nonce, status: b.status, blockReasonText: b.blockReasonText, createdAt: b.createdAt, action: r.final.action, token: r.final.token_symbol, size: r.final.size_usd, ref: b.ref };
          })
          .sort((x, y) => Number(y.nonce) - Number(x.nonce));
        return send(res, 200, list);
      }
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, 500, { error: (e as Error).message });
    }
  }).listen(port, () => console.log(`evidence API on http://localhost:${port}/api`));
}
