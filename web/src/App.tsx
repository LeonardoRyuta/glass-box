import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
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
} from "@glass-box/shared";
import { apiSource, checkOnchain, explorer, fetchVault, RPC, short, staticSource, type Bundle, type ChainCheck, type Source } from "./data";

/**
 * Glass Box is a flight recorder you can see into. The page borrows the
 * vernacular of a recorder readout: an orange casing, a trace display of every
 * decision against the owner's limits, a parameter-by-parameter readout, and a
 * challenge/response checklist that re-verifies the recording in the browser.
 */

const SYMBOLS: Record<string, string> = { [MINTS.USDC]: "USDC", [MINTS.JUP]: "JUP", [MINTS.SOL]: "SOL" };
type Status = Bundle["status"];
const VERDICT: Record<Status, string> = { Executed: "Filled", Blocked: "Blocked", Hold: "Held" };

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
  const [dropped, setDropped] = useState<Row>();
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const api = new URLSearchParams(location.search).get("api");
    (api ? apiSource(api) : staticSource())
      .then(async (s) => {
        if (!s) return;
        setSource(s);
        const list = await s.list();
        setNonces(list);
        const fromHash = location.hash.replace(/^#/, "");
        setSelected(list.includes(fromHash) ? fromHash : list[0]);
        const got = await Promise.all(list.slice(0, 40).map(async (n) => [n, toRow(n, await s.bundle(n))] as const));
        setRows(Object.fromEntries(got));
      })
      .catch((e) => setError(`Could not load the recording: ${e.message}`))
      .finally(() => setLoaded(true));
  }, []);

  const ordered = useMemo(() => [...nonces].reverse().map((n) => rows[n]).filter(Boolean), [nonces, rows]);
  const current = dropped ?? (selected ? rows[selected] : undefined);
  const policy = current?.b.policy ?? ordered[ordered.length - 1]?.b.policy;

  return (
    <div className="page">
      <header className="casing">
        <div className="casing-inner">
          <div className="ident">
            <a className="wordmark" href="./">Glass Box</a>
            <p className="plate" aria-hidden>DECISION RECORDER<br />PLEASE OPEN</p>
          </div>
          <p className="lede">The flight recorder for an AI trading agent. Every decision is recorded with the market data behind it and the limits it was held to. Pick one and check it yourself.</p>
          <div className="casing-meta">
            {source && <VaultMeta source={source} rows={ordered} />}
            <OpenFile onRow={(row) => setDropped(row)} />
          </div>
        </div>

        <div className="window">
          {ordered.length > 0 ? (
            <Trace rows={ordered} policy={policy} selected={dropped ? undefined : selected} onSelect={(n) => { setDropped(undefined); setSelected(n); history.replaceState(null, "", `#${n}`); }} />
          ) : (
            <p className="window-empty">{error ?? (loaded ? "No recording is published here yet. Run the agent with --serve and open this page with ?api=http://localhost:8787/api, or open a bundle file." : "Reading the recording…")}</p>
          )}
        </div>
        <div className="tape" aria-hidden />
      </header>

      <main className="report">
        {current ? <Readout key={`${current.b.vault}-${current.n}-${dropped ? "file" : ""}`} row={current} network={source?.network ?? current.b.network} rpc={source?.rpc} /> : loaded && <Explainer />}
      </main>

      <footer className="colophon">
        <p>Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>, including GeckoTerminal onchain data. Quotes by Jupiter. Limits enforced by the glass_box program on Solana.</p>
        <p>Set in B612, the typeface Airbus commissioned for cockpit displays. <a href="https://github.com/LeonardoRyuta/glass-box" target="_blank" rel="noreferrer">Source code</a></p>
      </footer>
    </div>
  );
}

/* ----------------------------------------------------------------------------
 * Casing
 * ------------------------------------------------------------------------- */

