# ORBIT GUARD

**Your agent can pay. It cannot overspend.**

ORBIT GUARD is a policy firewall for AI agents that pay on Stellar. It sits
between an agent and its wallet: every payment request is judged against a
spending policy before any money moves. Approved payments execute on Stellar
testnet; refused payments are recorded with the exact reason. Every decision
lands in a hash-chained audit log, and a Soroban contract anchors policy
versions and decision hashes on testnet.

Built for **Stellar Hacks: Full Orbit** (DoraHacks), December 2026.

**Live static demo:** https://tommy-project.github.io/orbit-guard/
The real policy engine runs in your browser and every decision is simulated
on that page: no backend, no testnet transaction from the static page. Clone
and run locally (below) for live Stellar testnet execution and Soroban
contract anchoring.

**Demo video:** [docs/orbit-guard-demo.mp4](docs/orbit-guard-demo.mp4)

![ORBIT GUARD dashboard](docs/screenshots/desktop-hero.png)

## The problem

Agents that can pay are useful: buying inference, data, compute, and API
calls without a human in the loop. Agents that can pay *without limits* are a
liability. One prompt injection, one runaway loop, one hallucinated invoice,
and the wallet is empty. Existing agent-payment rails (x402-style HTTP 402
flows, machine payments) solve *how* an agent pays. ORBIT GUARD solves
*whether it should*.

## What it does

- **Policy engine**: deny-by-default evaluation of every request:
  per-transaction limit, daily budget, per-category daily budgets, velocity
  cap (approved payments per hour), destination allowlist, self-payment
  refusal, replay protection via payment nonces, and a kill switch that
  freezes everything instantly. All money math is exact BigInt stroops; a
  payment one stroop over a limit is refused, exactly at the limit passes.
- **Real testnet execution**: approved payments are native XLM payment
  operations signed by the agent vault and submitted through Soroban RPC,
  with confirmation polling. The transaction memo carries the audit-chain
  hash prefix, so the on-chain record and the local audit log cross-reference
  each other.
- **Hash-chained audit log**: every policy change and payment decision is a
  SHA-256 link: `hash = sha256(prevHash + canonical(entry))`. Editing or
  deleting history breaks verification, which anyone can recompute from the
  dashboard or `GET /api/audit/verify`.
- **Soroban contract** (`contracts/`): records policy versions, limits, the
  kill-switch state, and decision hashes/statistics on testnet, with events.
  See deployment details below.
- **x402-style paid resources**: `GET /api/agent/resource/market-signal`
  answers `402 Payment Required` with payment terms; the agent pays through
  ORBIT GUARD; only an approved payment unlocks the resource.
- **Live dashboard**: orbital visualisation of the vault and its
  allowlisted merchants, one-click demo scenarios, policy sliders, decision
  feed with every check explained, category budget bars, audit chain viewer.

## 60-second demo

1. **Normal purchase**: 1.20 XLM to an allowlisted merchant: `ALLOW`,
   executed on testnet.
2. **Limit breach**: 7.50 XLM in one request against a 5 XLM
   per-transaction limit: `DENY`, money never moves.
3. **Stranger address**: a prompt-injected agent tries to pay an unknown
   wallet: `DENY`, not on the allowlist.
4. **Kill switch**: owner freezes the vault; even a normal payment is
   refused until unfrozen.

## Run it

Requires Node.js 20+.

```bash
npm install
npm run setup:testnet   # creates + Friendbot-funds 3 throwaway testnet accounts
npm start               # http://localhost:4173
```

Secrets go to `.env.local` (gitignored, mode 600); public addresses go to
`config/testnet-accounts.json`. Without setup, the server still runs in an
explicitly labelled **simulation mode**: decisions and audit work, but no
transaction is submitted and the UI says so.

Other commands:

```bash
npm test          # 21 tests: policy, audit chain, API integration (node:test)
npm run demo:cli  # the four scenarios against a running server
```

## Testnet proof

