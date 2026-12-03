# Glass Box

**An AI trading agent that prints a receipt for every decision, with the raw data behind it.**

Autonomous agents are being handed wallets, but nobody can check *why* one made a trade. Glass Box makes every decision auditable:

1. **Evidence.** The agent buys the market data it needs from the CoinGecko API (pay-per-call over x402, or a Pro key) and keeps every raw response. The responses are hashed into a Merkle root.
2. **Grounded reasoning.** Claude only sees a table of facts extracted from those responses (each with a JSON pointer back to its source) and must cite a fact for every number it writes. A deterministic checker rejects anything uncited or misquoted, and the decision becomes a HOLD.
3. **Onchain policy.** The agent signs a fixed 295-byte decision payload and submits it to the `glass_box` Solana program. The program enforces the vault owner's hard limits (trade size, daily spend, price gap to CoinGecko, GT Score, holder concentration, liquidity, renounced authorities, allowlist) and records the verdict as an `Executed`, `Blocked` or `Hold` receipt account that commits to the evidence root. Refusals are recorded too.
4. **Anyone can re-verify.** The web app recomputes every hash in the browser, re-reads every fact from the raw JSON, re-runs the grounding check and compares the result with the account the program wrote.

Live verifier: **https://leonardoryuta.github.io/glass-box/**

