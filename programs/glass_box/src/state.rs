use anchor_lang::prelude::*;

pub const MAX_HOLDINGS: usize = 8;
pub const MAX_ALLOWED: usize = 8;

/// Vault policy. Mirrors `Policy` in packages/shared/src/policy.ts.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, InitSpace)]
pub struct Policy {
    /// The "cash" mint (USDC). Buys spend it, sells return to it.
    pub base_mint: Pubkey,
    pub max_trade_usd_micros: u64,
    pub daily_limit_usd_micros: u64,
    pub max_deviation_bps: u16,
    pub max_slippage_bps: u16,
    pub min_gt_score_x100: u16,
    pub max_top10_bps: u16,
    pub min_liquidity_usd: u64,
    pub require_renounced: bool,
    pub max_receipt_age_secs: u32,
    pub allowed_count: u8,
    pub allowed_mints: [Pubkey; MAX_ALLOWED],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, InitSpace)]
pub struct Holding {
    pub mint: Pubkey,
    pub amount: u64,
}

/// How the agent key was admitted.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum AttestationMode {
    /// Local development key. No TEE claim at all.
    Dev,
    /// Owner registered the key together with a TEE quote hash that anyone can verify offchain.
    OwnerRegistered,
    /// Key admitted by reading an attested-signer account written by a TEE verifier program
    /// (Solana Confidential Compute), with the measurement pinned by the owner.
    VerifierAttested,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, InitSpace)]
pub struct Attestation {
    pub mode: AttestationMode,
    /// 5 = Intel TDX (matches Solana Confidential Compute enclave_type), 0 = none.
    pub tee_type: u8,
    pub measurement: [u8; 48],
    /// sha256 of the raw TEE quote published by the agent.
    pub quote_hash: [u8; 32],
    /// Program that wrote the attested-signer account (VerifierAttested only).
    pub verifier: Pubkey,
    /// 0 = never expires.
    pub expires_at: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub vault_id: u64,
    pub agent: Pubkey,
    pub attestation: Attestation,
    pub policy: Policy,
    pub paused: bool,
    /// Nonce of the last accepted receipt. The next receipt must carry nonce + 1.
    pub nonce: u64,
    pub day_start: i64,
    pub spent_today_usd_micros: u64,
    pub executed: u64,
    pub blocked: u64,
    pub holds: u64,
    pub holdings: [Holding; MAX_HOLDINGS],
    pub created_at: i64,
    pub bump: u8,
}

impl Vault {
    /// Receipts written so far. Every submit_receipt increments exactly one counter, so this is
    /// the vault's receipt sequence. Registering a new agent continues from here: receipt accounts
    /// are addressed by (vault, nonce), so restarting the count would collide with existing receipts.
    pub fn receipts_recorded(&self) -> u64 {
        self.executed + self.blocked + self.holds
    }

    pub fn balance_of(&self, mint: &Pubkey) -> u64 {
        self.holdings.iter().find(|h| h.mint == *mint && h.amount > 0).map(|h| h.amount).unwrap_or(0)
    }

    /// Returns false when there is no free slot for a new mint.
    pub fn credit(&mut self, mint: &Pubkey, amount: u64) -> bool {
        if let Some(h) = self.holdings.iter_mut().find(|h| h.mint == *mint && h.amount > 0) {
            h.amount = h.amount.saturating_add(amount);
            return true;
        }
        if let Some(h) = self.holdings.iter_mut().find(|h| h.amount == 0) {
            h.mint = *mint;
            h.amount = amount;
            return true;
        }
        false
    }

    pub fn debit(&mut self, mint: &Pubkey, amount: u64) {
        if let Some(h) = self.holdings.iter_mut().find(|h| h.mint == *mint && h.amount > 0) {
            h.amount = h.amount.saturating_sub(amount);
            if h.amount == 0 {
                h.mint = Pubkey::default();
            }
        }
    }

