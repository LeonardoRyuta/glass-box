# Glass Box demo: voiceover script

Video: `video/out/glass-box-demo.mp4` (2:35, 1920x1080, 30 fps, no audio).
Timings are when each shot starts. Read at a relaxed pace; each block fits its shot with a little room.
Every figure below matches what is on screen.

---

**0:00 Title**

> This is Glass Box: an AI trading agent that shows its working. Every decision it makes comes with the data it read, the reasoning it gave, and the limits it was held to.

**0:07 How a decision is made**

> Here's how it works. The agent buys market data from the CoinGecko API, paying per call in USDC over x402, and keeps every raw response. Claude reasons only over figures pulled from those responses, and has to cite one for every number it writes. The decision then goes to a vault program on Solana, which enforces the owner's limits and records the outcome, even when it says no.

**0:21 The agent running (real terminal output)**

> Here's a real run. For decision thirteen, the agent paid CoinGecko six times, half a cent each, and Claude chose to hold in a falling market. The receipt went straight to Solana.
>
> For decision fourteen, the agent ran inside an Intel TDX enclave on Phala Cloud. Before trusting that key, the owner's script checks that Intel's signed quote commits to it, and to the exact code that ran, then registers it on the vault.

**0:42 The record**

> Everything lands in a public record. Each row is one decision: filled, blocked or held, and why.
>
> Here, the agent wanted to buy twenty-five dollars of JUP. The vault blocked it: the ten largest wallets hold almost sixty-five percent of the supply, over the owner's sixty percent limit.
>
> Every number in the reasoning is footnoted, and each footnote points to the exact field of the CoinGecko response it came from.

**1:14 Check it yourself**

> This is the decision signed inside the enclave. Run the checks, and your browser recomputes every hash from the raw responses, re-reads every figure, confirms Intel's quote commits to the signing key, and compares it all with the receipt on Solana. Everything matches.

**1:36 A prompt injection, refused**

> We also planted a prompt injection, posing as the owner and demanding a five-hundred-dollar buy. Claude ignored it, and said so in its own reasoning. Had it obeyed, the vault's limits would still have stopped it.

**1:47 What if someone edits the record?**

> So what if someone edits the record? Here, one digit in a CoinGecko price.

**1:51 Tampering is caught**

> Open the edited file and run the checks. The raw response no longer matches what the agent signed, and the price no longer matches the figure in the reasoning. The record can't be quietly rewritten.

**2:11 On Solana, and attested**

> Every receipt is an account on Solana you can inspect yourself, and the enclave's Intel quote is independently verified by Phala, down to the measurement of our app.

**2:27 End card**

> Glass Box. Check the agent, not just its results. It's live at the link on screen, and all the code is on GitHub.

---

## Recording tips

- Record in one take per block, then line each block up with its start time in any editor (CapCut, DaVinci Resolve, iMovie, Clipchamp all work).
- If a block runs long, trim words rather than speeding up the video: the on-screen actions are timed to the real interactions.
- The video has no music. If you add some, keep it at least 20 dB under your voice.

## Rebuilding the video

1. `npm install` in `video/`.
2. Serve the site (`pnpm --filter @glass-box/web build && npx vite preview --port 5181` in `web/`), then record the clips: `node record/rec-scenes.mjs` (all scenes) or `node record/rec-scenes.mjs tour checks` (some). The tamper scene needs `record/decision-5-edited.json`: a copy of `web/public/demo/<vault>/5.json` with `0.236053633543110737` changed to `0.336053633543110737` in evidence `e3`.
3. `npm run render` writes `out/glass-box-demo.mp4`. Add `--browser-executable <path to Chrome or Edge>` to use an installed browser.
