# ORBIT GUARD contract (Soroban)

On-chain policy anchor + decision audit log for ORBIT GUARD. The admin
publishes the spending policy (per-transaction / daily limits + hash of the
full off-chain policy) and can flip a kill switch; the agent records every
guard decision (allowed or denied) with an audit hash. While the kill switch
is on, recording an `allowed = true` decision is rejected on-chain.

The contract does not move funds; amounts are `i128` in the smallest unit of
the denominated asset (stroops for XLM: 1 XLM = 10,000,000 stroops).

## Functions

| Function | Auth | Description |
|---|---|---|
| `__constructor(admin)` | deployer | Sets admin, empty policy (version 0), zero stats. |
| `set_policy(per_tx_limit, daily_limit, policy_hash) -> u32` | admin | Publishes policy, bumps and returns `version`. Limits must be > 0. Emits `PolicyUpdated`. |
| `set_kill_switch(on)` | admin | Toggles the kill switch. Emits `KillSwitchChanged`. |
| `record_decision(agent, destination, amount, allowed, reason_code, audit_hash) -> u64` | agent | Records a decision, returns its sequence number (from 1), updates stats + last audit hash, emits `DecisionRecorded`. Fails with `KillSwitchOn` if `allowed` while the kill switch is on; `InvalidAmount` for a negative amount. |
| `get_policy() -> Policy` | none | Limits, policy hash, version, kill-switch state. |
| `get_stats() -> Stats` | none | `total`, `allowed`, `denied`, `total_allowed_amount`. |
| `get_last_audit_hash() -> BytesN<32>` | none | Audit hash of the latest decision (zero before the first). |
| `get_admin() -> Address` | none | Admin set at construction. |

Reason codes are defined by the off-chain app (examples used on testnet:
`0` = within policy, `1` = over per-transaction limit).

## Toolchain

- `soroban-sdk =30.0.0` (pinned exact in `Cargo.toml`), Protocol 30.
- Contracts built with soroban-sdk v30 must be built with `stellar-cli`
  v30.0.0+ (this deployment used 30.0.1).
- soroban-sdk 30.0.0 requires Rust >= 1.91; `rust-toolchain.toml` selects
  `stable` with the `wasm32v1-none` target.

## Test

```sh
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
cd contracts
cargo test
```

8 host unit tests cover: constructor state, policy update + version bump
(kill-switch state preserved), invalid limits, decision stats / sequence /
last audit hash, negative amount, kill switch rejecting allowed but recording
denied, and admin/agent auth requirements.

## Build

```sh
stellar contract build
# -> target/wasm32v1-none/release/orbit_guard.wasm (8,251 bytes optimized)
```

## Deploy (testnet) and invoke

```sh
# One-time: dedicated testnet identity, funded by friendbot (never a real wallet)
stellar keys generate orbit-guard-deployer --network testnet --fund
ADMIN=$(stellar keys public-key orbit-guard-deployer)

stellar contract deploy \
  --wasm target/wasm32v1-none/release/orbit_guard.wasm \
  --source-account orbit-guard-deployer \
  --network testnet \
  --alias orbit-guard \
  -- --admin "$ADMIN"
# prints the contract ID (C...)

CONTRACT=<contract-id-from-deploy>
stellar contract invoke --id "$CONTRACT" --source-account orbit-guard-deployer \
  --network testnet -- \
  set_policy --per_tx_limit 50000000 --daily_limit 200000000 \
  --policy_hash <64-hex-chars>

stellar contract invoke --id "$CONTRACT" --source-account orbit-guard-deployer \
  --network testnet -- \
  record_decision --agent "$ADMIN" --destination <G...-address> \
  --amount 25000000 --allowed true --reason_code 0 \
  --audit_hash <64-hex-chars>

# Read-only verification (simulation only, no transaction sent)
stellar contract invoke --id "$CONTRACT" --source-account orbit-guard-deployer \
  --network testnet --send=no -- get_stats
stellar contract invoke --id "$CONTRACT" --source-account orbit-guard-deployer \
  --network testnet --send=no -- get_policy
```

Environment note: in the Muse VM used for the first deployment, egress goes
through an HTTP proxy that `stellar-cli` does not pick up from the
environment, so the CLI could not reach the testnet RPC directly
(`client error (Connect)`). The deployment was done by pointing
`--rpc-url http://127.0.0.1:8899 --network-passphrase "Test SDF Network ; September 2015"`
at a throwaway local relay that forwards JSON-RPC to the official
`https://soroban-testnet.stellar.org` via `curl` (which honors the proxy).
On a normal machine the `--network testnet` form above works as-is.

## Live testnet deployment

See [`../deployment-info.json`](../deployment-info.json) for the contract ID,
admin/agent addresses, all transaction hashes, and explorer links
(stellar.expert testnet). Current policy on-chain is version 2, synced to the
app defaults: per-transaction 50,000,000 stroops (5 XLM), daily 200,000,000
stroops (20 XLM), kill switch off. Stats after the two example decisions:
total 2, allowed 1, denied 1, total allowed amount 25,000,000 stroops.

The deployer secret key lives only in the local Stellar CLI identity store
(`~/.config/stellar/identity/orbit-guard-deployer.toml`) and is never
committed to this repo.
