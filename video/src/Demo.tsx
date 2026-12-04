import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, OffthreadVideo, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { loadFont } from "@remotion/google-fonts/SourceSerif4";

/**
 * Glass Box demo. Everything on screen is real: screen recordings of the live site, Solana Explorer
 * and Phala's attestation report, and the agent's own terminal output copied verbatim from the runs
 * that produced decisions 13 and 14. Long hashes are shortened with "…" for legibility.
 */

export const FPS = 30;
const { fontFamily: serif } = loadFont("normal", { weights: ["400", "600"], subsets: ["latin"] });
const sans = '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif';
const mono = 'Consolas, "SF Mono", Menlo, monospace';
const C = { text: "#1b1b1b", muted: "#5d6168", line: "#e3e3df", tint: "#f5f5f2", link: "#1a56b8", green: "#137333", red: "#b3261e" };
const T = 14; // crossfade frames between scenes
const s = (sec: number) => Math.round(sec * FPS);

/* ------------------------------------------------------------------ helpers */

function useRise(delay: number) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - delay, fps, config: { damping: 200 } });
  return { opacity: p, transform: `translateY(${(1 - p) * 18}px)` } as CSSProperties;
}

function Rise({ delay, children, style }: { delay: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ ...useRise(delay), ...style }}>{children}</div>;
}

/** Small chapter label over recordings, in the empty margin left of the page column. */
function Chapter({ children, duration }: { children: ReactNode; duration: number }) {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [8, 24, duration - 30, duration - 12], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", left: 48, top: 44, opacity: o, fontFamily: sans, fontSize: 28, fontWeight: 600, color: C.text, background: "rgba(255,255,255,0.94)", border: `1px solid ${C.line}`, borderRadius: 999, padding: "10px 22px", boxShadow: "0 2px 10px rgba(0,0,0,0.06)" }}>
      {children}
    </div>
  );
}

function Clip({ src, label, duration, from = 0 }: { src: string; label: string; duration: number; from?: number }) {
  return (
    <AbsoluteFill style={{ background: "#fff" }}>
      <OffthreadVideo src={staticFile(`clips/${src}`)} startFrom={from} muted />
      <Chapter duration={duration}>{label}</Chapter>
    </AbsoluteFill>
  );
}

const Page = ({ children }: { children: ReactNode }) => (
  <AbsoluteFill style={{ background: "#fff", color: C.text, padding: "0 300px", justifyContent: "center" }}>{children}</AbsoluteFill>
);

/* ------------------------------------------------------------------- scenes */

function Title() {
  return (
    <Page>
      <Rise delay={6} style={{ fontFamily: serif, fontWeight: 600, fontSize: 40, marginBottom: 56 }}>Glass Box</Rise>
      <Rise delay={16} style={{ fontFamily: serif, fontWeight: 600, fontSize: 108, lineHeight: 1.06, letterSpacing: "-0.01em" }}>An AI trading agent</Rise>
      <Rise delay={26} style={{ fontFamily: serif, fontWeight: 600, fontSize: 108, lineHeight: 1.06, letterSpacing: "-0.01em" }}>that shows its working.</Rise>
      <Rise delay={50} style={{ fontFamily: serif, fontSize: 40, lineHeight: 1.45, color: "#333", marginTop: 44, maxWidth: 1150 }}>
        Every decision is recorded with the data it read, the reasoning it gave and the limits it was held to. You can check any of it yourself.
      </Rise>
      <Rise delay={84} style={{ fontFamily: sans, fontSize: 28, color: C.muted, marginTop: 64 }}>
        Built with Solana, the CoinGecko API, Claude and Phala's Intel TDX enclaves
      </Rise>
    </Page>
  );
}

const STEPS = [
  ["It buys the data it needs", "CoinGecko API, paid per call in USDC over x402. Every raw response is kept."],
  ["It has to cite every number", "Claude only sees figures from those responses. A number without a source turns the decision into a hold."],
  ["Solana enforces the owner's limits", "The vault program checks each decision and records the outcome, refusals included."],
  ["Anyone can check the record", "Responses, reasoning and hashes are published. The signing key can live in an Intel TDX enclave."],
];

