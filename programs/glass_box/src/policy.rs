use anchor_lang::prelude::*;

use crate::errors::BlockReason;
use crate::receipt::{deviation_bps, Payload, ACTION_HOLD, FLAG_FREEZE_RENOUNCED, FLAG_MINT_RENOUNCED};
use crate::state::Policy;

pub const DAY_SECS: i64 = 86_400;

/// Counters the check needs from the vault.
pub struct Counters {
    pub paused: bool,
    pub day_start: i64,
    pub spent_today_usd_micros: u64,
}

/// Same order and semantics as `checkPolicy` in packages/shared/src/policy.ts.
/// `balance_in` is the vault's paper balance of the input mint; `has_slot` says
/// whether the vault can hold the output mint.
pub fn check_policy(p: &Policy, r: &Payload, c: &Counters, balance_in: u64, has_slot: bool) -> BlockReason {
    if r.action == ACTION_HOLD {
        return BlockReason::None;
    }
    if c.paused {
        return BlockReason::Paused;
    }
    if r.notional_usd_micros > p.max_trade_usd_micros {
        return BlockReason::TradeTooLarge;
    }
    let same_day = r.timestamp.saturating_sub(c.day_start) < DAY_SECS;
    let spent = if same_day { c.spent_today_usd_micros } else { 0 };
    if spent.saturating_add(r.notional_usd_micros) > p.daily_limit_usd_micros {
        return BlockReason::DailyLimit;
    }
    if deviation_bps(r.quote_out, r.cg_expected_out) > p.max_deviation_bps {
        return BlockReason::PriceDeviation;
    }
    if r.quote_out == 0
        || (r.quote_out.saturating_sub(r.min_out) as u128) * 10_000 / r.quote_out as u128 > p.max_slippage_bps as u128
    {
        return BlockReason::SlippageTooWide;
    }
    let is_buy = r.output_mint != p.base_mint;
    if is_buy {
        let allowed = &p.allowed_mints[..(p.allowed_count as usize).min(p.allowed_mints.len())];
        if !allowed.is_empty() && !allowed.contains(&r.output_mint) {
            return BlockReason::MintNotAllowed;
        }
        if r.out_gt_score_x100 < p.min_gt_score_x100 {
            return BlockReason::LowGtScore;
        }
        if r.out_top10_bps > p.max_top10_bps {
            return BlockReason::HolderConcentration;
        }
        if r.out_liquidity_usd < p.min_liquidity_usd {
            return BlockReason::LowLiquidity;
        }
        let renounced = FLAG_MINT_RENOUNCED | FLAG_FREEZE_RENOUNCED;
        if p.require_renounced && (r.out_flags & renounced) != renounced {
            return BlockReason::AuthorityNotRenounced;
        }
    }
    if balance_in < r.amount_in {
        return BlockReason::InsufficientBalance;
    }
    if !has_slot {
        return BlockReason::HoldingsFull;
    }
    BlockReason::None
}

