//! ORBIT GUARD — on-chain policy anchor + decision audit log (Soroban).
//!
//! The contract is the tamper-evident anchor for an off-chain guard agent:
//!
//! * The **admin** publishes the spending policy (`set_policy`): per-transaction
//!   and daily limits plus a hash of the full off-chain policy document. Every
//!   update bumps `version`, so anyone can tell which policy was in force.
//! * The admin can flip a **kill switch** (`set_kill_switch`). While it is on,
//!   the contract refuses to record any `allowed = true` decision, so a
//!   compromised or misbehaving agent cannot create an on-chain record that
//!   claims a payment was approved.
//! * The **agent** records every guard decision (`record_decision`), allowed or
//!   denied, with a hash of the off-chain audit entry. Each record gets a
//!   monotonically increasing sequence number, updates aggregate statistics,
//!   stores the latest audit hash, and emits a `DecisionRecorded` event.
//!
//! Amounts are `i128` in the smallest unit of whatever asset the off-chain
//! policy denominates (e.g. stroops for XLM); the contract only aggregates
//! them, it does not move funds.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
};

/// Instance-storage TTL extension applied on every write
/// (threshold, extend_to) in ledgers. ~100k ledgers is roughly 6 days.
const TTL_THRESHOLD: u32 = 50_000;
const TTL_EXTEND_TO: u32 = 100_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// An `allowed = true` decision was submitted while the kill switch is on.
    KillSwitchOn = 1,
    /// A policy limit was zero or negative.
    InvalidLimit = 2,
    /// A decision amount was negative, or aggregating it would overflow.
    InvalidAmount = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Maximum amount allowed for a single transaction.
    pub per_tx_limit: i128,
    /// Maximum total amount allowed per day.
    pub daily_limit: i128,
    /// Hash of the full off-chain policy document this anchor refers to.
    pub policy_hash: BytesN<32>,
    /// Starts at 0 (no policy published yet); +1 on every `set_policy`.
    pub version: u32,
    /// While true, `allowed = true` decisions are rejected.
    pub kill_switch: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stats {
    /// Total decisions recorded (allowed + denied).
    pub total: u64,
    /// Decisions recorded with `allowed = true`.
    pub allowed: u64,
    /// Decisions recorded with `allowed = false`.
    pub denied: u64,
    /// Sum of `amount` over allowed decisions only.
    pub total_allowed_amount: i128,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Policy,
    Stats,
    LastAuditHash,
}

/// Emitted on every successful `set_policy`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    #[topic]
    pub version: u32,
    pub per_tx_limit: i128,
    pub daily_limit: i128,
    pub policy_hash: BytesN<32>,
}

/// Emitted on every successful `set_kill_switch`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KillSwitchChanged {
    pub on: bool,
}

/// Emitted on every successful `record_decision`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DecisionRecorded {
    #[topic]
    pub agent: Address,
    #[topic]
    pub destination: Address,
    pub sequence: u64,
    pub amount: i128,
    pub allowed: bool,
    pub reason_code: u32,
    pub audit_hash: BytesN<32>,
}

#[contract]
pub struct OrbitGuard;