function HowItWorks() {
  return (
    <Page>
      <Rise delay={4} style={{ fontFamily: serif, fontWeight: 600, fontSize: 68, marginBottom: 40 }}>How a decision is made</Rise>
      {STEPS.map(([t, d], i) => (
        <Rise key={t} delay={24 + i * 66} style={{ display: "flex", gap: 40, padding: "26px 0", borderTop: `1px solid ${C.line}` }}>
          <div style={{ fontFamily: serif, fontSize: 56, lineHeight: 1, width: 56, color: C.muted }}>{i + 1}</div>
          <div>
            <div style={{ fontFamily: sans, fontWeight: 600, fontSize: 40 }}>{t}</div>
            <div style={{ fontFamily: sans, fontSize: 32, color: C.muted, marginTop: 8, maxWidth: 1150, lineHeight: 1.4 }}>{d}</div>
          </div>
        </Rise>
      ))}
    </Page>
  );
}

/** Terminal output appears line by line, as it did in the real run. */
function Terminal({ heading, command, lines, start }: { heading: string; command: string; lines: [string, string?][]; start: number }) {
  const frame = useCurrentFrame() - start;
  return (
    <div>
      <Rise delay={start} style={{ fontFamily: serif, fontWeight: 600, fontSize: 56, marginBottom: 28 }}>{heading}</Rise>
      <Rise delay={start + 8} style={{ background: "#16181b", borderRadius: 14, padding: "34px 40px", fontFamily: mono, fontSize: 26, lineHeight: 1.6, color: "#e6e6e1", minHeight: 420 }}>
        <div style={{ color: "#9aa0a6" }}>$ {command}</div>
        {lines.map(([l, color], i) => (
          <div key={i} style={{ opacity: frame > 24 + i * 13 ? 1 : 0, whiteSpace: "pre", color: color ?? "#e6e6e1" }}>{l}</div>
        ))}
      </Rise>
    </div>
  );
}

const G = "#7ee2a1"; // terminal green
const RUN_13: [string, string?][] = [
  ["agent 3EnGDZ6LmQo3pPppCvoDQBiniaahB82HR2aAVBkTijQN (dev)"],
  ["x402 payer Cs7B8gRw7t6CwcDs9GLJgxdQRnSFvt94czfwXTzrMrar, budget 0.25 USDC"],
  ["vault 3VBT6TKtN3EXkxG9WZQqU1PaUWDz14Ubd43xFysAhv22 (chain), brain claude-opus-5-5,"],
  ["      data: CoinGecko via x402"],
  ["[2026-12-03T22:01:44.812Z] tick"],
  ["  evidence: 11 responses, 38 facts, x402 paid 30000 atomic USDC", G],
  ["  brain (claude-opus-5-5): hold  $0"],
  ["  chain vault: Hold 4ocPjtpL3RBFEMt81uBqwmTYPn1PXyM5MuN3yU8RKYa318cR…", G],
];
const REGISTER_14: [string, string?][] = [
  ["checking https://78f9c0d625749d91c5402fb4543caa5e433809ac-8787.dstack-pha1-prod5…"],
  ["  ok  quote hash 6d1e14e003a26fd4…", G],
  ["  ok  quote report_data commits to agent key CPkq8qgCkR7xXwjpPqr3WgjUpw4yuPvVVUzPtKii1ftX", G],
  ["  ok  RTMR3 623b01d47f130939… (compose hash fa5d106cad18fade…)", G],
  ["  ok  transaction: register_agent_quote(TDX, RTMR3, quote hash, expires 2026-12-17)", G],
  ["registered: 5ig3xpfJcN15dNXsNriRXguEGPhN2z1oWCjT9i6CBnGTsjEFmQ8Wq2eQBHubQnuE…"],
  ["vault agent is now CPkq8qgCkR7xXwjpPqr3WgjUpw4yuPvVVUzPtKii1ftX (attestation mode 1)"],
];

function AgentRun({ split }: { split: number }) {
  const frame = useCurrentFrame();
  const first = frame < split;
  const o = first
    ? interpolate(frame, [split - 16, split], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    : interpolate(frame, [split, split + 12], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ background: "#fff", padding: "0 180px", justifyContent: "center", opacity: o }}>
      {first ? (
        <Terminal heading="Decision 13: the agent pays CoinGecko per call over x402" command="pnpm tick" lines={RUN_13} start={4} />
      ) : (
        <Terminal heading="Decision 14: the key lives in an Intel TDX enclave" command="pnpm register-tee --url <agent in Phala Cloud>" lines={REGISTER_14} start={split + 4} />
      )}
    </AbsoluteFill>
  );
}

