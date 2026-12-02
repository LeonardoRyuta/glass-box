use anchor_lang::prelude::*;

#[error_code]
pub enum GlassBoxError {
    #[msg("Receipt payload is malformed")]
    BadPayload,
    #[msg("Receipt is for a different vault")]
    WrongVault,
    #[msg("Receipt is not signed by the vault's registered agent")]
    WrongAgent,
    #[msg("Receipt nonce must be exactly one more than the last accepted nonce")]
    BadNonce,
    #[msg("Receipt timestamp is too far from the cluster clock")]
    StaleReceipt,
    #[msg("Agent attestation has expired; re-register the enclave key")]
    AttestationExpired,
    #[msg("Policy values are out of range")]
    BadPolicy,
    #[msg("Attested signer account is not valid for this agent")]
    BadAttestation,
    #[msg("Too many allowed mints")]
    TooManyMints,
}

/// Why a trade was blocked. Values match `BlockReason` in packages/shared/src/policy.ts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum BlockReason {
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
