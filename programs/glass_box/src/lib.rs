//! Glass Box policy vault.
//!
//! An AI agent (ideally running in a TEE) submits one signed decision receipt per tick.
//! The program enforces the owner's hard limits onchain, paper-fills allowed trades at
//! the quoted price, and records every decision (Executed, Blocked or Hold) as a
//! Receipt account that commits to the Merkle root of the raw CoinGecko / Jupiter
//! responses the decision was based on. Anyone can re-verify that evidence offchain.

pub mod attestation;
pub mod errors;
pub mod policy;
pub mod receipt;
pub mod state;

use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;

use crate::attestation::{read_attested_signer, PLATFORM_INTEL_TDX};
use crate::errors::{BlockReason, GlassBoxError};
use crate::policy::{check_policy, validate_policy, Counters, DAY_SECS};
use crate::receipt::{deviation_bps, Payload, ACTION_HOLD};
use crate::state::*;

declare_id!("61xdoojG28su3xncLzP3RqfaemtCEiYH3wN1FGnxPjo8");

pub const VAULT_SEED: &[u8] = b"vault";
pub const RECEIPT_SEED: &[u8] = b"receipt";

#[program]
pub mod glass_box {
    use super::*;

    pub fn create_vault(ctx: Context<CreateVault>, vault_id: u64, policy: Policy) -> Result<()> {
        require!(validate_policy(&policy), GlassBoxError::BadPolicy);
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        v.owner = ctx.accounts.owner.key();
        v.vault_id = vault_id;
        v.agent = Pubkey::default();
        v.attestation = Attestation {
            mode: AttestationMode::Dev,
            tee_type: 0,
            measurement: [0; 48],
            quote_hash: [0; 32],
            verifier: Pubkey::default(),
            expires_at: 0,
        };
        v.policy = policy;
        v.paused = false;
        v.nonce = 0;
        v.day_start = now;
        v.spent_today_usd_micros = 0;
        v.executed = 0;
        v.blocked = 0;
        v.holds = 0;
        v.holdings = [Holding::default(); MAX_HOLDINGS];
        v.created_at = now;
        v.bump = ctx.bumps.vault;
        emit!(VaultCreated { vault: v.key(), owner: v.owner, vault_id });
        Ok(())
    }

    pub fn set_policy(ctx: Context<OwnerOnly>, policy: Policy) -> Result<()> {
        require!(validate_policy(&policy), GlassBoxError::BadPolicy);
        let v = &mut ctx.accounts.vault;
        v.policy = policy;
        emit!(PolicyUpdated { vault: v.key() });
        Ok(())
    }

    pub fn set_paused(ctx: Context<OwnerOnly>, paused: bool) -> Result<()> {
        ctx.accounts.vault.paused = paused;
        emit!(PauseChanged { vault: ctx.accounts.vault.key(), paused });
        Ok(())
    }

