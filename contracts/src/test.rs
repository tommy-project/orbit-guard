use super::*;
use soroban_sdk::testutils::Address as _;

fn setup() -> (Env, Address, OrbitGuardClient<'static>) {
    let env = Env::default();
    let admin = Address::generate(&env);
    let contract_id = env.register(OrbitGuard, (admin.clone(),));
    let client = OrbitGuardClient::new(&env, &contract_id);
    (env, admin, client)
}

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

#[test]
fn constructor_initializes_empty_policy_and_stats() {
    let (env, admin, client) = setup();

    assert_eq!(client.get_admin(), admin);
    let policy = client.get_policy();
    assert_eq!(policy.version, 0);
    assert_eq!(policy.per_tx_limit, 0);
    assert_eq!(policy.daily_limit, 0);
    assert_eq!(policy.policy_hash, hash(&env, 0));
    assert!(!policy.kill_switch);

    let stats = client.get_stats();
    assert_eq!(stats.total, 0);
    assert_eq!(stats.allowed, 0);
    assert_eq!(stats.denied, 0);
    assert_eq!(stats.total_allowed_amount, 0);
    assert_eq!(client.get_last_audit_hash(), hash(&env, 0));
}

#[test]
fn set_policy_updates_fields_and_bumps_version() {
    let (env, _admin, client) = setup();
    env.mock_all_auths();

    let version = client.set_policy(&1_000, &5_000, &hash(&env, 1));
    assert_eq!(version, 1);
    let policy = client.get_policy();
    assert_eq!(policy.per_tx_limit, 1_000);
    assert_eq!(policy.daily_limit, 5_000);
    assert_eq!(policy.policy_hash, hash(&env, 1));
    assert_eq!(policy.version, 1);
    assert!(!policy.kill_switch);

    // Kill switch state survives a policy update.
    client.set_kill_switch(&true);
    let version = client.set_policy(&2_000, &9_000, &hash(&env, 2));
    assert_eq!(version, 2);
    let policy = client.get_policy();
    assert_eq!(policy.per_tx_limit, 2_000);
    assert_eq!(policy.daily_limit, 9_000);
    assert_eq!(policy.policy_hash, hash(&env, 2));
    assert_eq!(policy.version, 2);
    assert!(policy.kill_switch);
}

#[test]
fn set_policy_rejects_non_positive_limits() {
    let (env, _admin, client) = setup();
    env.mock_all_auths();

    assert_eq!(
        client.try_set_policy(&0, &5_000, &hash(&env, 1)),
        Err(Ok(Error::InvalidLimit))
    );
    assert_eq!(
        client.try_set_policy(&1_000, &-1, &hash(&env, 1)),
        Err(Ok(Error::InvalidLimit))
    );
    // Failed updates do not bump the version.
    assert_eq!(client.get_policy().version, 0);
}

#[test]
fn record_decision_tracks_stats_sequence_and_last_hash() {
    let (env, _admin, client) = setup();
    env.mock_all_auths();
    let agent = Address::generate(&env);
    let destination = Address::generate(&env);
    client.set_policy(&1_000, &5_000, &hash(&env, 1));

    let seq = client.record_decision(&agent, &destination, &500, &true, &0, &hash(&env, 10));
    assert_eq!(seq, 1);
    let seq = client.record_decision(&agent, &destination, &700, &false, &3, &hash(&env, 11));
    assert_eq!(seq, 2);
    let seq = client.record_decision(&agent, &destination, &250, &true, &0, &hash(&env, 12));
    assert_eq!(seq, 3);

    let stats = client.get_stats();
    assert_eq!(stats.total, 3);
    assert_eq!(stats.allowed, 2);
    assert_eq!(stats.denied, 1);
    // Denied amount (700) is not counted in the allowed total.
    assert_eq!(stats.total_allowed_amount, 750);
    assert_eq!(client.get_last_audit_hash(), hash(&env, 12));
}

#[test]
fn record_decision_rejects_negative_amount() {
    let (env, _admin, client) = setup();
    env.mock_all_auths();
    let agent = Address::generate(&env);
    let destination = Address::generate(&env);

    assert_eq!(
        client.try_record_decision(&agent, &destination, &-5, &true, &0, &hash(&env, 10)),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(client.get_stats().total, 0);
}

#[test]
fn kill_switch_rejects_allowed_but_records_denied() {
    let (env, _admin, client) = setup();
    env.mock_all_auths();
    let agent = Address::generate(&env);
    let destination = Address::generate(&env);
    client.set_policy(&1_000, &5_000, &hash(&env, 1));
    client.set_kill_switch(&true);
    assert!(client.get_policy().kill_switch);

    // Allowed decisions are refused while the kill switch is on...
    assert_eq!(
        client.try_record_decision(&agent, &destination, &100, &true, &0, &hash(&env, 10)),
        Err(Ok(Error::KillSwitchOn))
    );
    // ...and leave no trace in the stats.
    assert_eq!(client.get_stats().total, 0);

    // Denied decisions are still recorded for the audit trail.
    let seq = client.record_decision(&agent, &destination, &100, &false, &9, &hash(&env, 11));
    assert_eq!(seq, 1);
    let stats = client.get_stats();
    assert_eq!(stats.total, 1);
    assert_eq!(stats.allowed, 0);
    assert_eq!(stats.denied, 1);
    assert_eq!(stats.total_allowed_amount, 0);

    // Turning the switch off re-enables allowed decisions.
    client.set_kill_switch(&false);
    let seq = client.record_decision(&agent, &destination, &100, &true, &0, &hash(&env, 12));
    assert_eq!(seq, 2);
    assert_eq!(client.get_stats().allowed, 1);
}

#[test]
fn admin_functions_require_admin_auth() {
    let (env, _admin, client) = setup();
    // No mock_all_auths: calls that need the admin's signature must fail.
    assert!(client.try_set_policy(&1_000, &5_000, &hash(&env, 1)).is_err());
    assert!(client.try_set_kill_switch(&true).is_err());
    assert_eq!(client.get_policy().version, 0);
    assert!(!client.get_policy().kill_switch);
}

#[test]
fn record_decision_requires_agent_auth() {
    let (env, _admin, client) = setup();
    let agent = Address::generate(&env);
    let destination = Address::generate(&env);
    // No mock_all_auths: the agent must sign its own decision record.
    assert!(client
        .try_record_decision(&agent, &destination, &100, &true, &0, &hash(&env, 10))
        .is_err());
    assert_eq!(client.get_stats().total, 0);
}