function TamperCard() {
  return (
    <Page>
      <Rise delay={4} style={{ fontFamily: serif, fontWeight: 600, fontSize: 64 }}>What if someone edits the record?</Rise>
      <Rise delay={18} style={{ fontFamily: sans, fontSize: 34, color: C.muted, marginTop: 18 }}>
        An edited copy of decision 5: one digit changed in the raw CoinGecko response.
      </Rise>
      <Rise delay={34} style={{ marginTop: 44, fontFamily: mono, fontSize: 32, lineHeight: 1.7, background: C.tint, borderRadius: 10, padding: "26px 34px" }}>
        <div style={{ color: C.red }}>- "JUPyiwr…DvCN": "0.236053633543110737…"</div>
        <div style={{ color: C.green }}>+ "JUPyiwr…DvCN": "0.336053633543110737…"</div>
      </Rise>
    </Page>
  );
}

function End() {
  return (
    <Page>
      <Rise delay={4} style={{ fontFamily: serif, fontWeight: 600, fontSize: 96 }}>Glass Box</Rise>
      <Rise delay={16} style={{ fontFamily: serif, fontSize: 40, color: "#333", marginTop: 12 }}>Check the agent, not just its results.</Rise>
      <Rise delay={34} style={{ fontFamily: sans, fontSize: 36, marginTop: 64, lineHeight: 1.8 }}>
        <div style={{ color: C.link }}>leonardoryuta.github.io/glass-box</div>
        <div style={{ color: C.link }}>github.com/LeonardoRyuta/glass-box</div>
      </Rise>
      <Rise delay={54} style={{ fontFamily: sans, fontSize: 28, color: C.muted, marginTop: 48, lineHeight: 1.7 }}>
        <div>Data by CoinGecko API</div>
        <div>Program on Solana devnet: 61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8</div>
      </Rise>
    </Page>
  );
}

/* ----------------------------------------------------------------- timeline */

// Clip lengths in frames, as recorded (30 fps).
const CLIP = { tour: 984, checks: 667, injection: 353, tamper: 610, explorer: 294, phala: 326 };
const PHALA_HEAD = 96; // the VERIFIED banner
const PHALA_TAIL_FROM = 206; // scrolled to RTMR3

const SCENES: { d: number; el: ReactNode }[] = [
  { d: s(8), el: <Title /> },
  { d: s(14.5), el: <HowItWorks /> },
  { d: s(21), el: <AgentRun split={s(10)} /> },
  { d: CLIP.tour, el: <Clip src="tour.mp4" label="The record" duration={CLIP.tour} /> },
  { d: CLIP.checks, el: <Clip src="checks.mp4" label="Check it yourself" duration={CLIP.checks} /> },
  { d: CLIP.injection, el: <Clip src="injection.mp4" label="A prompt injection, refused" duration={CLIP.injection} /> },
  { d: s(4.5), el: <TamperCard /> },
  { d: CLIP.tamper, el: <Clip src="tamper.mp4" label="Tampering is caught" duration={CLIP.tamper} /> },
  { d: CLIP.explorer, el: <Clip src="explorer.mp4" label="The receipt on Solana" duration={CLIP.explorer} /> },
  { d: PHALA_HEAD, el: <Clip src="phala.mp4" label="Intel TDX quote, verified" duration={PHALA_HEAD} /> },
  { d: CLIP.phala - PHALA_TAIL_FROM, el: <Clip src="phala.mp4" from={PHALA_TAIL_FROM} label="Intel TDX quote, verified" duration={CLIP.phala - PHALA_TAIL_FROM} /> },
  { d: s(8), el: <End /> },
];

export const DEMO_FRAMES = SCENES.reduce((n, x) => n + x.d, 0) - T * (SCENES.length - 1);

export function Demo() {
  return (
    <AbsoluteFill style={{ background: "#fff" }}>
      <TransitionSeries>
        {SCENES.flatMap((x, i) => [
          <TransitionSeries.Sequence key={`s${i}`} durationInFrames={x.d} premountFor={FPS}>
            {x.el}
          </TransitionSeries.Sequence>,
          ...(i < SCENES.length - 1 ? [<TransitionSeries.Transition key={`t${i}`} presentation={fade()} timing={linearTiming({ durationInFrames: T })} />] : []),
        ])}
      </TransitionSeries>
    </AbsoluteFill>
  );
}
