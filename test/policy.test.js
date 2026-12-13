import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPolicyPatch, defaultPolicy, evaluatePayment, summariseSpend } from '../src/policy.js';
import { xlmToStroops, stroopsToXlm } from '../src/money.js';

const MERCHANT = 'GDE6PET23RNXYJIQTPTIB25NMMDB44IXHCAVD5QEIRXU5F5BT5ZMBVUA';
const STRANGER = 'GCQUXCP6V56FZH53TATI33GKX4W7M3FQ4OHFUX6BSKUE5I5EKBUYDJOK';
const VAULT = 'GAPL5MRRAULYPTDJBRBXFYFQMOJZQF2CBCMGTNQYFMJIE6KBK54TK3JO';
const NOW = new Date('2026-12-13T12:00:00Z');

function policy() {
  return defaultPolicy([{ address: MERCHANT, label: 'Nebula API Co.' }]);
}
function ledgerEntry(overrides = {}) {
  return {
    ts: NOW.toISOString(), destination: MERCHANT, amountStroops: xlmToStroops('1').toString(),
    category: 'api', decision: 'ALLOW', nonce: `n-${Math.random()}`, ...overrides,
  };
}
const req = (overrides = {}) => ({
  destination: MERCHANT, amountXlm: '1.50', category: 'api', nonce: 'fresh', ...overrides,
});
const codes = (verdict) => verdict.reasons.map((r) => r.code);

test('money conversion is exact at stroop precision', () => {
  assert.equal(xlmToStroops('0.0000001'), 1n);
  assert.equal(xlmToStroops('5'), 50_000_000n);
  assert.equal(stroopsToXlm(50_000_001n), '5.0000001');
  assert.equal(stroopsToXlm(xlmToStroops('12.3400')), '12.34');
  assert.throws(() => xlmToStroops('1.00000001')); // 8 decimals cannot exist on Stellar
  assert.throws(() => xlmToStroops('abc'));
});

test('happy path payment is allowed with every check passing', () => {
  const verdict = evaluatePayment(policy(), req(), { ledger: [], now: NOW, vaultAddress: VAULT });
  assert.equal(verdict.decision, 'ALLOW');
  assert.equal(verdict.reasons.length, 0);
  assert.ok(verdict.checks.every((c) => c.pass));
});

test('kill switch freezes everything, even a perfect request', () => {
  const p = applyPolicyPatch(policy(), { killSwitch: true });
  const verdict = evaluatePayment(p, req(), { ledger: [], now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('KILL_SWITCH'));
});

test('unknown recipient is denied (allowlist is deny-by-default)', () => {
  const verdict = evaluatePayment(policy(), req({ destination: STRANGER }), { ledger: [], now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('NOT_ALLOWLISTED'));
});

test('per-transaction limit: exactly at limit passes, one stroop over fails', () => {
  const at = evaluatePayment(policy(), req({ amountXlm: '5' }), { ledger: [], now: NOW });
  assert.equal(at.decision, 'ALLOW');
  const over = evaluatePayment(policy(), req({ amountXlm: '5.0000001' }), { ledger: [], now: NOW });
  assert.equal(over.decision, 'DENY');
  assert.ok(codes(over).includes('PER_TX_LIMIT'));
});

test('daily budget counts only approved spend from today (UTC)', () => {
  const ledger = [
    ledgerEntry({ amountStroops: xlmToStroops('19').toString(), category: 'compute' }),
    ledgerEntry({ amountStroops: xlmToStroops('19').toString(), decision: 'DENY' }),
    ledgerEntry({ ts: '2026-12-12T23:59:00Z', amountStroops: xlmToStroops('19').toString() }),
  ];
  const verdict = evaluatePayment(policy(), req({ amountXlm: '2', category: 'data' }), { ledger, now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('DAILY_LIMIT'));
  const fits = evaluatePayment(policy(), req({ amountXlm: '1', category: 'data' }), { ledger, now: NOW });
  assert.equal(fits.decision, 'ALLOW');
});

test('category budget is enforced independently of the daily budget', () => {
  const ledger = [ledgerEntry({ amountStroops: xlmToStroops('7.5').toString(), category: 'api' })];
  const verdict = evaluatePayment(policy(), req({ amountXlm: '1', category: 'api' }), { ledger, now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('CATEGORY_LIMIT'));
  assert.ok(!codes(verdict).includes('DAILY_LIMIT'));
});

test('velocity limit stops a burst of approved payments', () => {
  const p = applyPolicyPatch(policy(), { maxTxPerHour: 3 });
  const ledger = [ledgerEntry(), ledgerEntry(), ledgerEntry()];
  const verdict = evaluatePayment(p, req({ amountXlm: '0.1' }), { ledger, now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('VELOCITY_LIMIT'));
});

test('replay of an approved nonce is refused', () => {
  const ledger = [ledgerEntry({ nonce: 'used-once' })];
  const verdict = evaluatePayment(policy(), req({ nonce: 'used-once' }), { ledger, now: NOW });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('DUPLICATE_NONCE'));
});

test('self-payment to the vault is refused', () => {
  const p = defaultPolicy([{ address: VAULT, label: 'Vault' }]);
  const verdict = evaluatePayment(p, req({ destination: VAULT }), { ledger: [], now: NOW, vaultAddress: VAULT });
  assert.equal(verdict.decision, 'DENY');
  assert.ok(codes(verdict).includes('SELF_PAYMENT'));
});

test('invalid amount, address, and category each produce their own reason', () => {
  const verdict = evaluatePayment(policy(),
    { destination: 'not-an-address', amountXlm: '-3', category: 'gambling' },
    { ledger: [], now: NOW });
  assert.equal(verdict.decision, 'DENY');
  for (const code of ['INVALID_AMOUNT', 'INVALID_DESTINATION', 'INVALID_CATEGORY']) {
    assert.ok(codes(verdict).includes(code), `expected ${code}`);
  }
});

test('policy patch validates input and bumps version', () => {
  const p = applyPolicyPatch(policy(), { perTxLimitXlm: '2.5', categoryDailyLimitsXlm: { api: '3' } });
  assert.equal(p.version, 2);
  assert.equal(p.perTxLimitStroops, xlmToStroops('2.5').toString());
  assert.throws(() => applyPolicyPatch(policy(), { perTxLimitXlm: '-1' }));
  assert.throws(() => applyPolicyPatch(policy(), { allowlist: [{ address: 'nope' }] }));
  assert.throws(() => applyPolicyPatch(policy(), { maxTxPerHour: 1.5 }));
});

test('spend summary ignores denied entries', () => {
  const spend = summariseSpend([
    ledgerEntry({ amountStroops: xlmToStroops('2').toString() }),
    ledgerEntry({ amountStroops: xlmToStroops('9').toString(), decision: 'DENY' }),
  ], NOW);
  assert.equal(spend.todayTotal, xlmToStroops('2'));
  assert.equal(spend.lastHourCount, 1);
});
