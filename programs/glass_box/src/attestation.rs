use anchor_lang::prelude::*;

use crate::errors::GlassBoxError;

/// Reader for the `AttestedSignerAccountV2` record written by a Solana Confidential
/// Compute verifier program after it verifies a TEE quote. Offsets are taken from
/// `solana-confidential-compute-cpi` (lib.rs, `assert_attestation_signer_inner`).
pub const ATTESTED_SIGNER_DISCRIMINATOR: [u8; 8] = [43, 255, 114, 40, 233, 28, 127, 238];
pub const ATTESTED_SIGNER_SEED: &[u8] = b"attested_signer_v2";
pub const ATTESTED_SIGNER_ACCOUNT_SIZE: usize = 154;
const SIGNER_OFFSET: usize = 8;
const PLATFORM_OFFSET: usize = 40;
const MEASUREMENT_OFFSET: usize = 41;
const EXPIRES_SLOT_OFFSET: usize = 137;
const BUMP_OFFSET: usize = 145;
const EXPIRES_UNIX_OFFSET: usize = 146;

/// Intel TDX platform tag in the attested record.
pub const PLATFORM_INTEL_TDX: u8 = 5;

pub struct AttestedSigner {
    pub signer: Pubkey,
    pub platform: u8,
    pub measurement: [u8; 48],
    pub expires_slot: u64,
    pub expires_unix: i64,
}

/// Parses and validates an attested-signer record:
/// owned by `verifier`, right discriminator, PDA of [seed, signer] under `verifier`,
/// expected platform, pinned measurement, not expired.
pub fn read_attested_signer(
    record: &AccountInfo,
    verifier: &Pubkey,
    expected_platform: u8,
    expected_measurement: &[u8; 48],
    clock: &Clock,
) -> Result<AttestedSigner> {
    require_keys_eq!(*record.owner, *verifier, GlassBoxError::BadAttestation);
    let data = record.try_borrow_data()?;
    require!(data.len() >= ATTESTED_SIGNER_ACCOUNT_SIZE, GlassBoxError::BadAttestation);
    require!(data[0..8] == ATTESTED_SIGNER_DISCRIMINATOR, GlassBoxError::BadAttestation);

    let signer = Pubkey::new_from_array(data[SIGNER_OFFSET..SIGNER_OFFSET + 32].try_into().unwrap());
    let platform = data[PLATFORM_OFFSET];
    let mut measurement = [0u8; 48];
    measurement.copy_from_slice(&data[MEASUREMENT_OFFSET..MEASUREMENT_OFFSET + 48]);
    let expires_slot = u64::from_le_bytes(data[EXPIRES_SLOT_OFFSET..EXPIRES_SLOT_OFFSET + 8].try_into().unwrap());
    let bump = data[BUMP_OFFSET];
    let expires_unix = i64::from_le_bytes(data[EXPIRES_UNIX_OFFSET..EXPIRES_UNIX_OFFSET + 8].try_into().unwrap());

    let expected = Pubkey::create_program_address(&[ATTESTED_SIGNER_SEED, signer.as_ref(), &[bump]], verifier)
        .map_err(|_| error!(GlassBoxError::BadAttestation))?;
    require_keys_eq!(*record.key, expected, GlassBoxError::BadAttestation);
    require!(platform == expected_platform, GlassBoxError::BadAttestation);
    require!(measurement == *expected_measurement, GlassBoxError::BadAttestation);
    require!(expires_slot != 0 && clock.slot <= expires_slot, GlassBoxError::AttestationExpired);
    require!(clock.unix_timestamp < expires_unix, GlassBoxError::AttestationExpired);

    Ok(AttestedSigner { signer, platform, measurement, expires_slot, expires_unix })
}