pub fn validate_policy(p: &Policy) -> bool {
    p.max_trade_usd_micros > 0
        && p.daily_limit_usd_micros >= p.max_trade_usd_micros
        && p.max_deviation_bps <= 10_000
        && p.max_slippage_bps <= 10_000
        && p.min_gt_score_x100 <= 10_000
        && p.max_top10_bps <= 10_000
        && p.max_receipt_age_secs > 0
        && (p.allowed_count as usize) <= p.allowed_mints.len()
        && p.base_mint != Pubkey::default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::receipt::{ACTION_TRADE, RECEIPT_VERSION};
    use crate::state::MAX_ALLOWED;

    fn usdc() -> Pubkey {
        Pubkey::new_from_array([7; 32])
    }
    fn jup() -> Pubkey {
        Pubkey::new_from_array([9; 32])
    }

    fn policy() -> Policy {
        Policy {
            base_mint: usdc(),
            max_trade_usd_micros: 50_000_000,
            daily_limit_usd_micros: 200_000_000,
            max_deviation_bps: 150,
            max_slippage_bps: 100,
            min_gt_score_x100: 6_000,
            max_top10_bps: 6_000,
            min_liquidity_usd: 250_000,
            require_renounced: true,
            max_receipt_age_secs: 120,
            allowed_count: 0,
            allowed_mints: [Pubkey::default(); MAX_ALLOWED],
        }
    }

    fn buy() -> Payload {
        Payload {
            version: RECEIPT_VERSION,
            vault: Pubkey::default(),
            agent: Pubkey::default(),
            nonce: 1,
            timestamp: 1_000_000,
            action: ACTION_TRADE,
            input_mint: usdc(),
            output_mint: jup(),
            amount_in: 25_000_000,
            quote_out: 106_526_093,
            min_out: 105_993_463,
            cg_expected_out: 106_300_000,
            notional_usd_micros: 25_000_000,
            out_gt_score_x100: 8_961,
            out_top10_bps: 4_000,
            out_liquidity_usd: 3_496_244,
            out_flags: FLAG_MINT_RENOUNCED | FLAG_FREEZE_RENOUNCED,
            evidence_root: [0; 32],
            rationale_hash: [0; 32],
            model_hash: [0; 32],
        }
    }

    fn c() -> Counters {
        Counters { paused: false, day_start: 1_000_000, spent_today_usd_micros: 0 }
    }

    #[test]
    fn passes() {
        assert_eq!(check_policy(&policy(), &buy(), &c(), 100_000_000, true), BlockReason::None);
    }

    #[test]
    fn each_reason() {
        let p = policy();
        let cases: Vec<(Box<dyn Fn(&mut Payload, &mut Counters, &mut Policy)>, BlockReason)> = vec![
            (Box::new(|_, c, _| c.paused = true), BlockReason::Paused),
            (Box::new(|r, _, _| r.notional_usd_micros = 60_000_000), BlockReason::TradeTooLarge),
            (Box::new(|_, c, _| c.spent_today_usd_micros = 190_000_000), BlockReason::DailyLimit),
            (Box::new(|r, _, _| r.cg_expected_out = 90_000_000), BlockReason::PriceDeviation),
            (Box::new(|r, _, _| r.min_out = 100_000_000), BlockReason::SlippageTooWide),
            (Box::new(|_, _, p| { p.allowed_count = 1; p.allowed_mints[0] = Pubkey::new_from_array([1; 32]); }), BlockReason::MintNotAllowed),
            (Box::new(|r, _, _| r.out_gt_score_x100 = 5_000), BlockReason::LowGtScore),
            (Box::new(|r, _, _| r.out_top10_bps = 9_000), BlockReason::HolderConcentration),
            (Box::new(|r, _, _| r.out_liquidity_usd = 1_000), BlockReason::LowLiquidity),
            (Box::new(|r, _, _| r.out_flags = FLAG_MINT_RENOUNCED), BlockReason::AuthorityNotRenounced),
        ];
        for (f, want) in cases {
            let (mut r, mut cc, mut pp) = (buy(), c(), p);
            f(&mut r, &mut cc, &mut pp);
            assert_eq!(check_policy(&pp, &r, &cc, 100_000_000, true), want);
        }
        assert_eq!(check_policy(&p, &buy(), &c(), 1, true), BlockReason::InsufficientBalance);
        assert_eq!(check_policy(&p, &buy(), &c(), 100_000_000, false), BlockReason::HoldingsFull);
    }

    #[test]
    fn daily_window_resets() {
        let mut cc = c();
        cc.spent_today_usd_micros = 190_000_000;
        let mut r = buy();
        r.timestamp = cc.day_start + DAY_SECS;
        assert_eq!(check_policy(&policy(), &r, &cc, 100_000_000, true), BlockReason::None);
    }

    #[test]
    fn sells_skip_token_risk_checks() {
        let mut r = buy();
        r.input_mint = jup();
        r.output_mint = usdc();
        r.out_gt_score_x100 = 0;
        r.out_liquidity_usd = 0;
        r.out_flags = 0;
        assert_eq!(check_policy(&policy(), &r, &c(), u64::MAX, true), BlockReason::None);
    }

    #[test]
    fn hold_never_blocks() {
        let mut r = buy();
        r.action = ACTION_HOLD;
        let mut cc = c();
        cc.paused = true;
        assert_eq!(check_policy(&policy(), &r, &cc, 0, false), BlockReason::None);
    }

    #[test]
    fn payload_matches_ts_layout_size() {
        // version..model_hash must add up to RECEIPT_SIZE.
        let sizes = [1, 32, 32, 8, 8, 1, 32, 32, 8, 8, 8, 8, 8, 2, 2, 8, 1, 32, 32, 32];
        assert_eq!(sizes.iter().sum::<usize>(), crate::receipt::RECEIPT_SIZE);
    }
}