Data by [CoinGecko API](https://www.coingecko.com/en/api).

---

## How CoinGecko API is used

CoinGecko is the agent's only source of truth for prices and token risk. Each decision pulls:

| Endpoint | Used for | Fact examples |
|---|---|---|
| `/simple/price?ids=solana,bitcoin&include_24hr_change=true` | Market regime | SOL price, BTC 24h change |
| `/global` | Market regime | total market cap 24h change |
| `/onchain/simple/networks/solana/token_price/{mint}?include_24hr_price_change=true&include_total_reserve_in_usd=true` | Price, momentum, liquidity of each candidate | `JUP.price_usd`, `JUP.change_24h_pct`, `JUP.liquidity_usd` |
| `/onchain/networks/solana/tokens/{mint}` | Volume, market cap, decimals | `JUP.volume_24h_usd`, `JUP.decimals` |
| `/onchain/networks/solana/tokens/{mint}/info` | Token risk | `JUP.gt_score`, `JUP.top10_pct`, mint/freeze authority |

- **Three routes, same code** (`agent/src/coingecko.ts`):
  - **x402** pays $0.005 USDC per call on Solana mainnet via `pro-api.coingecko.com/api/v3/x402/...` (`@x402/fetch` + `@x402/svm`, with a payment policy that pins network, asset, payee, a per-call cap and a total budget).
  - **Pro key** uses `x-cg-pro-api-key`.
  - **Keyless fallback** uses the public CoinGecko and GeckoTerminal APIs, so anyone can run the project from this README.
- **CoinGecko numbers become onchain limits.** The program blocks a trade when the venue quote (Jupiter) is more than `maxDeviationBps` away from the CoinGecko-implied output. It also blocks buys of tokens whose GT Score, top-10 holder share, liquidity or authorities fail the owner's policy. These values are signed into the receipt (`cg_expected_out`, `out_gt_score_x100`, `out_top10_bps`, `out_liquidity_usd`, `out_flags`).
- **Every response is evidence.** Its body hash is a Merkle leaf; the root is stored onchain; the bodies are published in the decision bundle; x402 settlements are recorded per response.
- The UI shows "Data by CoinGecko API" next to the data, and labels each raw response with its route.

## How Solana is used

- **`glass_box` program** (Anchor 1.2.2, `programs/glass_box`), program id `61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8`:
  - **Instructions:**
    - `create_vault`, `set_policy`, `set_paused`, `fund_paper`
    - three ways to admit the agent key:
      - `register_agent_dev`
      - `register_agent_quote`: the owner registers a TEE quote hash
      - `register_agent_attested`: reads an Intel TDX attested-signer record written by a Solana Confidential Compute verifier, with the measurement pinned by the owner
    - `submit_receipt`
  - **How `submit_receipt` works:**
    - It decodes the signed payload and checks the vault, agent, nonce, freshness and attestation expiry.
    - It runs the policy, which is the same logic as `packages/shared/src/policy.ts`, unit-tested in Rust, with golden byte fixtures shared with the TypeScript decoders.
    - It paper-fills allowed trades at the quoted amount.
    - It writes a `Receipt` PDA (`["receipt", vault, nonce]`) with the payload hash, evidence root, rationale hash and model hash.
- **x402 on Solana mainnet:** the agent's data purchases settle in USDC through CoinGecko's facilitator.
- **Jupiter** mainnet quotes give realistic execution prices for the paper fills.
- The vault holds **paper balances** on devnet. Real-money execution is a deliberate non-goal for a hackathon build.

## Repository layout

```
packages/shared   receipt codec, Merkle evidence, policy, grounding, account decoders, bundle verifier (Node + browser)
agent             data gathering, Claude/rule brain, Jupiter quotes, x402 payer, signer (dev or TDX), tick loop, evidence API
programs/glass_box  the Solana program
web               the verifier (Vite + React), deployed to GitHub Pages
idl               program IDL produced by CI
```

## Run it

Requirements: Node 22+, pnpm 10.

```bash
pnpm install
pnpm test                                   # shared + agent tests

cd agent
pnpm tick --local --rule-brain           # one decision, keyless, offline vault
pnpm tick --local --scenario buy:BONK:25 # scripted decision (labelled "scenario"), judged by the real policy
pnpm tick --local --scenario buy:JUP:25 --redteam 10   # oversized trade: the vault blocks it
pnpm start --local --serve              # keep running every 5 min and serve /api on :8787
```

Then open the verifier against your agent: `pnpm --filter @glass-box/web dev` and visit `http://localhost:5173/glass-box/?api=http://localhost:8787/api`. You can also drop any bundle file from `agent/data/bundles/` onto the page.

To use Claude, put `ANTHROPIC_API_KEY` in `.env` (see `.env.example`). For paid data, set `COINGECKO_API_KEY` or an x402 wallet (`X402_SECRET`).

### The program

CI builds it on every push (`.github/workflows/ci.yml`: Agave 4.4.2, Anchor 1.2.2, sha256-pinned) and uploads `glass_box.so` with its IDL. Locally:

```bash
cargo test -p glass_box --lib   # policy unit tests + golden layout fixtures
anchor build                    # needs the Solana toolchain (Linux/macOS; on Windows use WSL or CI)
```

## Security model, honestly

- **What the receipts prove:**
  - the decision was signed by the registered agent key;
  - the program applied the owner's policy;
  - the published evidence, facts and reasoning are exactly what was committed to;
  - every number in the reasoning appears in a CoinGecko response.
- **What a TEE adds:** with `GLASS_BOX_TEE=dstack` the agent key is derived inside an Intel TDX VM on Phala Cloud and a quote binds it to the measured code. Without it, the key is an ordinary dev key and receipts say `dev`. The page labels each decision with which kind of key signed it.
- **What it cannot prove without a TEE:** that the agent did not fetch other data and discard it, or that API responses were not forged before hashing. CoinGecko responses are not signed, so the evidence is attributable to the agent, not to CoinGecko.
- The program trusts the agent's signed `cg_expected_out` and risk fields. They are checked against the published evidence by verifiers, not onchain.
- Token profile text from GeckoTerminal is treated as untrusted and fenced as data in the prompt. A prompt-injection attempt in that text can, at worst, produce a decision that still has to pass grounding and the onchain policy.

## Status

- [x] Shared protocol, grounding check and verifier: tested (`pnpm test`)
- [x] Program: built in CI, policy tests pass, IDL matches the TypeScript client. Deployed to Solana devnet at [`61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8`](https://explorer.solana.com/address/61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8?cluster=devnet) (current build sha256 `e75d6dce…`)
- [x] Devnet vault [`3VBT6TKtN3EXkxG9WZQqU1PaUWDz14Ubd43xFysAhv22`](https://explorer.solana.com/address/3VBT6TKtN3EXkxG9WZQqU1PaUWDz14Ubd43xFysAhv22?cluster=devnet) with 14 recorded decisions, each re-verified in the browser against its onchain receipt
- [x] Claude (`claude-opus-5-5`) deciding live, including prompt-injection tests it refused
- [x] x402 on Solana mainnet: decision 13 bought its CoinGecko data with 6 settled USDC payments ($0.03), each linked to its transaction
- [x] Agent in a Phala Cloud Intel TDX CVM: decision 14 was signed by a key generated inside the enclave. The TDX quote commits to that key and to the measured app (RTMR3, compose hash `fa5d106c…`); Intel's signature chain was checked by [Phala's DCAP verifier](https://proof.t16z.com/reports/c2a535b7bde303f95dc46dd76bef0a70c52b73cb27fed5a20762583b8b3289b8); the vault registered it with `register_agent_quote` (14-day expiry). The CVM ran for about 25 minutes and was then deleted.
- [x] Web verifier deployed to GitHub Pages

Notes on the record:

- Decision 8 fails one check: its reasoning quotes "$500" without a source. At the time, the agent's grounding check missed numbers followed by a word. That bug is fixed and covered by tests, and the record is left exactly as it was signed.
- Registering a new agent used to reset the vault's nonce, which collided with existing receipt accounts. The program now continues the receipt sequence (`Vault::receipts_recorded`); the fix was deployed as a program upgrade before decision 14.

### Running the agent in a TEE

1. CI builds the image (`.github/workflows/container.yml`) and prints its digest; pin it in `deploy/phala/docker-compose.yml`.
2. `phala deploy -c deploy/phala/docker-compose.yml -t tdx.small -e secrets.env` (secrets: `ANTHROPIC_API_KEY`, `COINGECKO_API_KEY`). Use Phala CLI 1.2.8; 1.2.9 fails to start.
3. The agent derives its key inside the CVM, publishes `/api/attestation` and a co-signed registration at `/api/registration`, and waits.
4. The owner runs `pnpm register-tee --url <agent URL>`: it checks the quote binds the key, the RTMR3 and the transaction contents, then signs and sends.
5. `pnpm export-demo <vault> --tee <agent URL>` publishes the decisions and the attestation for the verifier page.

## License

MIT
