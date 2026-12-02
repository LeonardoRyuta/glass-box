import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BLOCK_REASON_TEXT, MINTS, verifyBundle, type Check, type Fact, type Evidence } from "@glass-box/shared";
import { apiSource, checkOnchain, explorer, fetchVault, RPC, short, staticSource, type Bundle, type ChainCheck, type Source } from "./data";

const SYMBOLS: Record<string, string> = { [MINTS.USDC]: "USDC", [MINTS.JUP]: "JUP", [MINTS.SOL]: "SOL" };

export default function App() {
  const [source, setSource] = useState<Source>();
  const [nonces, setNonces] = useState<string[]>([]);
  const [summaries, setSummaries] = useState<Record<string, Bundle>>({});
  const [selected, setSelected] = useState<string>();
  const [dropped, setDropped] = useState<Bundle>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const api = new URLSearchParams(location.search).get("api");
    (api ? apiSource(api) : staticSource())
      .then(async (s) => {
        if (!s) return;
        setSource(s);
        const list = await s.list();
        setNonces(list);
        setSelected(list[0]);
        const loaded = await Promise.all(list.slice(0, 40).map(async (n) => [n, await s.bundle(n)] as const));
        setSummaries(Object.fromEntries(loaded));
      })
      .catch((e) => setError(`Could not load receipts: ${e.message}`));
  }, []);

  const current = dropped ?? (selected ? summaries[selected] : undefined);

  return (
    <div className="page">
      <header className="masthead">
        <a className="wordmark" href="./" aria-label="Glass Box home">Glass Box</a>
        <p className="tagline">An AI trading agent that prints a receipt for every decision, with the raw data behind it. Pick one and check it yourself.</p>
        <DropZone onBundle={(b) => setDropped(b)} />
      </header>

      <main className="desk">
        <aside className="roll" aria-label="Receipts">
          {source && <VaultHeader source={source} fallback={summaries[nonces[0]]?.policy} counts={Object.values(summaries)} />}
          {error && <p className="notice">{error}</p>}
          {!source && !error && <p className="notice">No receipts published here yet. Run the agent with <code>--serve</code> and open this page with <code>?api=http://localhost:8787/api</code>, or drop a bundle file above.</p>}
          <ol className="stubs">
            {nonces.map((n) => {
              const b = summaries[n];
              const r = b && JSON.parse(b.rationaleJson);
              return (
                <li key={n}>
                  <button className={`stub ${!dropped && selected === n ? "is-active" : ""}`} onClick={() => { setDropped(undefined); setSelected(n); }} aria-current={!dropped && selected === n}>
                    <span className="stub-no">#{n}</span>
                    <span className="stub-what">{r ? describe(r.final, r.trade) : "loading"}</span>
                    {b && <span className={`stub-status s-${b.status.toLowerCase()}`}>{b.status}</span>}
                    {b && <time className="stub-time">{new Date(b.createdAt).toLocaleString()}</time>}
                  </button>
                </li>
              );
            })}
          </ol>
        </aside>

        <section className="bench" aria-live="polite">
          {current ? <ReceiptView key={`${current.vault}-${current.nonce}-${dropped ? "d" : ""}`} b={current} network={source?.network ?? current.network} rpc={source?.rpc} /> : <Explainer />}
        </section>
      </main>

      <footer className="colophon">
        <p>Market data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> (including GeckoTerminal onchain data). Quotes by Jupiter. Receipts enforced by the glass_box program on Solana.</p>
        <p><a href="https://github.com/LeonardoRyuta/glass-box" target="_blank" rel="noreferrer">Source code</a></p>
      </footer>
    </div>
  );
}

function describe(d: { action: string; token_symbol: string; size_usd: number }, traded?: { size_usd: number } | null) {
  const size = traded ? Math.round(traded.size_usd * 100) / 100 : d.size_usd;
  return d.action === "hold" ? "Hold" : `${d.action === "buy" ? "Buy" : "Sell"} ${d.token_symbol} · $${size}`;
}