function VaultMeta({ source, rows }: { source: Source; rows: Row[] }) {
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
    <dl className="meta">
      <div><dt>Vault</dt><dd title={source.vault}>{short(source.vault, 5)}</dd></div>
      <div><dt>Recorded on</dt><dd>{source.network === "local" ? "Offline vault simulator" : `Solana ${source.network}`}</dd></div>
      <div><dt>Decisions</dt><dd><span className="c-filled">{filled} filled</span>, <span className="c-blocked">{blocked} blocked</span>, <span className="c-held">{held} held</span></dd></div>
      {v?.paused && <div><dt>State</dt><dd>Paused by owner</dd></div>}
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
      setMsg(`Showing ${file.name}`);
    } catch (e) {
      setMsg(`Could not open that file: ${(e as Error).message}`);
    }
  };
  return (
    <label className="open-file" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); read(e.dataTransfer.files[0]); }}>
      <input type="file" accept="application/json,.json" onChange={(e) => read(e.target.files?.[0])} />
      <span>Open a bundle file</span>
      {msg && <span className="open-msg" role="status">{msg}</span>}
    </label>
  );
}

/* ----------------------------------------------------------------------------
 * Trace display: one column per decision, one lane per recorded parameter,
 * each drawn against the owner's limit (the cyan line), like an FDR plot.
 * ------------------------------------------------------------------------- */

const num = (x: unknown) => Number(x ?? 0);

