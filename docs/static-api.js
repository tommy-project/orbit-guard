// ORBIT GUARD static demo API (GitHub Pages).
//
// This file implements the same /api/* surface as src/server.js, entirely in
// the browser, using the REAL policy engine (docs/policy.js is a byte copy of
// src/policy.js) and a real SHA-256 audit hash chain via WebCrypto.
//
// Honest scope: this is a STATIC DEMO. Decisions are simulated in your
// browser. No backend runs, no testnet transaction is submitted, and no
// contract anchor is written from this page. The proof panel links to the
// recorded testnet deployment so judges can verify it independently.
// Clone the repo and run `npm run setup:testnet && npm start` for the full
// service with live testnet execution and Soroban anchoring.

import { applyPolicyPatch, defaultPolicy, evaluatePayment, summariseSpend } from './policy.js';
import { stroopsToXlm } from './money.js';

const MERCHANTS = [
  { address: 'GDE6PET23RNXYJIQTPTIB25NMMDB44IXHCAVD5QEIRXU5F5BT5ZMBVUA', label: 'Nebula API Co.' },
  { address: 'GCQUXCP6V56FZH53TATI33GKX4W7M3FQ4OHFUX6BSKUE5I5EKBUYDJOK', label: 'Pulsar Data Market' },
];
const VAULT = 'GAPL5MRRAULYPTDJBRBXFYFQMOJZQF2CBCMGTNQYFMJIE6KBK54TK3JO';
const CONTRACT = {
  contractId: 'CDDBPN6R76MVBMSXJGE7E7K5HPKKOC3UNGGCQTWAJIDJEK67AGI4Q25V',
  deployTxHash: 'fc74a6a6bc45e1477633520f509300810e9c8d8fb10e19582f6ced404864ea50',
};
const RESOURCES = {
  'market-signal': { title: 'Alpha market signal', priceXlm: '0.50', category: 'data', merchant: 1 },
  'inference-credits': { title: 'Inference credits (1k tokens)', priceXlm: '1.20', category: 'api', merchant: 0 },
  'gpu-burst': { title: 'GPU burst minute', priceXlm: '3.00', category: 'compute', merchant: 0 },
};

// --- audit hash chain (SHA-256, same construction as src/audit.js) ----------
const GENESIS = '0'.repeat(64);
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

const audit = {
  entries: [],
  get head() { return this.entries.length ? this.entries[this.entries.length - 1].hash : GENESIS; },
  async append(type, payload) {
    const prevHash = this.head;
    const entry = { seq: this.entries.length + 1, ts: new Date().toISOString(), type, payload, prevHash };
    entry.hash = await sha256Hex(prevHash + canonical({ seq: entry.seq, ts: entry.ts, type, payload }));
    this.entries.push(entry);
    return entry;
  },
  async verify() {
    let prevHash = GENESIS;
    for (const entry of this.entries) {
      const expected = await sha256Hex(prevHash + canonical({
        seq: entry.seq, ts: entry.ts, type: entry.type, payload: entry.payload,
      }));
      if (entry.prevHash !== prevHash || entry.hash !== expected) {
        return { ok: false, length: this.entries.length, brokenAt: entry.seq };
      }
      prevHash = entry.hash;
    }
    return { ok: true, length: this.entries.length };
  },
};

// --- state -------------------------------------------------------------------
let policy = defaultPolicy(MERCHANTS);
let ledger = [];
const receipts = new Map();
const listeners = new Set();

function publicState() {
  const spend = summariseSpend(ledger);
  const allowed = ledger.filter((e) => e.decision === 'ALLOW');
  const denied = ledger.filter((e) => e.decision === 'DENY');
  return {
    policy,
    ledger: [...ledger].reverse().slice(0, 60),
    stats: {
      total: ledger.length,
      allowed: allowed.length,
      denied: denied.length,
      todaySpentXlm: stroopsToXlm(spend.todayTotal),
      todayByCategoryXlm: Object.fromEntries(
        Object.entries(spend.byCategory).map(([k, v]) => [k, stroopsToXlm(v)]),
      ),
      lastHourCount: spend.lastHourCount,
    },
    audit: {
      length: audit.entries.length,
      head: audit.head,
      recent: [...audit.entries].reverse().slice(0, 12),
    },
    testnet: {
      mode: 'simulation',
      vaultAddress: VAULT,
      vaultExplorer: `https://stellar.expert/explorer/testnet/account/${VAULT}`,
      merchants: MERCHANTS,
      contract: CONTRACT,
    },
  };
}

function broadcast() {
  const state = publicState();
  for (const listener of listeners) listener(state);
}

async function handlePayment(body) {
  const request = {
    agentId: String(body.agentId || 'agent-01').slice(0, 40),
    destination: body.destination,
    amountXlm: body.amountXlm,
    category: body.category || 'other',
    purpose: String(body.purpose || '').slice(0, 120),
    nonce: body.nonce ? String(body.nonce).slice(0, 80) : crypto.randomUUID(),
  };
  const verdict = evaluatePayment(policy, request, { ledger, vaultAddress: VAULT });
  const entry = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    ...request,
    amountStroops: verdict.amountStroops,
    amountXlm: stroopsToXlm(verdict.amountStroops),
    destinationLabel: verdict.destinationLabel,
    decision: verdict.decision,
    reasons: verdict.reasons,
    checks: verdict.checks,
    policyVersion: verdict.policyVersion,
    status: verdict.decision === 'DENY' ? 'denied' : 'simulated',
    txHash: null,
    explorerUrl: null,
    executionMode: verdict.decision === 'ALLOW' ? 'simulation' : null,
  };
  const auditEntry = await audit.append('PAYMENT_DECISION', {
    paymentId: entry.id, agentId: entry.agentId, destination: entry.destination,
    amountStroops: entry.amountStroops, category: entry.category,
    decision: entry.decision, reasonCodes: verdict.reasons.map((r) => r.code),
    policyVersion: entry.policyVersion, nonce: entry.nonce,
  });
  entry.auditHash = auditEntry.hash;
  entry.auditSeq = auditEntry.seq;
  ledger.push(entry);
  broadcast();
  return entry;
}

