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
    measurement: string; // hex, 48 bytes: RTMR3, which dstack extends with the app's compose hash
    mrtd?: string; // hex, 48 bytes: the base image measurement
    eventLog?: string; // dstack event log, lets a verifier replay RTMR3
  };
  /** dstack app identity, as reported by the guest agent. */
  app?: { appId?: string; composeHash?: string; instanceId?: string };
}

/**
 * Fields of a TDX v4 quote: a 48-byte header, then the 584-byte TD report body.
 * Body offsets (Intel TDX DCAP): MRTD 136, RTMR0..3 at 328/376/424/472, REPORTDATA 520.
 */
export function parseTdxQuote(quote: Uint8Array) {
  const at = (off: number, len: number) => Buffer.from(quote.slice(48 + off, 48 + off + len)).toString("hex");
  if (quote.length < 48 + 584) throw new Error(`TDX quote too short (${quote.length} bytes)`);
  const version = quote[0] | (quote[1] << 8);
  // v5 quotes insert a 6-byte body descriptor, which would shift every offset below.
  if (version !== 4) throw new Error(`unsupported quote version ${version} (expected 4)`);
  return { version, mrtd: at(136, 48), rtmr0: at(328, 48), rtmr1: at(376, 48), rtmr2: at(424, 48), rtmr3: at(472, 48), reportData: at(520, 64) };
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
  // DstackClientV0 speaks the guest API that every Phala TDX node serves: 0.5.x only has v0,
  // and 0.6 keeps v0 frozen alongside v1. (In SDK 0.6 the `DstackClient` alias is the v1
  // client, which has no getQuote and returns a msgpack attestation instead.)
  const client = new mod.DstackClientV0();
  const key = await client.getKey("glass-box/agent", "solana");
  // Same derivation as the SDK's own Solana helper: Keypair.fromSeed(key).
  const seed: Uint8Array = (key.key as Uint8Array).slice(0, 32);
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, false);
  const reportData = reportDataFor(signer.address);
  const q = await client.getQuote(reportData);
  const quoteHex: string = q.quote.replace(/^0x/, "");
  const quote = hexToBytes(quoteHex);
  const body = parseTdxQuote(quote);
  if (body.reportData !== Buffer.from(reportData).toString("hex")) {
    throw new Error("TDX quote does not carry this agent key in report_data");
  }
  let app: AgentIdentity["app"];
  try {
    const info = await client.info();
    app = { appId: info.app_id, composeHash: info.compose_hash ?? info.tcb_info?.compose_hash, instanceId: info.instance_id };  } catch {
    /* info() is optional context for verifiers */
  }
  return {
    kind: "tdx",
    signer,
    app,
    attestation: {
      teeType: 5,
      quoteHex,
      quoteHash: sha256Hex(quote),
      reportData: body.reportData,
      // dstack extends the app's compose hash into RTMR3, so RTMR3 identifies our code;
      // MR_TD only identifies Phala's base OS image.
      measurement: body.rtmr3,
      mrtd: body.mrtd,
      eventLog: q.event_log,
    },
  };
}

export async function loadIdentity(): Promise<AgentIdentity> {
  if (process.env.GLASS_BOX_TEE === "dstack") return loadTdxIdentity();
  return loadDevIdentity(process.env.AGENT_KEYPAIR || "../keys/agent.json");
}