#[contractimpl]
impl OrbitGuard {
    /// Initialize with `admin` as the only address allowed to publish policy
    /// and flip the kill switch. Policy starts empty (version 0, limits 0,
    /// kill switch off); stats start at zero.
    pub fn __constructor(env: Env, admin: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(
            &DataKey::Policy,
            &Policy {
                per_tx_limit: 0,
                daily_limit: 0,
                policy_hash: BytesN::from_array(&env, &[0u8; 32]),
                version: 0,
                kill_switch: false,
            },
        );
        storage.set(
            &DataKey::Stats,
            &Stats {
                total: 0,
                allowed: 0,
                denied: 0,
                total_allowed_amount: 0,
            },
        );
        storage.set(
            &DataKey::LastAuditHash,
            &BytesN::from_array(&env, &[0u8; 32]),
        );
        storage.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Publish a new policy (admin only). Bumps `version` by 1 and returns
    /// the new version. The kill-switch state is preserved.
    pub fn set_policy(
        env: Env,
        per_tx_limit: i128,
        daily_limit: i128,
        policy_hash: BytesN<32>,
    ) -> Result<u32, Error> {
        Self::require_admin(&env);
        if per_tx_limit <= 0 || daily_limit <= 0 {
            return Err(Error::InvalidLimit);
        }
        let mut policy = Self::get_policy(env.clone());
        policy.per_tx_limit = per_tx_limit;
        policy.daily_limit = daily_limit;
        policy.policy_hash = policy_hash;
        policy.version += 1;

        let storage = env.storage().instance();
        storage.set(&DataKey::Policy, &policy);
        storage.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        PolicyUpdated {
            version: policy.version,
            per_tx_limit: policy.per_tx_limit,
            daily_limit: policy.daily_limit,
            policy_hash: policy.policy_hash,
        }
        .publish(&env);

        Ok(policy.version)
    }

    /// Turn the kill switch on or off (admin only). While on, recording an
    /// `allowed = true` decision fails with `Error::KillSwitchOn`; denied
    /// decisions can still be recorded for the audit trail.
    pub fn set_kill_switch(env: Env, on: bool) {
        Self::require_admin(&env);
        let mut policy = Self::get_policy(env.clone());
        policy.kill_switch = on;

        let storage = env.storage().instance();
        storage.set(&DataKey::Policy, &policy);
        storage.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        KillSwitchChanged { on }.publish(&env);
    }

    /// Record one guard decision. `agent` must authorize the call, so a
    /// decision can only be attributed to the agent that signed it.
    ///
    /// Returns the decision's sequence number (starting at 1). Updates the
    /// aggregate stats, stores `audit_hash` as the latest audit hash, and
    /// emits a `DecisionRecorded` event.
    ///
    /// Fails with `Error::KillSwitchOn` if `allowed` is true while the kill
    /// switch is on, and with `Error::InvalidAmount` for a negative amount
    /// (or an allowed amount that would overflow the running total).
    #[allow(clippy::too_many_arguments)]
    pub fn record_decision(
        env: Env,
        agent: Address,
        destination: Address,
        amount: i128,
        allowed: bool,
        reason_code: u32,
        audit_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        agent.require_auth();
        if amount < 0 {
            return Err(Error::InvalidAmount);
        }
        let policy = Self::get_policy(env.clone());
        if policy.kill_switch && allowed {
            return Err(Error::KillSwitchOn);
        }

        let mut stats = Self::get_stats(env.clone());
        stats.total += 1;
        if allowed {
            stats.allowed += 1;
            stats.total_allowed_amount = stats
                .total_allowed_amount
                .checked_add(amount)
                .ok_or(Error::InvalidAmount)?;
        } else {
            stats.denied += 1;
        }
        let sequence = stats.total;

        let storage = env.storage().instance();
        storage.set(&DataKey::Stats, &stats);
        storage.set(&DataKey::LastAuditHash, &audit_hash);
        storage.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        DecisionRecorded {
            agent,
            destination,
            sequence,
            amount,
            allowed,
            reason_code,
            audit_hash,
        }
        .publish(&env);

        Ok(sequence)
    }

    /// Current policy (limits, hash, version, kill-switch state).
    pub fn get_policy(env: Env) -> Policy {
        env.storage()
            .instance()
            .get(&DataKey::Policy)
            .expect("policy not initialized")
    }

    /// Aggregate decision statistics.
    pub fn get_stats(env: Env) -> Stats {
        env.storage()
            .instance()
            .get(&DataKey::Stats)
            .expect("stats not initialized")
    }

    /// Audit hash of the most recently recorded decision
    /// (all-zero before the first decision).
    pub fn get_last_audit_hash(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&DataKey::LastAuditHash)
            .expect("last audit hash not initialized")
    }

    /// The admin address set at construction.
    pub fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("admin not initialized")
    }

    fn require_admin(env: &Env) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("admin not initialized");
        admin.require_auth();
    }
}

#[cfg(test)]
mod test;
