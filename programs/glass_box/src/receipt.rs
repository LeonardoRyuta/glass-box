use anchor_lang::prelude::*;

use crate::errors::GlassBoxError;

/// Size of the signed decision payload. Must match RECEIPT_SIZE in packages/shared/src/receipt.ts.
pub const RECEIPT_SIZE: usize = 295;
pub const RECEIPT_VERSION: u8 = 1;

pub const ACTION_HOLD: u8 = 0;
pub const ACTION_TRADE: u8 = 1;

pub const FLAG_MINT_RENOUNCED: u8 = 1 << 0;
pub const FLAG_FREEZE_RENOUNCED: u8 = 1 << 1;

/// Decoded payload. Layout (little-endian, fixed size):
/// version u8 | vault 32 | agent 32 | nonce u64 | timestamp i64 | action u8 |
/// input_mint 32 | output_mint 32 | amount_in u64 | quote_out u64 | min_out u64 |
/// cg_expected_out u64 | notional_usd_micros u64 | out_gt_score_x100 u16 |
/// out_top10_bps u16 | out_liquidity_usd u64 | out_flags u8 |
/// evidence_root 32 | rationale_hash 32 | model_hash 32
#[derive(Clone, Debug, PartialEq)]
pub struct Payload {
    pub version: u8,
    pub vault: Pubkey,
    pub agent: Pubkey,
    pub nonce: u64,
    pub timestamp: i64,
    pub action: u8,
    pub input_mint: Pubkey,
    pub output_mint: Pubkey,
    pub amount_in: u64,
    pub quote_out: u64,
    pub min_out: u64,
    pub cg_expected_out: u64,
    pub notional_usd_micros: u64,
    pub out_gt_score_x100: u16,
    pub out_top10_bps: u16,
    pub out_liquidity_usd: u64,
    pub out_flags: u8,
    pub evidence_root: [u8; 32],
    pub rationale_hash: [u8; 32],
    pub model_hash: [u8; 32],
}

struct Cursor<'a> {
    b: &'a [u8],
    o: usize,
}

impl<'a> Cursor<'a> {
    fn take<const N: usize>(&mut self) -> [u8; N] {
        let mut out = [0u8; N];
        out.copy_from_slice(&self.b[self.o..self.o + N]);
        self.o += N;
        out
    }
    fn u8(&mut self) -> u8 {
        self.take::<1>()[0]
    }
    fn u16(&mut self) -> u16 {
        u16::from_le_bytes(self.take::<2>())
    }
    fn u64(&mut self) -> u64 {
        u64::from_le_bytes(self.take::<8>())
    }
    fn i64(&mut self) -> i64 {
        i64::from_le_bytes(self.take::<8>())
    }
    fn key(&mut self) -> Pubkey {
        Pubkey::new_from_array(self.take::<32>())
    }
}

impl Payload {
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        require!(bytes.len() == RECEIPT_SIZE, GlassBoxError::BadPayload);
        let mut c = Cursor { b: bytes, o: 0 };
        let p = Payload {
            version: c.u8(),
            vault: c.key(),
            agent: c.key(),
            nonce: c.u64(),
            timestamp: c.i64(),
            action: c.u8(),
            input_mint: c.key(),
            output_mint: c.key(),
            amount_in: c.u64(),
            quote_out: c.u64(),
            min_out: c.u64(),
            cg_expected_out: c.u64(),
            notional_usd_micros: c.u64(),
            out_gt_score_x100: c.u16(),
            out_top10_bps: c.u16(),
            out_liquidity_usd: c.u64(),
            out_flags: c.u8(),
            evidence_root: c.take::<32>(),
            rationale_hash: c.take::<32>(),
            model_hash: c.take::<32>(),
        };
        require!(c.o == RECEIPT_SIZE, GlassBoxError::BadPayload);
        require!(p.version == RECEIPT_VERSION, GlassBoxError::BadPayload);
        require!(p.action == ACTION_HOLD || p.action == ACTION_TRADE, GlassBoxError::BadPayload);
        Ok(p)
    }
}

/// |quote_out - cg_expected_out| / cg_expected_out in bps, saturating at 10_000.
pub fn deviation_bps(quote_out: u64, cg_expected_out: u64) -> u16 {
    if cg_expected_out == 0 {
        return 10_000;
    }
    let diff = quote_out.abs_diff(cg_expected_out) as u128;
    let bps = diff * 10_000 / cg_expected_out as u128;
    bps.min(10_000) as u16
}
