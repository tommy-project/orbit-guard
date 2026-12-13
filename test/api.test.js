import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4199;
const base = `http://localhost:${PORT}`;
let server;

before(async () => {
  const dataFile = join(mkdtempSync(join(tmpdir(), 'orbit-guard-')), 'state.json');
  server = spawn('node', ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), ORBIT_VAULT_SECRET: '', ORBIT_DATA_FILE: dataFile },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`${base}/api/state`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
});

after(() => server?.kill());

async function api(path, options = {}) {
  const res = await fetch(base + path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('state exposes seed policy, merchants, and simulation mode without a vault key', async () => {
  const { status, body } = await api('/api/state');
  assert.equal(status, 200);
  assert.equal(body.testnet.mode, 'simulation');
  assert.equal(body.policy.allowlist.length, 2);
  assert.equal(body.policy.killSwitch, false);
});

test('approved payment is simulated and labelled, denied payment returns 403 with reasons', async () => {
  const { body: state } = await api('/api/state');
  const merchant = state.testnet.merchants[0].address;
  const ok = await api('/api/payments', {
    method: 'POST',
    body: JSON.stringify({ destination: merchant, amountXlm: '1.00', category: 'api', purpose: 'test', nonce: 'api-1' }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.decision, 'ALLOW');
  assert.equal(ok.body.status, 'simulated');
  assert.equal(ok.body.txHash, null);

  const denied = await api('/api/payments', {
    method: 'POST',
    body: JSON.stringify({ destination: merchant, amountXlm: '99', category: 'api', purpose: 'test', nonce: 'api-2' }),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.decision, 'DENY');
  assert.ok(denied.body.reasons.some((r) => r.code === 'PER_TX_LIMIT'));
});

test('x402 resource stays locked until an approved payment redeems it', async () => {
  const locked = await api('/api/agent/resource/market-signal');
  assert.equal(locked.status, 402);
  const terms = locked.body.accepts[0];
  assert.equal(terms.network, 'stellar-testnet');

  const payment = await api('/api/payments', {
    method: 'POST',
    body: JSON.stringify({
      destination: terms.payTo, amountXlm: terms.amountXlm, category: terms.category,
      purpose: 'x402 test', nonce: 'api-x402',
    }),
  });
  assert.equal(payment.body.decision, 'ALLOW');

  const redeem = await api('/api/agent/redeem', {
    method: 'POST',
    body: JSON.stringify({ paymentId: payment.body.id, resourceId: 'market-signal' }),
  });
  assert.equal(redeem.status, 200);
  const unlocked = await api(`/api/agent/resource/market-signal?receipt=${redeem.body.receipt}`);
  assert.equal(unlocked.status, 200);
  assert.match(unlocked.body.content, /Unlocked/);
});

test('kill switch via policy API freezes payments and audit chain verifies', async () => {
  const { body: state } = await api('/api/state');
  const merchant = state.testnet.merchants[0].address;
  await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: true }) });
  const frozen = await api('/api/payments', {
    method: 'POST',
    body: JSON.stringify({ destination: merchant, amountXlm: '0.10', category: 'api', nonce: 'api-kill' }),
  });
  assert.equal(frozen.body.decision, 'DENY');
  assert.ok(frozen.body.reasons.some((r) => r.code === 'KILL_SWITCH'));
  await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: false }) });

  const verify = await api('/api/audit/verify');
  assert.equal(verify.body.ok, true);
  assert.ok(verify.body.length >= 6);
});