    pub fn has_slot_for(&self, mint: &Pubkey) -> bool {
        self.holdings.iter().any(|h| (h.mint == *mint && h.amount > 0) || h.amount == 0)
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum ReceiptStatus {
    Hold,
    Executed,
    Blocked,
}

/// One accepted decision receipt. Seeds: ["receipt", vault, nonce_le].
#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub vault: Pubkey,
    pub agent: Pubkey,
    pub nonce: u64,
    pub timestamp: i64,
    pub slot: u64,
    pub status: ReceiptStatus,
    /// `BlockReason` as u8 (0 = none).
    pub block_reason: u8,
    pub input_mint: Pubkey,
    pub output_mint: Pubkey,
    pub amount_in: u64,
    pub quote_out: u64,
    pub cg_expected_out: u64,
    pub notional_usd_micros: u64,
    pub deviation_bps: u16,
    pub attestation_mode: AttestationMode,
    /// sha256 of the exact 295-byte signed payload.
    pub payload_hash: [u8; 32],
    pub evidence_root: [u8; 32],
    pub rationale_hash: [u8; 32],
    pub model_hash: [u8; 32],
    pub bump: u8,
}

#[cfg(test)]
mod golden {
    //! Writes borsh fixtures that packages/shared/test/accounts.test.ts decodes,
    //! so the TS layout can never silently drift from the program.
    use super::*;
    use anchor_lang::{AccountSerialize, Discriminator};

    fn k(b: u8) -> Pubkey {
        Pubkey::new_from_array([b; 32])
    }

    #[test]
    fn write_fixtures() {
        let mut allowed = [Pubkey::default(); MAX_ALLOWED];
        allowed[0] = k(9);
        let mut holdings = [Holding::default(); MAX_HOLDINGS];
        holdings[0] = Holding { mint: k(7), amount: 75_000_000 };
        holdings[1] = Holding { mint: k(9), amount: 106_526_093 };
        let v = Vault {
            owner: k(1),
            vault_id: 42,
            agent: k(2),
            attestation: Attestation {
                mode: AttestationMode::OwnerRegistered,
                tee_type: 5,
                measurement: [0xab; 48],
                quote_hash: [0xcd; 32],
                verifier: k(3),
                expires_at: 1_900_000_000,
            },
            policy: Policy {
                base_mint: k(7),
                max_trade_usd_micros: 50_000_000,
                daily_limit_usd_micros: 200_000_000,
                max_deviation_bps: 150,
                max_slippage_bps: 100,
                min_gt_score_x100: 6_000,
                max_top10_bps: 6_000,
                min_liquidity_usd: 250_000,
                require_renounced: true,
                max_receipt_age_secs: 120,
                allowed_count: 1,
                allowed_mints: allowed,
            },
            paused: false,
            nonce: 3,
            day_start: 1_764_633_600,
            spent_today_usd_micros: 25_000_000,
            executed: 1,
            blocked: 1,
            holds: 1,
            holdings,
            created_at: 1_764_633_000,
            bump: 254,
        };
        let r = Receipt {
            vault: k(4),
            agent: k(2),
            nonce: 3,
            timestamp: 1_764_640_000,
            slot: 123_456,
            status: ReceiptStatus::Blocked,
            block_reason: 5,
            input_mint: k(7),
            output_mint: k(9),
            amount_in: 25_000_000,
            quote_out: 106_526_093,
            cg_expected_out: 106_300_000,
            notional_usd_micros: 25_000_000,
            deviation_bps: 21,
            attestation_mode: AttestationMode::OwnerRegistered,
            payload_hash: [1; 32],
            evidence_root: [2; 32],
            rationale_hash: [3; 32],
            model_hash: [4; 32],
            bump: 253,
        };
        let mut vb = Vec::new();
        v.try_serialize(&mut vb).unwrap();
        let mut rb = Vec::new();
        r.try_serialize(&mut rb).unwrap();
        assert_eq!(vb.len(), 8 + Vault::INIT_SPACE);
        assert_eq!(rb.len(), 8 + Receipt::INIT_SPACE);
        assert_eq!(&vb[..8], Vault::DISCRIMINATOR);
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        let out = format!(
            "{{\"vault\":\"{}\",\"receipt\":\"{}\",\"vaultSize\":{},\"receiptSize\":{}}}\n",
            hex(&vb),
            hex(&rb),
            vb.len(),
            rb.len()
        );
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/shared/test/fixtures/accounts.json");
        std::fs::create_dir_all(std::path::Path::new(path).parent().unwrap()).unwrap();
        std::fs::write(path, out).unwrap();
    }
}
