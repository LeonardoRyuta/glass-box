import { bytesToHex, hexToBytes, sha256Hex } from "./merkle.js";

/**
 * Intel TDX attestation helpers shared by the agent (which produces quotes inside a Phala CVM)
 * and verifiers (the web page, the owner's registration script).
 */

/** report_data = sha256("glass-box/agent-key/v1:" + pubkey), right-padded to 64 bytes. */
export function reportDataFor(pubkey: string): Uint8Array {
  const out = new Uint8Array(64);
  out.set(hexToBytes(sha256Hex(`glass-box/agent-key/v1:${pubkey}`)));
  return out;
}

/**
 * Fields of a TDX v4 quote: a 48-byte header, then the 584-byte TD report body.
 * Body offsets (Intel TDX DCAP): MRTD 136, RTMR0..3 at 328/376/424/472, REPORTDATA 520.
 * This reads the fields; it does not check Intel's signature (use a DCAP verifier for that).
 */
export function parseTdxQuote(quote: Uint8Array) {
  const at = (off: number, len: number) => bytesToHex(quote.slice(48 + off, 48 + off + len));
  if (quote.length < 48 + 584) throw new Error(`TDX quote too short (${quote.length} bytes)`);
  const version = quote[0] | (quote[1] << 8);
  // v5 quotes insert a 6-byte body descriptor, which would shift every offset below.
  if (version !== 4) throw new Error(`unsupported quote version ${version} (expected 4)`);
  return { version, mrtd: at(136, 48), rtmr0: at(328, 48), rtmr1: at(376, 48), rtmr2: at(424, 48), rtmr3: at(472, 48), reportData: at(520, 64) };
}

/** What a verifier needs to tie an agent key to a TDX quote. */
export interface TeeAttestation {
  agent: string;
  quoteHex: string;
  quoteHash: string;
  measurement: string; // RTMR3
  app?: { appId?: string; composeHash?: string; instanceId?: string };
  /** Independent DCAP verification of the quote's Intel signature chain, if one was run. */
  verifier?: { name: string; verified: boolean; reportUrl?: string; checkedAt?: string };
}

export interface TeeCheck {
  quoteHashOk: boolean;
  bindsKey: boolean;
  measurementOk: boolean;
}

/** Recompute everything about a published attestation that can be checked without Intel's PKI. */
export function checkTeeAttestation(a: TeeAttestation, signer: string): TeeCheck {
  const quote = hexToBytes(a.quoteHex);
  const q = parseTdxQuote(quote);
  return {
    quoteHashOk: sha256Hex(quote) === a.quoteHash,
    bindsKey: a.agent === signer && q.reportData === bytesToHex(reportDataFor(signer)),
    measurementOk: q.rtmr3 === a.measurement,
  };
}
