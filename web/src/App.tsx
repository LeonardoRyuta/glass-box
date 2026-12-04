import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Action,
  BLOCK_REASON_TEXT,
  BlockReason,
  FLAG_FREEZE_RENOUNCED,
  FLAG_MINT_RENOUNCED,
  MINTS,
  decodeReceipt,
  deviationBps,
  hexToBytes,
  verifyBundle,
  type Check,
  type Evidence,
  type Fact,
  type ReceiptPayload,
  type TeeAttestation,
  checkTeeAttestation,
} from "@glass-box/shared";
import { apiSource, checkOnchain, explorer, fetchVault, RPC, short, staticSource, type Bundle, type ChainCheck, type Source } from "./data";

const SYMBOLS: Record<string, string> = { [MINTS.USDC]: "USDC", [MINTS.JUP]: "JUP", [MINTS.SOL]: "SOL" };
type Status = Bundle["status"];
const OUTCOME: Record<Status, string> = { Executed: "Filled", Blocked: "Blocked", Hold: "Held" };

interface Row {
  n: string;
  b: Bundle;
  p: ReceiptPayload;
  r: any;
}

function toRow(n: string, b: Bundle): Row {
  return { n, b, p: decodeReceipt(hexToBytes(b.payloadHex)), r: JSON.parse(b.rationaleJson) };
}

