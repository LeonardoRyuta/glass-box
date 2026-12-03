import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { loadTdxIdentity, parseTdxQuote, reportDataFor } from "../src/signer.js";

/** A v4 TDX quote: 48-byte header + 584-byte TD report body, with chosen RTMR3 and report_data. */
function fakeQuote(reportData: Uint8Array, rtmr3Byte = 0x33): Uint8Array {
  const q = new Uint8Array(48 + 584 + 100);
  q[0] = 4; // version, little-endian u16
  q.fill(0x11, 48 + 136, 48 + 136 + 48); // MRTD
  q.fill(rtmr3Byte, 48 + 472, 48 + 472 + 48); // RTMR3
  q.set(reportData, 48 + 520);
  return q;
}

/**
 * A stand-in for the dstack guest agent, speaking the v0 HTTP API the real SDK uses.
 * `tamper` makes it quote different report data than it was asked for.
 */
async function fakeGuestAgent(tamper = false) {
  const seed = new Uint8Array(32).fill(7);
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const p = JSON.parse(body || "{}");
      let out: unknown;
      if (req.url === "/GetKey") out = { key: Buffer.from(seed).toString("hex"), signature_chain: [] };
      else if (req.url === "/GetQuote") {
        const rd = Buffer.from(p.report_data, "hex");
        if (tamper) rd[0] ^= 0xff;
        out = { quote: Buffer.from(fakeQuote(rd)).toString("hex"), event_log: "[]" };
      } else if (req.url === "/Info") out = { app_id: "ab12", instance_id: "cd34", compose_hash: "ef56", tcb_info: "{}" };
      else return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("parseTdxQuote reads RTMR3 and report_data at the TDX v4 offsets", () => {
  const rd = reportDataFor("3EnGDZ6LmQo3pPppCvoDQBiniaahB82HR2aAVBkTijQN");
  const p = parseTdxQuote(fakeQuote(rd));
  assert.equal(p.version, 4);
  assert.equal(p.rtmr3, "33".repeat(48));
  assert.equal(p.mrtd, "11".repeat(48));
  assert.equal(p.reportData, Buffer.from(rd).toString("hex"));
  const v5 = fakeQuote(rd);
  v5[0] = 5;
  assert.throws(() => parseTdxQuote(v5), /unsupported quote version 5/);
});

test("the TDX identity binds the derived key into the quote, via the real dstack SDK", async () => {
  const { server, url } = await fakeGuestAgent();
  process.env.DSTACK_SIMULATOR_ENDPOINT = url;
  try {
    const id = await loadTdxIdentity();
    assert.equal(id.kind, "tdx");
    assert.equal(id.attestation!.reportData, Buffer.from(reportDataFor(id.signer.address)).toString("hex"));
    assert.equal(id.attestation!.measurement, "33".repeat(48)); // RTMR3, not MRTD
    assert.equal(id.app?.appId, "ab12");
    // Deterministic: the same guest key always gives the same Solana address.
    assert.equal((await loadTdxIdentity()).signer.address, id.signer.address);
  } finally {
    delete process.env.DSTACK_SIMULATOR_ENDPOINT;
    server.close();
  }
});

test("a quote that does not carry the agent key is refused", async () => {
  const { server, url } = await fakeGuestAgent(true);
  process.env.DSTACK_SIMULATOR_ENDPOINT = url;
  try {
    await assert.rejects(loadTdxIdentity(), /does not carry this agent key/);
  } finally {
    delete process.env.DSTACK_SIMULATOR_ENDPOINT;
    server.close();
  }
});