function VaultHeader({ source, fallback, counts }: { source: Source; fallback?: Record<string, any>; counts: Bundle[] }) {
  const [v, setV] = useState<Awaited<ReturnType<typeof fetchVault>>>();
  const rpc = source.rpc ?? RPC[source.network];
  useEffect(() => {
    if (rpc) fetchVault(rpc, source.vault).then(setV).catch(() => {});
  }, [rpc, source.vault]);
  return (
    <div className="vault">
      <h2>Vault {short(source.vault)}</h2>
      <p className="vault-net">{source.network === "local" ? "Offline simulation of the vault program" : `Solana ${source.network}`} · {source.label}</p>
      {(v || fallback) && (() => {
        const p: any = v?.policy ?? fallback;
        const n = (k: string) => counts.filter((b) => b.status === k).length;
        return (
          <dl className="limits">
            <div><dt>Per trade</dt><dd>${(Number(p.maxTradeUsdMicros) / 1e6).toFixed(0)}</dd></div>
            <div><dt>Per day</dt><dd>${(Number(p.dailyLimitUsdMicros) / 1e6).toFixed(0)}</dd></div>
            <div><dt>Max gap to CoinGecko price</dt><dd>{p.maxDeviationBps / 100}%</dd></div>
            <div><dt>Min GT Score</dt><dd>{p.minGtScoreX100 / 100}</dd></div>
            <div><dt>Max top-10 holder share</dt><dd>{p.maxTop10Bps / 100}%</dd></div>
            <div><dt>Min liquidity</dt><dd>${Number(p.minLiquidityUsd).toLocaleString()}</dd></div>
            <div><dt>Decisions</dt><dd>{v ? `${v.executed} filled, ${v.blocked} blocked, ${v.holds} held` : `${n("Executed")} filled, ${n("Blocked")} blocked, ${n("Hold")} held`}</dd></div>
            {v?.paused && <div><dt>State</dt><dd>Paused by owner</dd></div>}
          </dl>
        );
      })()}
    </div>
  );
}