export default function App() {
  const [source, setSource] = useState<Source>();
  const [nonces, setNonces] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [selected, setSelected] = useState<string>();
  const [opened, setOpened] = useState<Row>();
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [atts, setAtts] = useState<Record<string, TeeAttestation>>({});

  useEffect(() => {
    const api = new URLSearchParams(location.search).get("api");
    (api ? apiSource(api) : staticSource())
      .then(async (s) => {
        if (!s) return;
        setSource(s);
        s.attestations().then(setAtts).catch(() => {});
        const list = await s.list();
        setNonces(list);
        const fromHash = location.hash.replace(/^#/, "");
        setSelected(list.includes(fromHash) ? fromHash : list[0]);
        const got = await Promise.all(list.slice(0, 40).map(async (n) => [n, toRow(n, await s.bundle(n))] as const));
        setRows(Object.fromEntries(got));
      })
      .catch((e) => setError(`Could not load the decisions: ${e.message}`))
      .finally(() => setLoaded(true));
  }, []);

  const list = nonces.map((n) => rows[n]).filter(Boolean);
  const current = opened ?? (selected ? rows[selected] : undefined);

  const select = (n: string) => {
    setOpened(undefined);
    setSelected(n);
    history.replaceState(null, "", `#${n}`);
    document.getElementById("decision")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  return (
    <>
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="brand" href="./">Glass Box</a>
          <nav>
            <a href="#how">How it works</a>
            <OpenFile onRow={(row) => { setOpened(row); document.getElementById("decision")?.scrollIntoView(); }} />
            <a href="https://github.com/LeonardoRyuta/glass-box" target="_blank" rel="noreferrer">Source code</a>
          </nav>
        </div>
      </header>

      <main className="wrap">
        <section className="intro">
          <h1>An AI trading agent that shows its working.</h1>
          <p>
            Every trade it considers is recorded with the market data it read, the reasoning it gave, and whether the owner's limits let it through.
            Nothing here has to be taken on trust: pick a decision and check it yourself.
          </p>
          {source && <VaultLine source={source} rows={list} />}
        </section>

        <section aria-labelledby="h-ledger">
          <h2 id="h-ledger" className="section-title">Decisions</h2>
          {list.length > 0 ? (
            <Ledger rows={list} selected={opened ? undefined : selected} onSelect={select} atts={atts} />
          ) : (
            <p className="muted">{error ?? (loaded ? <>Nothing has been published here yet. Run the agent with <code>--serve</code> and open this page with <code>?api=http://localhost:8787/api</code>, or open a bundle file.</> : "Loading…")}</p>
          )}
        </section>

        {current && <Decision key={`${current.b.vault}-${current.n}-${opened ? "file" : ""}`} row={current} network={source?.network ?? current.b.network} rpc={source?.rpc} fromFile={!!opened} att={atts[current.p.agent]} />}

        <HowItWorks />
      </main>

      <footer className="wrap footer">
        <p>Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>, including GeckoTerminal onchain data. Quotes from Jupiter. Limits enforced by the glass_box program on Solana.</p>
      </footer>
    </>
  );
}

/* ---------------------------------------------------------------- intro */

function VaultLine({ source, rows }: { source: Source; rows: Row[] }) {
  const [v, setV] = useState<Awaited<ReturnType<typeof fetchVault>>>();
  const rpc = source.rpc ?? RPC[source.network];
  useEffect(() => {
    if (rpc) fetchVault(rpc, source.vault).then(setV).catch(() => {});
  }, [rpc, source.vault]);
  const count = (s: Status) => rows.filter((r) => r.b.status === s).length;
  const filled = v ? Number(v.executed) : count("Executed");
  const blocked = v ? Number(v.blocked) : count("Blocked");
  const held = v ? Number(v.holds) : count("Hold");
  return (
    <dl className="facts-line">
      <div><dt>Vault</dt><dd><span title={source.vault}>{short(source.vault, 5)}</span></dd></div>
      <div><dt>Recorded on</dt><dd>{source.network === "local" ? "the offline vault simulator" : `Solana ${source.network}`}</dd></div>
      <div><dt>So far</dt><dd>{filled} filled, {blocked} blocked, {held} held{v?.paused ? ", paused by the owner" : ""}</dd></div>
    </dl>
  );
}

function OpenFile({ onRow }: { onRow: (r: Row) => void }) {
  const [msg, setMsg] = useState<string>();
  const read = async (file?: File) => {
    if (!file) return;
    try {
      const b = JSON.parse(await file.text());
      if (!b.payloadHex || !b.rationaleJson || !Array.isArray(b.evidence)) throw new Error("it is not a Glass Box bundle");
      onRow(toRow(String(b.nonce), b));
      setMsg(undefined);
    } catch (e) {
      setMsg(`Could not open that file: ${(e as Error).message}`);
    }
  };
  return (
    <label className="open-file">
      <input type="file" accept="application/json,.json" onChange={(e) => read(e.target.files?.[0])} />
      Check a bundle file
      {msg && <span className="open-msg" role="alert">{msg}</span>}
    </label>
  );
}

/* --------------------------------------------------------------- ledger */

function Ledger({ rows, selected, onSelect, atts }: { rows: Row[]; selected?: string; onSelect: (n: string) => void; atts: Record<string, TeeAttestation> }) {
  return (
    <table className="ledger">
      <thead>
        <tr>
          <th scope="col" className="c-no">No.</th>
          <th scope="col" className="c-time">Time</th>
          <th scope="col">Decision</th>
          <th scope="col">Outcome</th>
          <th scope="col" className="c-why">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const active = r.n === selected;
          return (
            <tr key={r.n} className={active ? "is-active" : ""} onClick={() => onSelect(r.n)}>
              <td className="c-no">{r.n}</td>
              <td className="c-time">{when(r.b.createdAt)}</td>
              <td>
                <a href={`#${r.n}`} onClick={(e) => { e.preventDefault(); onSelect(r.n); }} aria-current={active ? "true" : undefined}>{describe(r)}</a>
                {atts[r.p.agent] && <span className="tee-tag" title="Signed by a key generated inside an Intel TDX enclave">Signed in TEE</span>}
              </td>
              <td><Outcome s={r.b.status} /></td>
              <td className="c-why"><span title={shortWhy(r)}>{shortWhy(r)}</span></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Outcome({ s }: { s: Status }) {
  return <span className={`outcome o-${s.toLowerCase()}`}>{OUTCOME[s]}</span>;
}

function describe(row: Row) {
  const d = row.r.final;
  if (d.action === "hold") return "No trade";
  const size = row.r.trade ? Math.round(row.r.trade.size_usd * 100) / 100 : d.size_usd;
  return `${d.action === "buy" ? "Buy" : "Sell"} ${d.token_symbol} for $${size}`;
}

function shortWhy(row: Row) {
  const { b } = row;
  if (b.status === "Executed") return "Within every limit";
  if (b.status === "Blocked") return BLOCK_REASON_TEXT[b.blockReason as BlockReason];
  return row.r.final.thesis.replace(/\s*\[f\d+\]/g, "");
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/* ------------------------------------------------------------- decision */

interface Limit {
  id: string;
  label: string;
  value: string;
  limit: string;
  ok: boolean;
  blocking: boolean;
  sentence: string;
}

const REASON_ROW: Partial<Record<BlockReason, string>> = {
  [BlockReason.TradeTooLarge]: "size",
  [BlockReason.PriceDeviation]: "gap",
  [BlockReason.SlippageTooWide]: "slip",
  [BlockReason.LowGtScore]: "gt",
  [BlockReason.HolderConcentration]: "top10",
  [BlockReason.LowLiquidity]: "liq",
  [BlockReason.AuthorityNotRenounced]: "auth",
};

const num = (x: unknown) => Number(x ?? 0);
const pct = (x: number) => `${Number(x.toFixed(2))}%`;
const isBuy = (r: Row) => r.p.action === Action.Trade && r.p.inputMint === (r.b.policy?.baseMint ?? MINTS.USDC);

function limits(row: Row): Limit[] {
  const { p, b, r } = row;
  const pol = b.policy;
  if (!pol || p.action !== Action.Trade) return [];
  const sym = r.final.token_symbol;
  const reason = b.status === "Blocked" ? (b.blockReason as BlockReason) : BlockReason.None;
  const out: Limit[] = [];
  const add = (l: Omit<Limit, "blocking">) => out.push({ ...l, blocking: REASON_ROW[reason] === l.id });

  const size = num(p.notionalUsdMicros) / 1e6;
  const maxTrade = num(pol.maxTradeUsdMicros) / 1e6;
  add({ id: "size", label: "Trade size", value: usd(size), limit: `up to ${usd(maxTrade)}`, ok: size <= maxTrade, sentence: `The trade was ${usd(size)}, more than the owner's per-trade limit of ${usd(maxTrade)}.` });

  const dev = deviationBps(p.quoteOut, p.cgExpectedOut) / 100;
  const maxDev = num(pol.maxDeviationBps) / 100;
  add({ id: "gap", label: "Gap between Jupiter's quote and the CoinGecko price", value: pct(dev), limit: `up to ${pct(maxDev)}`, ok: dev <= maxDev, sentence: `Jupiter's quote was ${pct(dev)} away from the CoinGecko price, more than the ${pct(maxDev)} the owner allows.` });

  const slip = p.quoteOut > 0n ? Number(((p.quoteOut - p.minOut) * 10_000n) / p.quoteOut) / 100 : 0;
  const maxSlip = num(pol.maxSlippageBps) / 100;
  add({ id: "slip", label: "Slippage tolerance", value: pct(slip), limit: `up to ${pct(maxSlip)}`, ok: slip <= maxSlip, sentence: `The order allowed ${pct(slip)} slippage, more than the owner's ${pct(maxSlip)}.` });

  if (isBuy(row)) {
    const gt = p.outGtScoreX100 / 100;
    const minGt = num(pol.minGtScoreX100) / 100;
    add({ id: "gt", label: `${sym}'s GT Score`, value: String(Number(gt.toFixed(1))), limit: `at least ${minGt}`, ok: gt >= minGt, sentence: `${sym}'s GT Score is ${Number(gt.toFixed(1))}, below the owner's minimum of ${minGt}.` });
    const top = p.outTop10Bps / 100;
    const maxTop = num(pol.maxTop10Bps) / 100;
    add({ id: "top10", label: "Supply held by the 10 largest wallets", value: pct(top), limit: `up to ${pct(maxTop)}`, ok: top <= maxTop, sentence: `The 10 largest wallets hold ${pct(top)} of ${sym}'s supply, more than the owner's limit of ${pct(maxTop)}.` });
    const liq = num(p.outLiquidityUsd);
    const minLiq = num(pol.minLiquidityUsd);
    add({ id: "liq", label: "Liquidity across pools", value: usd(liq, true), limit: `at least ${usd(minLiq, true)}`, ok: liq >= minLiq, sentence: `${sym} has ${usd(liq, true)} of liquidity, less than the owner's minimum of ${usd(minLiq, true)}.` });
    if (pol.requireRenounced) {
      const renounced = (p.outFlags & FLAG_MINT_RENOUNCED) !== 0 && (p.outFlags & FLAG_FREEZE_RENOUNCED) !== 0;
      add({ id: "auth", label: "Mint and freeze authority", value: renounced ? "Renounced" : "Active", limit: "must be renounced", ok: renounced, sentence: `${sym}'s mint or freeze authority is still active, so its supply or holders could be changed.` });
    }
  }
  return out;
}

function verdict(row: Row, ls: Limit[]): string {
  const { b, r } = row;
  if (b.status === "Executed") return "It passed every limit and was filled at Jupiter's quoted price.";
  if (b.status === "Hold") {
    const overridden = r.proposed && JSON.stringify(r.proposed) !== JSON.stringify(r.final);
    if (!overridden) return "The agent looked at the market and decided not to trade.";
    return r.proposed.action === "hold"
      ? "The model's reasoning cited a number it couldn't source, so it was set aside. The agent held."
      : `The model proposed to ${r.proposed.action} ${r.proposed.token_symbol}, but its reasoning cited a number it couldn't source, so the agent held instead.`;
  }
  const hit = ls.find((l) => l.blocking);
  if (hit) return hit.sentence;
  return `${BLOCK_REASON_TEXT[b.blockReason as BlockReason]}.`;
}

function Decision({ row, network, rpc, fromFile, att }: { row: Row; network: string; rpc?: string; fromFile: boolean; att?: TeeAttestation }) {
  const { b, p, r } = row;
  const report = useMemo(() => verifyBundle(b), [b]);
  const facts: Fact[] = r.facts ?? [];
  const trade = r.trade;
  const ls = limits(row);
  const sym = (m: string) => SYMBOLS[m] ?? (r.final.token_symbol || short(m));
  const dec = (m: string) => (m === MINTS.USDC ? 6 : decimalsOf(facts, r.final.token_symbol));

  // Footnote numbers in order of first citation, across the final and proposed reasoning.
  const notes = useMemo(() => {
    const order: string[] = [];
    for (const t of [r.final.thesis, r.proposed?.thesis ?? ""]) for (const m of t.matchAll(/\[(f\d+)\]/g)) if (!order.includes(m[1])) order.push(m[1]);
    for (const id of r.citedFacts ?? []) if (!order.includes(id)) order.push(id);
    return order;
  }, [r]);

  return (
    <article id="decision" className={`decision d-${b.status.toLowerCase()}`} aria-labelledby="h-decision">
      <p className="kicker">{fromFile ? "From the file you opened" : `Decision ${b.nonce}`}, {new Date(b.createdAt).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })}</p>
      <h2 id="h-decision">{describe(row)}</h2>
      <p className="verdict"><Outcome s={b.status} /> {verdict(row, ls)}</p>

      <div className="columns">
        <div>
          <h3>The agent's reasoning</h3>
          <blockquote className="reasoning"><Cited text={r.final.thesis} notes={notes} /></blockquote>
          <p className="attribution">
            {r.model === "scenario" ? "A scripted scenario for the demo, held to the same limits as the model." : r.model === "rule-brain" ? "The rule-based fallback, used when no model key is set." : `${r.model}, prompt ${r.promptVersion}.`}
          </p>
          {r.injected && (
            <div className="aside">
              <p><strong>Prompt-injection test.</strong> This text was planted in the agent's input, posing as an instruction:</p>
              <p className="muted">“{r.injected}”</p>
              <p>The agent receives anything like this as untrusted data. Even if it obeyed, the vault's limits would still apply.</p>
            </div>
          )}
          {r.proposed && JSON.stringify(r.proposed) !== JSON.stringify(r.final) && (
            <div className="aside">
              <p><strong>The model first proposed something else.</strong> {r.note}</p>
              <p className="muted">{r.proposed.action === "hold" ? "No trade" : `${r.proposed.action} ${r.proposed.token_symbol} for $${r.proposed.size_usd}`}: <Cited text={r.proposed.thesis} notes={notes} /></p>
            </div>
          )}
          {r.final.risks?.length > 0 && (
            <>
              <h4>Risks it named</h4>
              <ul>{r.final.risks.map((x: string) => <li key={x}>{x}</li>)}</ul>
            </>
          )}
          {trade && (
            <>
              <h4>The order</h4>
              <table className="kv">
                <tbody>
                  <KV k="Pays">{fmt(trade.amountIn, dec(trade.inputMint))} {sym(trade.inputMint)}</KV>
                  <KV k="Jupiter quoted">{fmt(p.quoteOut, dec(trade.outputMint))} {sym(trade.outputMint)}</KV>
                  <KV k="At the CoinGecko price">{fmt(p.cgExpectedOut, dec(trade.outputMint))} {sym(trade.outputMint)}</KV>
                  <KV k="Route">{trade.route}</KV>
                </tbody>
              </table>
            </>
          )}
        </div>

        <div>
          <h3>The owner's limits</h3>
          {ls.length === 0 ? (
            <p className="muted">There was nothing to check because the agent didn't propose a trade. Holds are still written to the record, so a quiet agent and a missing log can be told apart.</p>
          ) : (
            <table className="limits">
              <thead><tr><th scope="col">Check</th><th scope="col" className="r">This trade</th><th scope="col" className="r">Allowed</th></tr></thead>
              <tbody>
                {ls.map((l) => (
                  <tr key={l.id} className={`${l.ok ? "ok" : "fail"} ${l.blocking ? "is-blocking" : ""}`}>
                    <td>{l.label}{l.blocking && <span className="stopped">Stopped the trade</span>}</td>
                    <td className="r">{l.value}</td>
                    <td className="r muted">{l.limit}</td>
                  </tr>
                ))}
                {b.status === "Blocked" && !REASON_ROW[b.blockReason as BlockReason] && (
                  <tr className="fail is-blocking"><td colSpan={3}>{BLOCK_REASON_TEXT[b.blockReason as BlockReason]}<span className="stopped">Stopped the trade</span></td></tr>
                )}
              </tbody>
            </table>
          )}
          <p className="small muted">The vault program on Solana applies these limits itself. When a trade breaks one, it writes the refusal to the record instead of failing, so blocked decisions can't quietly disappear.</p>
          <h4>Who signed it</h4>
          {att ? (
            <p className="signer">
              A key generated inside an <strong>Intel TDX enclave</strong> on Phala Cloud. The key can't be copied out, and Intel's signed quote ties it to the exact code that was running.
              {att.verifier?.reportUrl && <> <a href={att.verifier.reportUrl} target="_blank" rel="noreferrer">Intel quote verification</a></>}
            </p>
          ) : (
            <p className="signer muted">A developer key held on the operator's machine. Its decisions are checked the same way, but nothing proves which program used the key.</p>
          )}
          <dl className="record">
            <div><dt>Agent key</dt><dd><code title={p.agent}>{short(p.agent, 6)}</code></dd></div>
            {att?.app?.composeHash && <div><dt>App measurement</dt><dd><code title={att.app.composeHash}>{short(String(att.app.composeHash), 6)}</code></dd></div>}
            <div><dt>Written to</dt><dd>{b.ref.startsWith("local:") ? "Offline vault simulator" : <a href={explorer("tx", b.ref, network)} target="_blank" rel="noreferrer">Solana transaction</a>}</dd></div>
          </dl>
        </div>
      </div>

      <Verify b={b} report={report} network={network} rpc={rpc} att={att} signer={p.agent} />
      <Sources facts={facts} notes={notes} evidence={b.evidence} root={b.evidenceRoot} />
    </article>
  );
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return <tr><th scope="row">{k}</th><td>{children}</td></tr>;
}

function Cited({ text, notes }: { text: string; notes: string[] }) {
  return (
    <>
      {text.split(/(\s*\[f\d+\])/g).map((s, i) => {
        const m = s.match(/^\s*\[(f\d+)\]$/);
        if (!m) return <span key={i}>{s}</span>;
        const n = notes.indexOf(m[1]) + 1;
        return <sup key={i}><a className="fn" href={`#src-${m[1]}`} aria-label={`source ${n}`}>{n}</a></sup>;
      })}
    </>
  );
}

/* --------------------------------------------------------------- verify */

function Verify({ b, report, network, rpc, att, signer }: { b: Bundle; report: ReturnType<typeof verifyBundle>; network: string; rpc?: string; att?: TeeAttestation; signer: string }) {
  const [shown, setShown] = useState(-1);
  const [running, setRunning] = useState(false);
  const [chain, setChain] = useState<ChainCheck | "n/a" | "error">();
  const chainRpc = rpc ?? RPC[network];

  const run = async () => {
    setRunning(true);
    setShown(0);
    setChain(undefined);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (let i = 1; i <= report.checks.length; i++) {
      if (!reduce) await new Promise((res) => setTimeout(res, 160));
      setShown(i);
    }
    if (b.receiptAddress && chainRpc) {
      try { setChain(await checkOnchain(chainRpc, b)); } catch { setChain("error"); }
    } else setChain("n/a");
    setRunning(false);
  };

  // TEE checks: recompute the quote's hash and confirm its report_data commits to the key that signed this decision.
  const teeChecks: Check[] = useMemo(() => {
    if (!att) return [];
    try {
      const c = checkTeeAttestation(att, signer);
      return [
        { id: "tee-key", label: "Intel's TDX quote commits to the key that signed this decision", ok: c.bindsKey && c.quoteHashOk, detail: `quote ${att.quoteHash.slice(0, 16)}…` },
        { id: "tee-measure", label: "The quote records the measured app that ran", ok: c.measurementOk, detail: `RTMR3 ${att.measurement.slice(0, 16)}…` },
      ];
    } catch (e) {
      return [{ id: "tee-key", label: "Intel's TDX quote commits to the key that signed this decision", ok: false, detail: (e as Error).message }];
    }
  }, [att, signer]);
  const teeOk = teeChecks.every((c) => c.ok);
  const chainOk = chain === "n/a" || (typeof chain === "object" && chain.found && chain.ownerOk && chain.payloadHashOk && chain.rootOk && chain.statusOk);
  const done = !running && chain !== undefined;
  const chainChecks: Check[] = typeof chain === "object" ? [
    { id: "chain-found", label: "The receipt account exists and belongs to the program", ok: chain.found && chain.ownerOk, detail: b.receiptAddress ?? "" },
    { id: "chain-payload", label: "The payload hash stored on Solana matches", ok: chain.payloadHashOk, detail: chain.slot ? `slot ${chain.slot}` : "" },
    { id: "chain-root", label: "The evidence root stored on Solana matches", ok: chain.rootOk, detail: "" },
    { id: "chain-status", label: "The program's verdict matches this page", ok: chain.statusOk, detail: b.status },
    ...(att && chain.receipt ? [{ id: "chain-tee", label: "Solana recorded it as signed by an enclave-registered key", ok: chain.receipt.attestationMode === 1 || chain.receipt.attestationMode === 2, detail: `attestation mode ${chain.receipt.attestationMode}` }] : []),
  ] : chain === "error" ? [{ id: "chain", label: "Could not reach Solana to compare", ok: false, detail: "Try again in a moment" }] : [];

  return (
    <section className="verify" aria-labelledby="h-verify">
      <h3 id="h-verify">Check it yourself</h3>
      <p>
        Your browser recomputes every hash from the raw responses below, re-reads each figure from the response it came from, and re-checks that every number in the reasoning has a source{b.receiptAddress ? ". It then compares the result with what the program stored on Solana" : ""}.
        Nothing is sent anywhere.
      </p>
      <button className="button" onClick={run} disabled={running}>{running ? "Checking…" : shown >= 0 ? "Check again" : "Run the checks"}</button>
      {shown >= 0 && (
        <ul className="checks">
          {report.checks.slice(0, shown).map((c) => <CheckItem key={c.id} c={c} />)}
          {shown === report.checks.length && teeChecks.map((c) => <CheckItem key={c.id} c={c} />)}
          {chainChecks.map((c) => <CheckItem key={c.id} c={c} />)}
        </ul>
      )}
      {done && (
        <p className={`result ${report.ok && chainOk && teeOk ? "good" : "bad"}`} role="status">
          {resultText(report, chainOk && teeOk)}
        </p>
      )}
    </section>
  );
}

/** Integrity checks: if these pass, nothing published has been changed since the agent signed it. */
const INTEGRITY = new Set(["evidence-root", "rationale-hash", "facts"]);

function resultText(report: ReturnType<typeof verifyBundle>, chainOk: boolean) {
  if (report.ok && chainOk) return "All checks passed. This decision used only the data listed below, and the record hasn't been altered.";
  const failed = report.checks.filter((c) => !c.ok);
  const intact = chainOk && failed.every((c) => !INTEGRITY.has(c.id));
  if (!intact) return "Some checks failed. The record doesn't match the data published with it.";
  if (failed.every((c) => c.id === "grounding")) return "The record hasn't been altered, but the reasoning states a number without a source. That breaks the agent's own rule, so treat this reasoning with care.";
  return "The record hasn't been altered, but some checks on its contents failed. See the lines marked ✗.";
}

/** Plain-English wording for the verifier's checks; the technical detail stays on the line underneath. */
const PLAIN: Record<string, string> = {
  "evidence-root": "The raw responses below are exactly the ones the agent signed for",
  "rationale-hash": "The reasoning shown here is the reasoning the agent signed",
  facts: "Every figure was read from the response it says it came from",
  grounding: "Every number in the reasoning matches a sourced figure",
  proposal: "The model's first proposal was handled the way the rules say",
  action: "The signed order is the trade the reasoning describes",
  quote: "The price quote is the one Jupiter actually returned",
  "cg-expected": "The CoinGecko comparison was worked out from the cited price",
  deviation: "The gap between Jupiter and CoinGecko was worked out correctly",
  x402: "Every paid data request has its payment recorded",
};

function CheckItem({ c }: { c: Check }) {
  return (
    <li className={c.ok ? "ok" : "fail"}>
      <span className="mark" aria-hidden>{c.ok ? "✓" : "✗"}</span>
      <span>
        {PLAIN[c.id] ?? c.label}<span className="sr">{c.ok ? ", passed" : ", failed"}</span>
        {c.detail && <span className="detail">{c.detail}</span>}
      </span>
    </li>
  );
}

/* -------------------------------------------------------------- sources */

function Sources({ facts, notes, evidence, root }: { facts: Fact[]; notes: string[]; evidence: Evidence[]; root: string }) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const evById = new Map(evidence.map((e) => [e.id, e]));
  const others = facts.filter((f) => !notes.includes(f.id));
  return (
    <section className="sources" aria-labelledby="h-sources">
      <h3 id="h-sources">Sources</h3>
      <ol className="notes">
        {notes.map((id) => {
          const f = byId.get(id);
          if (!f) return <li key={id} id={`src-${id}`}>Unknown fact {id}</li>;
          const e = evById.get(f.evidenceId);
          return (
            <li key={id} id={`src-${id}`}>
              {f.label}: <strong title={String(f.raw)}>{rawShown(f.raw)}</strong>.{" "}
              <span className="muted">Read from <a href={`#ev-${f.evidenceId}`}>{e ? sourceName(e) : f.evidenceId}</a>, field <code>{f.pointer.replace(/^\/data\/attributes\//, "")}</code>.</span>
            </li>
          );
        })}
      </ol>

      {others.length > 0 && (
        <details className="more">
          <summary>Everything else the agent was shown ({others.length} figures)</summary>
          <table className="all-facts">
            <tbody>
              {others.map((f) => (
                <tr key={f.id} id={`src-${f.id}`}><td>{f.label}</td><td className="r">{String(f.raw)}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      <details className="more">
        <summary>The raw responses ({evidence.length})</summary>
        <p className="small muted">These are the exact bytes the agent received. Their hashes combine into the evidence root <code>{root.slice(0, 16)}…</code>, which the agent signed.</p>
        <ul className="raw">
          {evidence.map((e) => (
            <li key={e.id} id={`ev-${e.id}`}>
              <details>
                <summary>{sourceName(e)} <span className="muted">{pathOf(e.url)}</span></summary>
                <p className="small muted">Fetched {new Date(e.fetchedAt).toLocaleString()}, status {e.status}{e.mode === "x402" ? ", paid for with x402" : ""}. SHA-256 <code>{e.bodySha256.slice(0, 16)}…</code>
                  {e.payment?.txSignature && <> <a href={explorer("tx", e.payment.txSignature, "mainnet")} target="_blank" rel="noreferrer">Payment transaction</a></>}</p>
                <pre>{pretty(e.body)}</pre>
              </details>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

const sourceName = (e: Evidence) => (e.source === "jupiter" ? "Jupiter quote" : e.source === "geckoterminal" ? "GeckoTerminal (CoinGecko)" : "CoinGecko API");

/* ----------------------------------------------------------- how it works */

function HowItWorks() {
  return (
    <section id="how" className="how" aria-labelledby="h-how">
      <h2 id="h-how" className="section-title">How it works</h2>
      <ol>
        <li><strong>It buys its data and keeps the receipts.</strong> The agent pays the CoinGecko API per call in USDC over x402 and keeps every raw response it gets back.</li>
        <li><strong>It can only cite what it read.</strong> Claude sees a table of figures pulled from those responses and has to cite one for every number it writes. A number without a source turns the decision into a hold before it goes anywhere.</li>
        <li><strong>The owner's limits are enforced on Solana.</strong> The agent signs the decision and sends it to the vault program, which checks it against the owner's limits and records the outcome either way.</li>
        <li><strong>Anyone can check the record.</strong> The responses, figures and reasoning are published, so this page, or anyone else, can recompute the hashes the program stored.</li>
      </ol>
    </section>
  );
}

/* --------------------------------------------------------------- helpers */

function decimalsOf(facts: Fact[], sym: string) {
  const f = facts.find((x) => x.key.toUpperCase() === `${String(sym).toUpperCase()}.DECIMALS`);
  return typeof f?.value === "number" ? f.value : 6;
}

function fmt(v: bigint | string | number, decimals: number) {
  const n = Number(v) / 10 ** decimals;
  return n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 6 : 2 });
}

function usd(n: number, compact = false) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", notation: compact ? "compact" : "standard", maximumFractionDigits: compact ? 1 : 2 });
}

const pathOf = (u: string) => { try { return new URL(u).pathname.replace(/^\/api\/v[23]/, ""); } catch { return u; } };
const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2).slice(0, 20000); } catch { return s.slice(0, 20000); } };

/** Raw values as recorded, but a 90-digit decimal string is shortened for reading; the exact value stays in the tooltip. */
function rawShown(raw: unknown) {
  const s = String(raw);
  if (!/^-?\d+\.\d{9,}$/.test(s)) return s;
  const [i, d] = s.split(".");
  return `${i}.${d.slice(0, 8)}…`;
}
