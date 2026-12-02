import {
  Action,
  FLAG_FREEZE_RENOUNCED,
  FLAG_MINT_RENOUNCED,
  ReceiptPayload,
  deviationBps,
} from "./receipt.js";

/**
 * Vault policy. Mirrors `Policy` in programs/glass_box/src/state.rs.
 * The program is authoritative; this mirror lets the agent pre-check and the UI explain.
 */
export interface Policy {
  baseMint: string; // the "cash" mint (USDC); buys spend it, sells return to it
  maxTradeUsdMicros: bigint;
  dailyLimitUsdMicros: bigint;
  maxDeviationBps: number; // venue quote vs CoinGecko-implied output
  maxSlippageBps: number; // minOut vs quoteOut
  minGtScoreX100: number;
  maxTop10Bps: number;
  minLiquidityUsd: bigint;
  requireRenounced: boolean; // mint + freeze authority must be renounced on buys
  maxReceiptAgeSecs: number;
  allowedMints: string[]; // empty = any mint that passes the checks (max 8)
}

/** Block reasons. Values match `BlockReason` in the program. */
export enum BlockReason {
  None = 0,
  TradeTooLarge = 1,
  DailyLimit = 2,
  PriceDeviation = 3,
  SlippageTooWide = 4,
  LowGtScore = 5,
  HolderConcentration = 6,
  LowLiquidity = 7,
  AuthorityNotRenounced = 8,
  MintNotAllowed = 9,
  InsufficientBalance = 10,
  Paused = 11,
  HoldingsFull = 12,
}

export const BLOCK_REASON_TEXT: Record<BlockReason, string> = {
  [BlockReason.None]: "Passed every policy check",
  [BlockReason.TradeTooLarge]: "Trade is larger than the per-trade limit",
  [BlockReason.DailyLimit]: "Trade would exceed the daily spending limit",
  [BlockReason.PriceDeviation]: "Venue quote is too far from the CoinGecko price",
  [BlockReason.SlippageTooWide]: "Slippage tolerance is wider than allowed",
  [BlockReason.LowGtScore]: "Token's GT Score is below the minimum",
  [BlockReason.HolderConcentration]: "Top 10 holders own too much of the supply",
  [BlockReason.LowLiquidity]: "Token liquidity is below the minimum",
  [BlockReason.AuthorityNotRenounced]: "Mint or freeze authority is still active",
  [BlockReason.MintNotAllowed]: "Token is not on the vault's allowlist",
  [BlockReason.InsufficientBalance]: "Vault does not hold enough of the input token",
  [BlockReason.Paused]: "Vault is paused by its owner",
  [BlockReason.HoldingsFull]: "Vault already holds the maximum number of tokens",
};

export interface VaultCounters {
  dayStart: bigint; // unix seconds of the current spending window
  spentTodayUsdMicros: bigint;
  paused: boolean;
}

/**
 * Same order of checks as the program: first failure wins.
 * `balanceIn` is the vault's paper balance of the input mint.
 */
export function checkPolicy(
  p: Policy,
  r: ReceiptPayload,
  c: VaultCounters,
  balanceIn: bigint,
): BlockReason {
  if (r.action === Action.Hold) return BlockReason.None;
  if (c.paused) return BlockReason.Paused;
  if (r.notionalUsdMicros > p.maxTradeUsdMicros) return BlockReason.TradeTooLarge;
  const sameDay = r.timestamp - c.dayStart < 86_400n;
  const spent = sameDay ? c.spentTodayUsdMicros : 0n;
  if (spent + r.notionalUsdMicros > p.dailyLimitUsdMicros) return BlockReason.DailyLimit;
  if (deviationBps(r.quoteOut, r.cgExpectedOut) > p.maxDeviationBps) return BlockReason.PriceDeviation;
  if (r.quoteOut === 0n || ((r.quoteOut - r.minOut) * 10_000n) / r.quoteOut > BigInt(p.maxSlippageBps))
    return BlockReason.SlippageTooWide;
  const isBuy = r.outputMint !== p.baseMint;
  if (isBuy) {
    if (p.allowedMints.length > 0 && !p.allowedMints.includes(r.outputMint)) return BlockReason.MintNotAllowed;
    if (r.outGtScoreX100 < p.minGtScoreX100) return BlockReason.LowGtScore;
    if (r.outTop10Bps > p.maxTop10Bps) return BlockReason.HolderConcentration;
    if (r.outLiquidityUsd < p.minLiquidityUsd) return BlockReason.LowLiquidity;
    const renounced = FLAG_MINT_RENOUNCED | FLAG_FREEZE_RENOUNCED;
    if (p.requireRenounced && (r.outFlags & renounced) !== renounced) return BlockReason.AuthorityNotRenounced;
  }
  if (balanceIn < r.amountIn) return BlockReason.InsufficientBalance;
  return BlockReason.None;
}

export const DEFAULT_POLICY_NUMBERS = {
  maxTradeUsd: 50,
  dailyLimitUsd: 200,
  maxDeviationBps: 150,
  maxSlippageBps: 100,
  minGtScore: 60,
  maxTop10Pct: 60,
  minLiquidityUsd: 250_000,
  requireRenounced: true,
  maxReceiptAgeSecs: 120,
};

/** Builds a Policy from human units (USD, %, score 0-100). */
export function defaultPolicy(baseMint: string, overrides: Partial<typeof DEFAULT_POLICY_NUMBERS> = {}, allowedMints: string[] = []): Policy {
  const n = { ...DEFAULT_POLICY_NUMBERS, ...overrides };
  return {
    baseMint,
    maxTradeUsdMicros: BigInt(Math.round(n.maxTradeUsd * 1e6)),
    dailyLimitUsdMicros: BigInt(Math.round(n.dailyLimitUsd * 1e6)),
    maxDeviationBps: n.maxDeviationBps,
    maxSlippageBps: n.maxSlippageBps,
    minGtScoreX100: Math.round(n.minGtScore * 100),
    maxTop10Bps: Math.round(n.maxTop10Pct * 100),
    minLiquidityUsd: BigInt(Math.round(n.minLiquidityUsd)),
    requireRenounced: n.requireRenounced,
    maxReceiptAgeSecs: n.maxReceiptAgeSecs,
    allowedMints,
  };
}