function Trace({ rows, policy, selected, onSelect }: { rows: Row[]; policy?: Record<string, any>; selected?: string; onSelect: (n: string) => void }) {
  const maxTrade = num(policy?.maxTradeUsdMicros) / 1e6 || 50;
  const maxDev = num(policy?.maxDeviationBps) || 150;
  const minGt = num(policy?.minGtScoreX100) / 100 || 60;
  const maxTop10 = num(policy?.maxTop10Bps) / 100 || 60;
  const SCALE = 1.6; // limit line sits at 1/1.6 of the lane height

  const lanes: { key: string; label: string; unit: string; limit: string; value: (r: Row) => number | undefined; limitAt: number }[] = [
    { key: "size", label: "Trade size", unit: "USD", limit: `max $${maxTrade}`, limitAt: 1 / SCALE, value: (r) => (r.p.action === Action.Trade ? num(r.p.notionalUsdMicros) / 1e6 / maxTrade / SCALE : undefined) },
    { key: "gap", label: "Gap to CoinGecko", unit: "bps", limit: `max ${maxDev}`, limitAt: 1 / SCALE, value: (r) => (r.p.action === Action.Trade ? deviationBps(r.p.quoteOut, r.p.cgExpectedOut) / maxDev / SCALE : undefined) },
    { key: "gt", label: "GT Score", unit: "0–100", limit: `min ${minGt}`, limitAt: minGt / 100, value: (r) => (isBuy(r, policy) ? r.p.outGtScoreX100 / 10000 : undefined) },
    { key: "top10", label: "Top-10 holders", unit: "%", limit: `max ${maxTop10}%`, limitAt: maxTop10 / 100, value: (r) => (isBuy(r, policy) ? r.p.outTop10Bps / 10000 : undefined) },
  ];

  const selRow = rows.find((r) => r.n === selected);

  return (
    <div className="trace" style={{ "--cols": rows.length } as CSSProperties}>
      <div className="trace-head">
        <p className="trace-title">Recording, oldest to newest</p>
        <p className="trace-cursor" aria-live="polite">{selRow ? `Cursor at #${selRow.n} · ${clock(selRow.b.createdAt)}` : "Showing an opened file"}</p>
      </div>
      <div className="trace-grid">
        <div className="lane-labels" aria-hidden>
          <span className="lane-label lane-verdict">Verdict</span>
          {lanes.map((l) => (
            <span key={l.key} className="lane-label">
              {l.label}
              <small>{l.limit}</small>
            </span>
          ))}
          <span className="lane-label lane-axis" />
        </div>
        {rows.map((r) => {
          const active = r.n === selected;
          return (
            <button
              key={r.n}
              className={`col s-${r.b.status.toLowerCase()} ${active ? "is-active" : ""}`}
              onClick={() => onSelect(r.n)}
              aria-pressed={active}
              aria-label={`Decision ${r.n}: ${describe(r)}, ${VERDICT[r.b.status].toLowerCase()}`}
            >
              <span className="cell cell-verdict"><span className="pip">{VERDICT[r.b.status][0]}</span></span>
              {lanes.map((l) => {
                const v = l.value(r);
                return (
                  <span key={l.key} className="cell" style={{ "--limit": l.limitAt } as CSSProperties}>
                    {v === undefined ? <span className="nodata" /> : <span className={`bar ${over(l.key, v, l.limitAt) ? "is-over" : ""}`} style={{ "--v": Math.min(Math.max(v, 0.02), 1) } as CSSProperties} />}
                  </span>
                );
              })}
              <span className="cell cell-axis">
                <span className="axis-no">#{r.n}</span>
                <span className="axis-what">{describe(r, true)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const over = (lane: string, v: number, limit: number) => (lane === "gt" ? v < limit : v > limit);
const isBuy = (r: Row, policy?: Record<string, any>) => r.p.action === Action.Trade && r.p.inputMint === (policy?.baseMint ?? MINTS.USDC);
const clock = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function describe(row: Row, compact = false) {
  const d = row.r.final;
  if (d.action === "hold") return "Hold";
  const size = row.r.trade ? Math.round(row.r.trade.size_usd * 100) / 100 : d.size_usd;
  return compact ? `${d.action === "buy" ? "Buy" : "Sell"} ${d.token_symbol}` : `${d.action === "buy" ? "Buy" : "Sell"} ${d.token_symbol} for $${size}`;
}

/* ----------------------------------------------------------------------------
 * Readout of one decision
 * ------------------------------------------------------------------------- */

interface Gauge {
  id: string;
  label: string;
  shown: string;
  limit: string;
  kind: "max" | "min" | "flag";
  value: number;
  bound: number;
  ok: boolean;
  blocking: boolean;
}

const REASON_GAUGE: Partial<Record<BlockReason, string>> = {
  [BlockReason.TradeTooLarge]: "size",
  [BlockReason.PriceDeviation]: "gap",
  [BlockReason.SlippageTooWide]: "slip",
  [BlockReason.LowGtScore]: "gt",
  [BlockReason.HolderConcentration]: "top10",
  [BlockReason.LowLiquidity]: "liq",
  [BlockReason.AuthorityNotRenounced]: "auth",
};

function gauges(row: Row): Gauge[] {
  const { p, b } = row;
  const pol = b.policy;
  if (!pol || p.action !== Action.Trade) return [];
  const reason = b.status === "Blocked" ? (b.blockReason as BlockReason) : BlockReason.None;
  const g: Gauge[] = [];
  const add = (x: Omit<Gauge, "blocking">) => g.push({ ...x, blocking: REASON_GAUGE[reason] === x.id });

  const size = num(p.notionalUsdMicros) / 1e6;
  const maxTrade = num(pol.maxTradeUsdMicros) / 1e6;
  add({ id: "size", label: "Trade size", shown: usd(size), limit: `max ${usd(maxTrade)}`, kind: "max", value: size, bound: maxTrade, ok: size <= maxTrade });

  const dev = deviationBps(p.quoteOut, p.cgExpectedOut);
  add({ id: "gap", label: "Gap between Jupiter quote and CoinGecko price", shown: `${(dev / 100).toFixed(2)}%`, limit: `max ${num(pol.maxDeviationBps) / 100}%`, kind: "max", value: dev, bound: num(pol.maxDeviationBps), ok: dev <= num(pol.maxDeviationBps) });

  const slip = p.quoteOut > 0n ? Number(((p.quoteOut - p.minOut) * 10_000n) / p.quoteOut) : 0;
  add({ id: "slip", label: "Slippage tolerance", shown: `${(slip / 100).toFixed(2)}%`, limit: `max ${num(pol.maxSlippageBps) / 100}%`, kind: "max", value: slip, bound: num(pol.maxSlippageBps), ok: slip <= num(pol.maxSlippageBps) });

  if (isBuy(row, pol)) {
    const gt = p.outGtScoreX100 / 100;
    add({ id: "gt", label: "GT Score of the token", shown: gt.toFixed(1), limit: `min ${num(pol.minGtScoreX100) / 100}`, kind: "min", value: gt, bound: num(pol.minGtScoreX100) / 100, ok: gt >= num(pol.minGtScoreX100) / 100 });
    const top = p.outTop10Bps / 100;
    add({ id: "top10", label: "Supply held by the top 10 wallets", shown: `${top.toFixed(1)}%`, limit: `max ${num(pol.maxTop10Bps) / 100}%`, kind: "max", value: top, bound: num(pol.maxTop10Bps) / 100, ok: top <= num(pol.maxTop10Bps) / 100 });
    const liq = num(p.outLiquidityUsd);
    add({ id: "liq", label: "Liquidity across pools", shown: usd(liq, true), limit: `min ${usd(num(pol.minLiquidityUsd), true)}`, kind: "min", value: liq, bound: num(pol.minLiquidityUsd), ok: liq >= num(pol.minLiquidityUsd) });
    if (pol.requireRenounced) {
      const renounced = (p.outFlags & FLAG_MINT_RENOUNCED) !== 0 && (p.outFlags & FLAG_FREEZE_RENOUNCED) !== 0;
      add({ id: "auth", label: "Mint and freeze authority", shown: renounced ? "Renounced" : "Still active", limit: "must be renounced", kind: "flag", value: renounced ? 1 : 0, bound: 1, ok: renounced });
    }
  }
  if (reason !== BlockReason.None && !REASON_GAUGE[reason]) {
    g.push({ id: "other", label: BLOCK_REASON_TEXT[reason], shown: "", limit: "", kind: "flag", value: 0, bound: 1, ok: false, blocking: true });
  }
  return g;
}

function Readout({ row, network, rpc }: { row: Row; network: string; rpc?: string }) {
  const { b, p, r } = row;
  const report = useMemo(() => verifyBundle(b), [b]);
  const facts: Fact[] = r.facts ?? [];
  const [focus, setFocus] = useState<string>();
  const trade = r.trade;
  const sym = (m: string) => SYMBOLS[m] ?? (r.final.token_symbol || short(m));
  const dec = (m: string) => (m === MINTS.USDC ? 6 : decimalsOf(facts, r.final.token_symbol));
  const paid = b.evidence.filter((e) => e.mode === "x402");
  const gs = gauges(row);
  const reason = b.status === "Blocked" ? BLOCK_REASON_TEXT[b.blockReason as BlockReason] : b.status === "Executed" ? "Passed every limit and was filled at the quoted price." : (r.note ?? "No trade was proposed.");

  return (
    <article className={`readout s-${b.status.toLowerCase()}`}>
      <header className="readout-head">
        <p className="readout-no"><span>Readout</span> {String(b.nonce).padStart(2, "0")}</p>
        <div className="verdict-block">
          <p className="verdict-word">{VERDICT[b.status]}</p>
          <p className="verdict-why">{reason}</p>
        </div>
        <dl className="readout-meta">
          <div><dt>Recorded</dt><dd>{new Date(b.createdAt).toLocaleString()}</dd></div>
          <div><dt>Decided by</dt><dd>{r.model === "scenario" ? "Scripted scenario" : r.model}, prompt {r.promptVersion}</dd></div>
          <div><dt>Signed by agent</dt><dd title={p.agent}>{short(p.agent, 6)}</dd></div>
          <div><dt>Written to</dt><dd>{b.ref.startsWith("local:") ? "Offline vault simulator" : <a href={explorer("tx", b.ref, network)} target="_blank" rel="noreferrer">Solana transaction</a>}</dd></div>
        </dl>
      </header>

      <div className="readout-body">
        <section className="decision" aria-labelledby="h-decision">
          <h2 id="h-decision">What the agent decided</h2>
          <p className="decision-line">{describe(row)}</p>
          {trade && (
            <dl className="params">
              <Param k="Pays">{fmt(trade.amountIn, dec(trade.inputMint))} {sym(trade.inputMint)}</Param>
              <Param k="Jupiter quoted">{fmt(p.quoteOut, dec(trade.outputMint))} {sym(trade.outputMint)}</Param>
              <Param k="CoinGecko price implies">{fmt(p.cgExpectedOut, dec(trade.outputMint))} {sym(trade.outputMint)}</Param>
              <Param k="Route">{trade.route}</Param>
            </dl>
          )}
          <h3>Reasoning</h3>
          <p className="thesis"><Cited text={r.final.thesis} facts={facts} onCite={setFocus} /></p>
          {r.proposed && JSON.stringify(r.proposed) !== JSON.stringify(r.final) && (
            <details className="proposed">
              <summary>The model first proposed something else</summary>
              <p>{r.proposed.action === "hold" ? "Hold" : `${r.proposed.action} ${r.proposed.token_symbol} for $${r.proposed.size_usd}`}: <Cited text={r.proposed.thesis} facts={facts} onCite={setFocus} /></p>
              {r.note && <p>{r.note}</p>}
            </details>
          )}
          {r.final.risks?.length > 0 && (
            <>
              <h3>Risks it named</h3>
              <ul className="risks">{r.final.risks.map((x: string) => <li key={x}>{x}</li>)}</ul>
            </>
          )}
        </section>

        <section className="limits" aria-labelledby="h-limits">
          <h2 id="h-limits">Held against the owner's limits</h2>
          {gs.length === 0 ? (
            <p className="quiet">Nothing to check: the agent did not propose a trade. A hold is still recorded so gaps in the log are visible.</p>
          ) : (
            <ul className="gauges">{gs.map((g) => <GaugeRow key={g.id} g={g} />)}</ul>
          )}
          <p className="quiet small">The vault program checks these onchain and records a refusal instead of failing, so blocked decisions stay in the log.</p>
        </section>
      </div>

      <Checklist b={b} report={report} network={network} rpc={rpc} />
      <Recorded facts={facts} evidence={b.evidence} cited={new Set(r.citedFacts)} focus={focus} root={b.evidenceRoot} paid={paid.length} />
    </article>
  );
}

function Param({ k, children }: { k: string; children: ReactNode }) {
  return <div><dt>{k}</dt><dd>{children}</dd></div>;
}

function GaugeRow({ g }: { g: Gauge }) {
  if (g.kind === "flag") {
    return (
      <li className={`gauge flag ${g.ok ? "ok" : "fail"} ${g.blocking ? "is-blocking" : ""}`}>
        <span className="g-label">{g.label}</span>
        <span className="g-value">{g.shown || "Failed"}</span>
        {g.limit && <span className="g-limit">{g.limit}</span>}
      </li>
    );
  }
  const top = Math.max(g.value, g.bound) * 1.35 || 1;
  return (
    <li className={`gauge ${g.ok ? "ok" : "fail"} ${g.blocking ? "is-blocking" : ""}`}>
      <span className="g-label">{g.label}</span>
      <span className="g-value">{g.shown}</span>
      <span className="g-track" style={{ "--v": g.value / top, "--b": g.bound / top } as CSSProperties} aria-hidden>
        <span className="g-fill" />
        <span className="g-bound" />
      </span>
      <span className="g-limit">{g.limit}{g.blocking ? ", the limit that stopped it" : ""}</span>
    </li>
  );
}

/* ----------------------------------------------------------------------------
 * Checklist: challenge on the left, response on the right
 * ------------------------------------------------------------------------- */

function Checklist({ b, report, network, rpc }: { b: Bundle; report: ReturnType<typeof verifyBundle>; network: string; rpc?: string }) {
  const [shown, setShown] = useState(0);
  const [running, setRunning] = useState(false);
  const [chain, setChain] = useState<ChainCheck | "n/a" | "error">();
  const chainRpc = rpc ?? RPC[network];

  const run = async () => {
    setRunning(true);
    setShown(0);
    setChain(undefined);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (let i = 1; i <= report.checks.length; i++) {
      if (!reduce) await new Promise((res) => setTimeout(res, 220));
      setShown(i);
    }
    if (b.receiptAddress && chainRpc) {
      try { setChain(await checkOnchain(chainRpc, b)); } catch { setChain("error"); }
    } else setChain("n/a");
    setRunning(false);
  };

  const chainOk = chain === "n/a" || (typeof chain === "object" && chain.found && chain.ownerOk && chain.payloadHashOk && chain.rootOk && chain.statusOk);
  const done = shown === report.checks.length && !running && chain !== undefined;

  return (
    <section className="checklist" aria-labelledby="h-check">
      <div className="section-head">
        <h2 id="h-check">Checklist</h2>
        <button className="run" onClick={run} disabled={running}>{running ? "Running…" : shown ? "Run it again" : "Run the checklist"}</button>
      </div>
      <p className="quiet">Runs in this tab. It recomputes every hash from the raw responses, re-reads every fact from the JSON it came from and re-applies the grounding rules{b.receiptAddress ? ", then compares the result with the account the program wrote on Solana" : ""}.</p>
      {shown === 0 && !running ? (
        <ol className="items is-idle">
          {report.checks.map((c) => <li key={c.id} className="item"><span className="challenge">{c.label}</span><span className="leader" /><span className="response">—</span></li>)}
        </ol>
      ) : (
        <ol className="items">
          {report.checks.map((c, i) => <Item key={c.id} c={c} pending={i >= shown} />)}
          {typeof chain === "object" && <>
            <Item c={{ id: "chain-found", label: "Receipt account exists and belongs to the program", ok: chain.found && chain.ownerOk, detail: b.receiptAddress ?? "" }} />
            <Item c={{ id: "chain-payload", label: "Onchain payload hash matches", ok: chain.payloadHashOk, detail: chain.slot ? `slot ${chain.slot}` : "" }} />
            <Item c={{ id: "chain-root", label: "Onchain evidence root matches", ok: chain.rootOk, detail: "" }} />
            <Item c={{ id: "chain-status", label: "Program's verdict matches", ok: chain.statusOk, detail: b.status }} />
          </>}
          {chain === "error" && <Item c={{ id: "chain", label: "Solana RPC reachable", ok: false, detail: "Try again in a moment" }} />}
        </ol>
      )}
      {done && (
        <p className={`outcome ${report.ok && chainOk ? "good" : "bad"}`} role="status">
          {report.ok && chainOk ? "Recording intact. This decision used only the data shown below." : "Something does not add up. Look at the failed lines above."}
        </p>
      )}
    </section>
  );
}

function Item({ c, pending }: { c: Check; pending?: boolean }) {
  return (
    <li className={`item ${pending ? "is-pending" : c.ok ? "ok" : "fail"}`}>
      <span className="challenge">{c.label}</span>
      <span className="leader" />
      <span className="response">{pending ? "…" : c.ok ? "CHECKED" : "FAILED"}</span>
      {!pending && c.detail && <span className="detail">{c.detail}</span>}
    </li>
  );
}

/* ----------------------------------------------------------------------------
 * Recorded data
 * ------------------------------------------------------------------------- */

function Recorded({ facts, evidence, cited, focus, root, paid }: { facts: Fact[]; evidence: Evidence[]; cited: Set<string>; focus?: string; root: string; paid: number }) {
  const [onlyCited, setOnlyCited] = useState(true);
  const rows = onlyCited && cited.size ? facts.filter((f) => cited.has(f.id)) : facts;
  return (
    <section className="recorded" aria-labelledby="h-data">
      <div className="section-head">
        <h2 id="h-data">Recorded data</h2>
        {cited.size > 0 && (
          <label className="toggle"><input type="checkbox" checked={onlyCited} onChange={(e) => setOnlyCited(e.target.checked)} /> Only what the reasoning cites</label>
        )}
      </div>
      <p className="quiet">{evidence.length} raw responses{paid ? `, ${paid} paid for with x402` : ""}, sealed under evidence root <code className="hash">{root.slice(0, 16)}…</code>. Each fact points into the response it was read from.</p>
      <div className="table-wrap">
        <table className="facts">
          <thead><tr><th scope="col">Fact</th><th scope="col">Parameter</th><th scope="col" className="num">Recorded value</th><th scope="col">Read from</th></tr></thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id} id={`fact-${f.id}`} className={focus === f.id ? "is-focus" : ""}>
                <td className="mono">{f.id}</td>
                <td>{f.label}</td>
                <td className="num mono">{String(f.raw)}</td>
                <td className="mono"><a href={`#ev-${f.evidenceId}`}>{f.evidenceId}</a> <span className="ptr">{f.pointer}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Raw responses</h3>
      <ul className="raw">
        {evidence.map((e) => (
          <li key={e.id} id={`ev-${e.id}`}>
            <details>
              <summary>
                <span className="ev-id">{e.id}</span>
                <span className="ev-src">{e.source === "jupiter" ? "Jupiter" : e.source === "geckoterminal" ? "GeckoTerminal" : "CoinGecko API"}{e.mode === "x402" ? ", paid via x402" : e.mode === "pro" ? ", Pro" : ""}</span>
                <span className="ev-url">{pathOf(e.url)}</span>
              </summary>
              <p className="ev-meta">Fetched {new Date(e.fetchedAt).toLocaleString()}, HTTP {e.status}, sha256 <code className="hash">{e.bodySha256.slice(0, 16)}…</code>
                {e.payment?.txSignature && <>, <a href={explorer("tx", e.payment.txSignature, "mainnet")} target="_blank" rel="noreferrer">x402 payment</a></>}</p>
              <pre>{pretty(e.body)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Cited({ text, facts, onCite }: { text: string; facts: Fact[]; onCite: (id: string) => void }) {
  return <>{text.split(/(\[f\d+\])/g).map((s, i) => {
    const m = s.match(/^\[(f\d+)\]$/);
    if (!m) return <span key={i}>{s}</span>;
    const f = facts.find((x) => x.id === m[1]);
    return (
      <a key={i} className="cite" href={`#fact-${m[1]}`} onClick={() => onCite(m[1])} title={f ? `${f.label}: ${JSON.stringify(f.raw)}` : "unknown fact"}>
        {m[1]}
      </a>
    );
  })}</>;
}

function Explainer() {
  return (
    <section className="explainer">
      <h2>How a decision gets recorded</h2>
      <ol>
        <li>The agent buys the market data it needs from the CoinGecko API, paying per call with USDC over x402, and keeps every raw response.</li>
        <li>Claude reads only a table of facts pulled from those responses and has to cite a fact for every number it writes. Anything uncited turns the decision into a hold.</li>
        <li>The agent signs the decision with its own key, generated inside an Intel TDX enclave when deployed to Phala, and submits it to the vault program, which enforces the owner's limits onchain.</li>
        <li>The raw responses, facts and reasoning are published so anyone can recompute the hashes the program stored.</li>
      </ol>
    </section>
  );
}

function decimalsOf(facts: Fact[], sym: string) {
  const f = facts.find((x) => x.key.toUpperCase() === `${String(sym).toUpperCase()}.DECIMALS`);
  return typeof f?.value === "number" ? f.value : 6;
}

function fmt(v: bigint | string | number, decimals: number) {
  const n = Number(v) / 10 ** decimals;
  return n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 6 : 2 });
}

function usd(n: number, compact = false) {
  return n.toLocaleString(undefined, { style: "currency", currency: "USD", notation: compact ? "compact" : "standard", maximumFractionDigits: compact ? 1 : 2 });
}

const pathOf = (u: string) => { try { return new URL(u).pathname.replace(/^\/api\/v[23]/, ""); } catch { return u; } };
const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2).slice(0, 20000); } catch { return s.slice(0, 20000); } };