function ReceiptView({ b, network, rpc }: { b: Bundle; network: string; rpc?: string }) {
  const report = useMemo(() => verifyBundle(b), [b]);
  const r = report.rationale;
  const p = report.payload;
  const facts: Fact[] = r.facts ?? [];
  const [focus, setFocus] = useState<string>();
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
      if (!reduce) await new Promise((res) => setTimeout(res, 280));
      setShown(i);
    }
    if (b.receiptAddress && chainRpc) {
      try { setChain(await checkOnchain(chainRpc, b)); } catch { setChain("error"); }
    } else setChain("n/a");
    setRunning(false);
  };

  const sym = (m: string) => SYMBOLS[m] ?? (r.final.token_symbol || short(m));
  const trade = r.trade;
  const paid = b.evidence.filter((e) => e.mode === "x402");

  return (
    <article className="receipt-wrap">
      <div className="paper-holder">
      <Stamp status={b.status} reason={b.status === "Blocked" ? BLOCK_REASON_TEXT[b.blockReason as keyof typeof BLOCK_REASON_TEXT] : undefined} />
      <div className="paper">
        <header className="paper-head">
          <h1>Decision #{b.nonce}</h1>
          <p>{new Date(b.createdAt).toLocaleString()}</p>
          <p>Model {r.model} · prompt {r.promptVersion}</p>
        </header>
        <table className="lines">
          <tbody>
            <Line k="Action">{describe(r.final, trade)}</Line>
            {trade && <>
              <Line k="Pay">{fmt(trade.amountIn, trade.inputMint === MINTS.USDC ? 6 : decimalsOf(facts, r.final.token_symbol))} {sym(trade.inputMint)}</Line>
              <Line k="Quoted (Jupiter)">{fmt(p.quoteOut, trade.outputMint === MINTS.USDC ? 6 : decimalsOf(facts, r.final.token_symbol))} {sym(trade.outputMint)}</Line>
              <Line k="CoinGecko says">{fmt(p.cgExpectedOut, trade.outputMint === MINTS.USDC ? 6 : decimalsOf(facts, r.final.token_symbol))} {sym(trade.outputMint)}</Line>
              <Line k="Route">{trade.route}</Line>
            </>}
            <Line k="Evidence">{b.evidence.length} responses{paid.length ? `, ${paid.length} paid via x402` : ""}</Line>
            <Line k="Evidence root">{b.evidenceRoot.slice(0, 20)}…</Line>
          </tbody>
        </table>
        <div className="thesis">
          <h2>Why</h2>
          <p><Cited text={r.final.thesis} facts={facts} onCite={setFocus} /></p>
          {r.note && <p className="note">{r.note}</p>}
          {r.proposed && JSON.stringify(r.proposed) !== JSON.stringify(r.final) && (
            <details className="proposed">
              <summary>What the model first proposed</summary>
              <p>{describe(r.proposed)}: <Cited text={r.proposed.thesis} facts={facts} onCite={setFocus} /></p>
            </details>
          )}
          {r.final.risks?.length > 0 && <ul className="risks">{r.final.risks.map((x: string) => <li key={x}>{x}</li>)}</ul>}
        </div>
        <footer className="paper-foot">
          <p>Vault {short(b.vault, 6)} · signed by agent {short(p.agent, 6)}</p>
          {b.ref.startsWith("local:") ? <p>Recorded by the offline vault simulator</p> : <p><a href={explorer("tx", b.ref, network)} target="_blank" rel="noreferrer">View transaction on Solana Explorer</a></p>}
        </footer>
      </div>
      </div>

      <section className="verify" aria-label="Verification">
        <div className="verify-head">
          <h2>Check this receipt</h2>
          <button className="btn" onClick={run} disabled={running}>{running ? "Checking…" : shown ? "Check again" : "Re-verify in your browser"}</button>
        </div>
        <p className="hint">Everything runs on this page: hashes are recomputed from the raw responses, every fact is re-read from the JSON it came from, and the grounding rules are re-applied{b.receiptAddress ? ", then the result is compared with the account the program wrote" : ""}.</p>
        <ol className="checks">
          {report.checks.slice(0, shown).map((c) => <CheckRow key={c.id} c={c} />)}
          {chain && chain !== "n/a" && chain !== "error" && <>
            <CheckRow c={{ id: "chain-found", label: "Receipt account exists and is owned by the program", ok: chain.found && chain.ownerOk, detail: b.receiptAddress ?? "" }} />
            <CheckRow c={{ id: "chain-payload", label: "Onchain payload hash matches the published payload", ok: chain.payloadHashOk, detail: chain.slot ? `slot ${chain.slot}` : "" }} />
            <CheckRow c={{ id: "chain-root", label: "Onchain evidence root matches", ok: chain.rootOk, detail: "" }} />
            <CheckRow c={{ id: "chain-status", label: "Program's verdict matches this receipt", ok: chain.statusOk, detail: b.status }} />
          </>}
          {chain === "error" && <CheckRow c={{ id: "chain", label: "Could not reach the Solana RPC", ok: false, detail: "Try again in a moment" }} />}
        </ol>
        {shown === report.checks.length && !running && (
          <p className={`verdict ${report.ok && (chain === "n/a" || (typeof chain === "object" && chain.payloadHashOk && chain.rootOk && chain.statusOk)) ? "good" : "bad"}`}>
            {report.ok ? "Every check passed. This decision used only the data shown below." : "Something does not add up. See the failed checks above."}
          </p>
        )}
      </section>

      <Evidence facts={facts} evidence={b.evidence} cited={new Set(r.citedFacts)} focus={focus} />
    </article>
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

function Line({ k, children }: { k: string; children: ReactNode }) {
  return <tr><th scope="row">{k}</th><td>{children}</td></tr>;
}

function Stamp({ status, reason }: { status: Bundle["status"]; reason?: string }) {
  return (
    <div className={`stamp s-${status.toLowerCase()}`} role="img" aria-label={`${status}${reason ? `: ${reason}` : ""}`}>
      <span className="stamp-word">{status === "Executed" ? "Filled" : status}</span>
      {reason && <span className="stamp-reason">{reason}</span>}
    </div>
  );
}

function Cited({ text, facts, onCite }: { text: string; facts: Fact[]; onCite: (id: string) => void }) {
  const parts = text.split(/(\[f\d+\])/g);
  return <>{parts.map((s, i) => {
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

function CheckRow({ c }: { c: Check }) {
  return (
    <li className={`check ${c.ok ? "ok" : "fail"}`}>
      <span className="mark" aria-hidden>{c.ok ? "✓" : "✕"}</span>
      <span className="check-label">{c.label}<span className="visually-hidden">{c.ok ? " passed" : " failed"}</span></span>
      {c.detail && <span className="check-detail">{c.detail}</span>}
    </li>
  );
}

function Evidence({ facts, evidence, cited, focus }: { facts: Fact[]; evidence: Evidence[]; cited: Set<string>; focus?: string }) {
  const [onlyCited, setOnlyCited] = useState(true);
  const rows = onlyCited && cited.size ? facts.filter((f) => cited.has(f.id)) : facts;
  return (
    <section className="evidence" aria-label="Evidence">
      <div className="verify-head">
        <h2>The data behind it</h2>
        {cited.size > 0 && (
          <label className="toggle"><input type="checkbox" checked={onlyCited} onChange={(e) => setOnlyCited(e.target.checked)} /> Only facts the model cited</label>
        )}
      </div>
      <table className="facts">
        <thead><tr><th>Fact</th><th>What</th><th>Value</th><th>From</th></tr></thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} id={`fact-${f.id}`} className={focus === f.id ? "is-focus" : ""}>
              <td>{f.id}</td>
              <td>{f.label}</td>
              <td className="num">{String(f.raw)}</td>
              <td><a href={`#ev-${f.evidenceId}`}>{f.evidenceId}</a> <code className="ptr">{f.pointer}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Raw responses</h3>
      <ul className="raw">
        {evidence.map((e) => (
          <li key={e.id} id={`ev-${e.id}`}>
            <details>
              <summary>
                <span className="ev-id">{e.id}</span>
                <span className="ev-src">{e.source === "jupiter" ? "Jupiter" : e.source === "geckoterminal" ? "GeckoTerminal (CoinGecko)" : "CoinGecko API"}{e.mode === "x402" ? ", paid via x402" : e.mode === "pro" ? ", Pro API" : ""}</span>
                <span className="ev-url">{pathOf(e.url)}</span>
              </summary>
              <p className="ev-meta">Fetched {new Date(e.fetchedAt).toLocaleString()} · HTTP {e.status} · sha256 {e.bodySha256.slice(0, 16)}…
                {e.payment?.txSignature && <> · <a href={explorer("tx", e.payment.txSignature, "mainnet")} target="_blank" rel="noreferrer">x402 payment</a></>}</p>
              <pre>{pretty(e.body)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

const pathOf = (u: string) => { try { const x = new URL(u); return x.pathname.replace(/^\/api\/v[23]/, ""); } catch { return u; } };
const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2).slice(0, 20000); } catch { return s.slice(0, 20000); } };

function DropZone({ onBundle }: { onBundle: (b: Bundle) => void }) {
  const [msg, setMsg] = useState<string>();
  const read = async (file?: File) => {
    if (!file) return;
    try {
      const b = JSON.parse(await file.text());
      if (!b.payloadHex || !b.rationaleJson || !Array.isArray(b.evidence)) throw new Error("not a Glass Box bundle");
      onBundle(b);
      setMsg(`Checking ${file.name}`);
    } catch (e) {
      setMsg(`That file could not be read: ${(e as Error).message}`);
    }
  };
  return (
    <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); read(e.dataTransfer.files[0]); }}>
      <input type="file" accept="application/json,.json" onChange={(e) => read(e.target.files?.[0])} />
      <span>{msg ?? "Verify a bundle file from any agent"}</span>
    </label>
  );
}

function Explainer() {
  return (
    <div className="explainer">
      <h1>How a decision becomes a receipt</h1>
      <ol>
        <li>The agent buys the market data it needs from the CoinGecko API, paying per call with USDC over x402, and keeps every raw response.</li>
        <li>Claude reads only a table of facts pulled from those responses and must cite a fact for every number it writes. Anything uncited turns the decision into a hold.</li>
        <li>The agent signs the decision with its own key (generated inside an Intel TDX enclave when deployed to Phala) and submits it to the vault program, which enforces the owner's limits onchain.</li>
        <li>The raw responses, facts and reasoning are published so anyone can recompute the hashes the program stored.</li>
      </ol>
    </div>
  );
}