    /// Credits paper balance to the vault (the demo vault trades paper USDC).
    pub fn fund_paper(ctx: Context<OwnerOnly>, mint: Pubkey, amount: u64) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(v.credit(&mint, amount), GlassBoxError::BadPolicy);
        emit!(PaperFunded { vault: v.key(), mint, amount });
        Ok(())
    }

    /// Admits a development key. Receipts are still policy-checked, but carry no TEE claim.
    pub fn register_agent_dev(ctx: Context<RegisterAgent>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.agent = ctx.accounts.agent.key();
        v.attestation = Attestation {
            mode: AttestationMode::Dev,
            tee_type: 0,
            measurement: [0; 48],
            quote_hash: [0; 32],
            verifier: Pubkey::default(),
            expires_at: 0,
        };
        v.nonce = v.receipts_recorded();
        emit!(AgentRegistered { vault: v.key(), agent: v.agent, mode: 0, measurement: [0; 48] });
        Ok(())
    }

    /// The owner vouches for an enclave key and publishes the hash of its TEE quote.
    /// Anyone can fetch the quote, check its hash, verify it with Intel's collateral and
    /// confirm the key is bound into report_data.
    pub fn register_agent_quote(
        ctx: Context<RegisterAgent>,
        tee_type: u8,
        measurement: [u8; 48],
        quote_hash: [u8; 32],
        expires_at: i64,
    ) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.agent = ctx.accounts.agent.key();
        v.attestation = Attestation {
            mode: AttestationMode::OwnerRegistered,
            tee_type,
            measurement,
            quote_hash,
            verifier: Pubkey::default(),
            expires_at,
        };
        v.nonce = v.receipts_recorded();
        emit!(AgentRegistered { vault: v.key(), agent: v.agent, mode: 1, measurement });
        Ok(())
    }

    /// Admits the key named in an attested-signer record written by a TEE verifier program
    /// (Solana Confidential Compute). The owner pins the verifier program and the measurement.
    pub fn register_agent_attested(
        ctx: Context<RegisterAgentAttested>,
        verifier: Pubkey,
        measurement: [u8; 48],
    ) -> Result<()> {
        let clock = Clock::get()?;
        let rec = read_attested_signer(
            &ctx.accounts.attested_signer.to_account_info(),
            &verifier,
            PLATFORM_INTEL_TDX,
            &measurement,
            &clock,
        )?;
        require_keys_eq!(rec.signer, ctx.accounts.agent.key(), GlassBoxError::BadAttestation);
        let v = &mut ctx.accounts.vault;
        v.agent = rec.signer;
        v.attestation = Attestation {
            mode: AttestationMode::VerifierAttested,
            tee_type: rec.platform,
            measurement: rec.measurement,
            quote_hash: [0; 32],
            verifier,
            expires_at: rec.expires_unix,
        };
        v.nonce = v.receipts_recorded();
        emit!(AgentRegistered { vault: v.key(), agent: v.agent, mode: 2, measurement });
        Ok(())
    }

    /// The agent submits one signed decision. Never fails on a policy violation: the
    /// decision is recorded as Blocked with the reason, so refusals are public too.
    pub fn submit_receipt(ctx: Context<SubmitReceipt>, nonce: u64, payload: Vec<u8>) -> Result<()> {
        let clock = Clock::get()?;
        let p = Payload::decode(&payload)?;
        let vault_key = ctx.accounts.vault.key();
        let v = &mut ctx.accounts.vault;

        require_keys_eq!(p.vault, vault_key, GlassBoxError::WrongVault);
        require_keys_eq!(p.agent, v.agent, GlassBoxError::WrongAgent);
        require_keys_eq!(ctx.accounts.agent.key(), v.agent, GlassBoxError::WrongAgent);
        require!(p.nonce == nonce && nonce == v.nonce + 1, GlassBoxError::BadNonce);
        let age = clock.unix_timestamp.abs_diff(p.timestamp);
        require!(age <= v.policy.max_receipt_age_secs as u64, GlassBoxError::StaleReceipt);
        if v.attestation.expires_at != 0 {
            require!(clock.unix_timestamp < v.attestation.expires_at, GlassBoxError::AttestationExpired);
        }
        if p.action != ACTION_HOLD {
            let base = v.policy.base_mint;
            require!(p.input_mint != p.output_mint, GlassBoxError::BadPayload);
            require!(p.input_mint == base || p.output_mint == base, GlassBoxError::BadPayload);
        }

        let counters = Counters {
            paused: v.paused,
            day_start: v.day_start,
            spent_today_usd_micros: v.spent_today_usd_micros,
        };
        let reason = check_policy(
            &v.policy,
            &p,
            &counters,
            v.balance_of(&p.input_mint),
            v.has_slot_for(&p.output_mint),
        );

        let status = if p.action == ACTION_HOLD {
            v.holds += 1;
            ReceiptStatus::Hold
        } else if reason != BlockReason::None {
            v.blocked += 1;
            ReceiptStatus::Blocked
        } else {
            if p.timestamp.saturating_sub(v.day_start) >= DAY_SECS {
                v.day_start = p.timestamp;
                v.spent_today_usd_micros = 0;
            }
            v.spent_today_usd_micros = v.spent_today_usd_micros.saturating_add(p.notional_usd_micros);
            // Paper fill at the quoted amount.
            v.debit(&p.input_mint, p.amount_in);
            let credited = v.credit(&p.output_mint, p.quote_out);
            require!(credited, GlassBoxError::BadPayload);
            v.executed += 1;
            ReceiptStatus::Executed
        };
        v.nonce = nonce;

        let r = &mut ctx.accounts.receipt;
        r.vault = vault_key;
        r.agent = p.agent;
        r.nonce = nonce;
        r.timestamp = p.timestamp;
        r.slot = clock.slot;
        r.status = status;
        r.block_reason = reason as u8;
        r.input_mint = p.input_mint;
        r.output_mint = p.output_mint;
        r.amount_in = p.amount_in;
        r.quote_out = p.quote_out;
        r.cg_expected_out = p.cg_expected_out;
        r.notional_usd_micros = p.notional_usd_micros;
        r.deviation_bps = deviation_bps(p.quote_out, p.cg_expected_out);
        r.attestation_mode = v.attestation.mode;
        r.payload_hash = hash(&payload).to_bytes();
        r.evidence_root = p.evidence_root;
        r.rationale_hash = p.rationale_hash;
        r.model_hash = p.model_hash;
        r.bump = ctx.bumps.receipt;

        emit!(ReceiptRecorded {
            vault: vault_key,
            receipt: r.key(),
            nonce,
            status: status as u8,
            block_reason: reason as u8,
            evidence_root: p.evidence_root,
        });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(vault_id: u64)]
pub struct CreateVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, owner.key().as_ref(), &vault_id.to_le_bytes()],
        bump
    )]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct RegisterAgent<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub vault: Account<'info, Vault>,
    /// The agent signs too, proving it holds the key being admitted.
    pub agent: Signer<'info>,
}

#[derive(Accounts)]
pub struct RegisterAgentAttested<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub vault: Account<'info, Vault>,
    pub agent: Signer<'info>,
    /// CHECK: validated in `read_attested_signer` (owner, discriminator, PDA, platform, measurement, expiry).
    pub attested_signer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct SubmitReceipt<'info> {
    #[account(mut)]
    pub agent: Signer<'info>,
    #[account(mut)]
    pub vault: Account<'info, Vault>,
    #[account(
        init,
        payer = agent,
        space = 8 + Receipt::INIT_SPACE,
        seeds = [RECEIPT_SEED, vault.key().as_ref(), &nonce.to_le_bytes()],
        bump
    )]
    pub receipt: Account<'info, Receipt>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct VaultCreated {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub vault_id: u64,
}

#[event]
pub struct PolicyUpdated {
    pub vault: Pubkey,
}

#[event]
pub struct PauseChanged {
    pub vault: Pubkey,
    pub paused: bool,
}

#[event]
pub struct PaperFunded {
    pub vault: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
}

#[event]
pub struct AgentRegistered {
    pub vault: Pubkey,
    pub agent: Pubkey,
    pub mode: u8,
    pub measurement: [u8; 48],
}

#[event]
pub struct ReceiptRecorded {
    pub vault: Pubkey,
    pub receipt: Pubkey,
    pub nonce: u64,
    pub status: u8,
    pub block_reason: u8,
    pub evidence_root: [u8; 32],
}