async function route(path, method, body) {
  if (path === '/api/state' && method === 'GET') return [200, publicState()];
  if (path === '/api/audit/verify' && method === 'GET') return [200, await audit.verify()];
  if (path === '/api/policy' && method === 'POST') {
    policy = applyPolicyPatch(policy, body);
    await audit.append('POLICY_UPDATED', {
      version: policy.version, killSwitch: policy.killSwitch,
      perTxLimitStroops: policy.perTxLimitStroops, dailyLimitStroops: policy.dailyLimitStroops,
    });
    broadcast();
    return [200, { policy }];
  }
  if (path === '/api/payments' && method === 'POST') {
    const entry = await handlePayment(body);
    return [entry.decision === 'ALLOW' ? 200 : 403, entry];
  }
  const resourceMatch = path.match(/^\/api\/agent\/resource\/([\w-]+)$/);
  if (resourceMatch && method === 'GET') {
    const resource = RESOURCES[resourceMatch[1]];
    if (!resource) return [404, { error: 'Unknown resource' }];
    const receipt = new URLSearchParams(location.search).get('receipt');
    // app.js passes the receipt in the fetch URL query; handled in fetch shim.
    if (receipt && receipts.get(receipt) === resourceMatch[1]) {
      return [200, {
        resource: resourceMatch[1], title: resource.title,
        content: 'Unlocked. This payload was released only after ORBIT GUARD approved the payment.',
      }];
    }
    const merchant = MERCHANTS[resource.merchant];
    return [402, {
      error: 'Payment required',
      x402Version: 1,
      accepts: [{
        scheme: 'exact', network: 'stellar-testnet', asset: 'XLM',
        amountXlm: resource.priceXlm, category: resource.category,
        payTo: merchant.address, merchantLabel: merchant.label,
        resource: resourceMatch[1], description: resource.title,
        note: 'Static demo: payment is simulated in your browser.',
      }],
    }];
  }
  if (path === '/api/agent/redeem' && method === 'POST') {
    const payment = ledger.find((e) => e.id === body.paymentId);
    if (!payment || payment.decision !== 'ALLOW') {
      return [403, { error: 'No approved payment with that id.' }];
    }
    const receiptId = crypto.randomUUID();
    receipts.set(receiptId, body.resourceId);
    return [200, { receipt: receiptId, resource: body.resourceId }];
  }
  if (path === '/api/reset' && method === 'POST') {
    policy = defaultPolicy(MERCHANTS);
    ledger = [];
    audit.entries = [];
    receipts.clear();
    await audit.append('SYSTEM_RESET', { note: 'Static demo state reset to seed policy.' });
    broadcast();
    return [200, { ok: true }];
  }
  return [404, { error: 'Not found' }];
}

// --- fetch + EventSource shims ------------------------------------------------
const realFetch = window.fetch.bind(window);
window.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (!url.pathname.includes('/api/')) return realFetch(input, options);
  const path = url.pathname.slice(url.pathname.indexOf('/api/'));
  const method = (options.method || 'GET').toUpperCase();
  let body = {};
  if (options.body) { try { body = JSON.parse(options.body); } catch { body = {}; } }
  // x402 receipt travels in the query string.
  if (url.searchParams.get('receipt')) {
    const receipt = url.searchParams.get('receipt');
    const resourceId = path.split('/').pop();
    if (receipts.get(receipt) === resourceId) {
      return new Response(JSON.stringify({
        resource: resourceId, title: RESOURCES[resourceId]?.title,
        content: 'Unlocked. This payload was released only after ORBIT GUARD approved the payment.',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  }
  try {
    const [status, payload] = await route(path, method, body);
    return new Response(JSON.stringify(payload), {
      status, headers: { 'content-type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err.message || err) }), {
      status: 400, headers: { 'content-type': 'application/json' },
    });
  }
};

window.EventSource = class StaticEventSource {
  constructor() {
    this._listeners = {};
    const listener = (state) => {
      for (const fn of this._listeners.state || []) fn({ data: JSON.stringify(state) });
    };
    listeners.add(listener);
    this._listener = listener;
    queueMicrotask(() => listener(publicState()));
  }
  addEventListener(type, fn) {
    (this._listeners[type] ||= []).push(fn);
  }
  close() { listeners.delete(this._listener); }
};

await audit.append('SYSTEM_BOOT', { policyVersion: policy.version, mode: 'static-demo' });

// Honest banner: this page is a static simulation, not the live service.
const banner = document.createElement('div');
banner.setAttribute('role', 'note');
banner.style.cssText = 'position:relative;z-index:5;margin:0;padding:10px 18px;'
  + 'background:rgba(251,191,36,0.14);border-bottom:1px solid rgba(251,191,36,0.45);'
  + 'color:#fde68a;font:600 13.5px/1.5 system-ui;text-align:center';
banner.textContent = 'STATIC DEMO: the real policy engine runs in your browser and every '
  + 'decision is simulated here. No backend, no testnet transaction from this page. '
  + 'Clone the repo and run it locally for live Stellar testnet execution and Soroban anchoring.';
document.body.prepend(banner);
