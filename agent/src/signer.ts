import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  type KeyPairSigner,
} from "@solana/kit";
import { sha256Hex, hexToBytes } from "@glass-box/shared";

/**
 * Where the agent's signing key comes from.
 *  - dev: a local keypair file (solana-keygen format). No TEE claim.
 *  - tdx: a key derived inside a Phala dstack CVM (Intel TDX). The key never leaves the
 *    enclave; a TDX quote binds the public key into report_data so anyone can check that
 *    this exact key belongs to this exact measured code.
 */
export interface AgentIdentity {
  kind: "dev" | "tdx";
  signer: KeyPairSigner;
  attestation?: {
    teeType: number; // 5 = Intel TDX
    quoteHex: string;
    quoteHash: string; // sha256 of the raw quote bytes
    reportData: string; // hex, 64 bytes
    measurement: string; // hex, 48 bytes (MR_TD)
  };
}

/** report_data = sha256("glass-box/agent-key/v1:" + pubkey) right-padded to 64 bytes. */
export function reportDataFor(pubkey: string): Uint8Array {
  const out = new Uint8Array(64);
  out.set(hexToBytes(sha256Hex(`glass-box/agent-key/v1:${pubkey}`)));
  return out;
}

export async function loadDevIdentity(path: string): Promise<AgentIdentity> {
  if (!existsSync(path)) {
    // First run: create a fresh dev key. Gitignored (keys/).
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const s = await createKeyPairSignerFromPrivateKeyBytes(seed, true);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", s.keyPair.publicKey));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify([...seed, ...pub]));
  }
  const bytes = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")));
  return { kind: "dev", signer: await createKeyPairSignerFromBytes(bytes) };
}

/**
 * TDX identity via the dstack guest agent (/var/run/dstack.sock).
 * `@phala/dstack-sdk` is only needed inside the CVM, so it is imported lazily.
 */
export async function loadTdxIdentity(): Promise<AgentIdentity> {
  const mod: any = await import("@phala/dstack-sdk" as string);
  const client = new mod.DstackClient();
  const key = await client.getKey("glass-box/agent", "solana-ed25519");
  const seed: Uint8Array = (key.key as Uint8Array).slice(0, 32);
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, false);
  const reportData = reportDataFor(signer.address);
  const q = await client.getQuote(reportData);
  const quoteHex: string = q.quote.replace(/^0x/, "");
  const quote = hexToBytes(quoteHex);
  // TDX quote v4: 48-byte header, then the TD report body; MR_TD sits at body offset 136.
  const measurement = Buffer.from(quote.slice(48 + 136, 48 + 136 + 48)).toString("hex");
  return {
    kind: "tdx",
    signer,
    attestation: {
      teeType: 5,
      quoteHex,
      quoteHash: sha256Hex(quote),
      reportData: Buffer.from(reportData).toString("hex"),
      measurement,
    },
  };
}

export async function loadIdentity(): Promise<AgentIdentity> {
  if (process.env.GLASS_BOX_TEE === "dstack") return loadTdxIdentity();
  return loadDevIdentity(process.env.AGENT_KEYPAIR ?? "../keys/agent.json");
}