| Item | Value |
| --- | --- |
| Agent vault | [`GAPL5MRRAULYPTDJBRBXFYFQMOJZQF2CBCMGTNQYFMJIE6KBK54TK3JO`](https://stellar.expert/explorer/testnet/account/GAPL5MRRAULYPTDJBRBXFYFQMOJZQF2CBCMGTNQYFMJIE6KBK54TK3JO) |
| Nebula API Co. (merchant) | [`GDE6PET23RNXYJIQTPTIB25NMMDB44IXHCAVD5QEIRXU5F5BT5ZMBVUA`](https://stellar.expert/explorer/testnet/account/GDE6PET23RNXYJIQTPTIB25NMMDB44IXHCAVD5QEIRXU5F5BT5ZMBVUA) |
| Pulsar Data Market (merchant) | [`GCQUXCP6V56FZH53TATI33GKX4W7M3FQ4OHFUX6BSKUE5I5EKBUYDJOK`](https://stellar.expert/explorer/testnet/account/GCQUXCP6V56FZH53TATI33GKX4W7M3FQ4OHFUX6BSKUE5I5EKBUYDJOK) |
| Example approved payment | [`92b3bdd5…f7b5`](https://stellar.expert/explorer/testnet/tx/92b3bdd5f29130820b5741adbcb678c093066ba1dbbed0af7dd6a62842e6f7b5) (1.20 XLM, ledger 6223841) |
| Soroban contract | [`CDDBPN6R…4Q25V`](https://stellar.expert/explorer/testnet/contract/CDDBPN6R76MVBMSXJGE7E7K5HPKKOC3UNGGCQTWAJIDJEK67AGI4Q25V) |
| Contract deploy transaction | [`fc74a6a6…ea50`](https://stellar.expert/explorer/testnet/tx/fc74a6a6bc45e1477633520f509300810e9c8d8fb10e19582f6ced404864ea50) |
| Full deployment record | `deployment-info.json` |

Testnet XLM has no real value. No mainnet keys are used anywhere in this
project.

## Architecture

```
agent ──payment request──▶ ORBIT GUARD API ──evaluate──▶ policy engine (pure, tested)
                              │                              │
                              │ ALLOW                        │ DENY + reasons
                              ▼                              ▼
                     Soroban RPC submit              recorded, money stays
                     (vault-signed payment)                    │
                              │                                │
                              └────▶ hash-chained audit log ◀──┘
                                            │
                              Soroban contract anchors policy
                              versions + decision hashes
```

- `src/policy.js`: pure policy evaluation, no I/O, fully unit-tested.
- `src/audit.js`: append-only SHA-256 hash chain with verification.
- `src/stellar.js`: testnet execution via Soroban RPC with confirmation
  polling; explicit simulation fallback.
- `src/server.js`: zero-framework `node:http` API + SSE live feed +
  x402-style resource gate.
- `public/`: dashboard (vanilla JS + canvas, no build step, no CDN).
- `contracts/`: Soroban contract (Rust) with host unit tests.
- `test/`: `node:test` suites for policy edge cases and chain tampering.

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/state` | Policy, ledger, stats, audit head, testnet info |
| `POST /api/payments` | Agent payment request → `ALLOW` (200) or `DENY` (403) with checks + reasons |
| `POST /api/policy` | Update limits, category budgets, velocity, allowlist, kill switch |
| `GET /api/agent/resource/:id` | x402-style: 402 with payment terms until a receipt is presented |
| `POST /api/agent/redeem` | Exchange an approved payment id for a resource receipt |
| `GET /api/audit/verify` | Recompute the hash chain |
| `GET /api/events` | Server-Sent Events live feed |
| `POST /api/reset` | Reseed demo state |

## Honest limitations

- Policy enforcement happens in this service, not inside the Stellar
  protocol. Whoever holds the vault key can bypass it; the production shape
  is a smart-account / multisig vault where ORBIT GUARD is a required
  co-signer, which is exactly what the Soroban contract is a first step
  toward.
- The audit chain is tamper-evident, not tamper-proof: it proves edits
  happened, and the contract anchor makes the head independently checkable,
  but a determined operator could restart the chain. Reset is explicit and
  itself recorded as the new genesis entry.
- Approved payments count against budgets even if on-chain execution later
  fails. That is deliberate: when the outcome of a submission is unknown,
  conservative accounting beats double-spending.
- Single-process JSON persistence. Fine for a demo and small deployments;
  not a multi-tenant service.
- Testnet only. Mainnet would need key management, fee strategy, and a
  security review this hackathon build does not claim.

## License

MIT
