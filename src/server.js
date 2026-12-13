// ORBIT GUARD server: policy firewall API + dashboard host.
//
// Zero-framework node:http server. Endpoints:
//   GET  /api/state              policy, ledger, stats, chain head, testnet info
//   POST /api/policy             update limits / allowlist / kill switch
//   POST /api/payments           agent payment request -> ALLOW/DENY + execution
//   GET  /api/agent/resource/:id x402-style: 402 until a receipt is presented
//   GET  /api/audit/verify       recompute the hash chain
//   POST /api/reset              reseed demo state
//   GET  /api/events             Server-Sent Events for the live feed

import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { applyPolicyPatch, evaluatePayment, summariseSpend } from './policy.js';
import { stroopsToXlm } from './money.js';
import { Store } from './store.js';
import { TestnetExecutor, TESTNET } from './stellar.js';
import { DecisionAnchor } from './anchor.js';
import { isValidStellarAddress } from './policy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4173);

// --- environment (.env.local, testnet secrets only) -------------------------
function loadEnvLocal() {
  const path = join(root, '.env.local');
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].trim();
  }
}
loadEnvLocal();

function loadJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}
const testnetAccounts = loadJson(join(root, 'config', 'testnet-accounts.json'), null);
const deployment = () => loadJson(join(root, 'deployment-info.json'), null);

const seedAllowlist = testnetAccounts
  ? [
      { address: testnetAccounts.accounts.MERCHANT_API.address, label: testnetAccounts.accounts.MERCHANT_API.label },
      { address: testnetAccounts.accounts.MERCHANT_DATA.address, label: testnetAccounts.accounts.MERCHANT_DATA.label },
    ]
  : [];

const store = new Store(process.env.ORBIT_DATA_FILE || join(root, 'data', 'state.json'), seedAllowlist);
if (store.audit.entries.length === 0) {
  store.audit.append('SYSTEM_BOOT', { policyVersion: store.state.policy.version });
  store.save();
}
const executor = new TestnetExecutor(process.env.ORBIT_VAULT_SECRET);
let anchorInstance = null;
function getAnchor() {
  const contractId = deployment()?.contractId || process.env.ORBIT_CONTRACT_ID || null;
  if (!contractId) return null;
  if (!anchorInstance || anchorInstance.contractId !== contractId) {
    anchorInstance = new DecisionAnchor({ contractId, vaultSecret: process.env.ORBIT_VAULT_SECRET });
  }
  return anchorInstance.enabled ? anchorInstance : null;
}

// --- SSE ---------------------------------------------------------------------
const clients = new Set();
function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(frame);
}

// --- helpers -----------------------------------------------------------------
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) reject(new Error('Body too large'));
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function publicState() {
  const { policy, ledger } = store.state;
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
      length: store.audit.entries.length,
      head: store.audit.head,
      recent: [...store.audit.entries].reverse().slice(0, 12),
    },
    testnet: {
      mode: executor.mode,
      vaultAddress: executor.vaultAddress,
      vaultExplorer: executor.vaultAddress ? TESTNET.explorerAccount(executor.vaultAddress) : null,
      merchants: seedAllowlist,
      contract: deployment(),
    },
  };
}

// x402-style paid resources an agent might want to buy.
const RESOURCES = {
  'market-signal': { title: 'Alpha market signal', priceXlm: '0.50', category: 'data', merchant: 1 },
  'inference-credits': { title: 'Inference credits (1k tokens)', priceXlm: '1.20', category: 'api', merchant: 0 },
  'gpu-burst': { title: 'GPU burst minute', priceXlm: '3.00', category: 'compute', merchant: 0 },
};
const receipts = new Map(); // receiptId -> resourceId

async function handlePayment(body) {
  const request = {
    agentId: String(body.agentId || 'agent-01').slice(0, 40),
    destination: body.destination,
    amountXlm: body.amountXlm,
    category: body.category || 'other',
    purpose: String(body.purpose || '').slice(0, 120),
    nonce: body.nonce ? String(body.nonce).slice(0, 80) : randomUUID(),
  };
  const verdict = evaluatePayment(store.state.policy, request, {
    ledger: store.state.ledger,
    vaultAddress: executor.vaultAddress,
  });

  const entry = {
    id: randomUUID(),
    ts: new Date().toISOString(),
    ...request,
    amountStroops: verdict.amountStroops,
    amountXlm: stroopsToXlm(verdict.amountStroops),
    destinationLabel: verdict.destinationLabel,
    decision: verdict.decision,
    reasons: verdict.reasons,
    checks: verdict.checks,
    policyVersion: verdict.policyVersion,
    status: verdict.decision === 'DENY' ? 'denied' : 'approved',
    txHash: null,
    explorerUrl: null,
    executionMode: null,
  };

  // Audit first: the decision is on record before any money moves, and the
  // on-chain memo references this audit link.
  const auditEntry = store.audit.append('PAYMENT_DECISION', {
    paymentId: entry.id, agentId: entry.agentId, destination: entry.destination,
    amountStroops: entry.amountStroops, category: entry.category,
    decision: entry.decision, reasonCodes: verdict.reasons.map((r) => r.code),
    policyVersion: entry.policyVersion, nonce: entry.nonce,
  });
  entry.auditHash = auditEntry.hash;
  entry.auditSeq = auditEntry.seq;

  if (verdict.decision === 'ALLOW') {
    try {
      const result = await executor.pay({
        destination: entry.destination,
        amountStroops: entry.amountStroops,
        auditHash: auditEntry.hash,
      });
      entry.status = result.mode === 'testnet' ? 'executed' : 'simulated';
      entry.executionMode = result.mode;
      entry.txHash = result.txHash;
      entry.explorerUrl = result.explorerUrl;
      if (result.txHash) {
        store.audit.append('PAYMENT_EXECUTED', {
          paymentId: entry.id, txHash: result.txHash, network: 'testnet',
        });
      }
    } catch (err) {
      entry.status = 'execution_failed';
      entry.executionError = String(err.message || err).slice(0, 300);
      store.audit.append('PAYMENT_EXECUTION_FAILED', {
        paymentId: entry.id, error: entry.executionError,
      });
    }
  }

  store.state.ledger.push(entry);
  store.save();
  broadcast('payment', entry);
  broadcast('state', publicState());

  // Anchor the decision in the Soroban contract in the background. The
  // payment verdict never waits on this, and the outcome joins the audit
  // chain either way.
  const anchor = getAnchor();
  if (anchor && isValidStellarAddress(entry.destination)) {
    entry.anchorStatus = 'pending';
    anchor.anchor(entry)
      .then(({ txHash }) => {
        entry.anchorStatus = 'anchored';
        entry.anchorTxHash = txHash;
        entry.anchorExplorerUrl = TESTNET.explorerTx(txHash);
        store.audit.append('DECISION_ANCHORED', { paymentId: entry.id, txHash, contractId: anchor.contractId });
      })
      .catch((err) => {
        entry.anchorStatus = 'anchor_failed';
        entry.anchorError = String(err.message || err).slice(0, 300);
        store.audit.append('DECISION_ANCHOR_FAILED', { paymentId: entry.id, error: entry.anchorError });
      })
      .finally(() => { store.save(); broadcast('state', publicState()); });
  }
  return entry;
}

// --- routing -----------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  try {
    if (path === '/api/state' && req.method === 'GET') return sendJson(res, 200, publicState());

    if (path === '/api/audit/verify' && req.method === 'GET') {
      return sendJson(res, 200, store.audit.verify());
    }

    if (path === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive',
      });
      res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (path === '/api/policy' && req.method === 'POST') {
      const patch = await readBody(req);
      store.state.policy = applyPolicyPatch(store.state.policy, patch);
      store.audit.append('POLICY_UPDATED', {
        version: store.state.policy.version,
        killSwitch: store.state.policy.killSwitch,
        perTxLimitStroops: store.state.policy.perTxLimitStroops,
        dailyLimitStroops: store.state.policy.dailyLimitStroops,
      });
      store.save();
      broadcast('state', publicState());
      return sendJson(res, 200, { policy: store.state.policy });
    }

    if (path === '/api/payments' && req.method === 'POST') {
      const entry = await handlePayment(await readBody(req));
      return sendJson(res, entry.decision === 'ALLOW' ? 200 : 403, entry);
    }

    const resourceMatch = path.match(/^\/api\/agent\/resource\/([\w-]+)$/);
    if (resourceMatch && req.method === 'GET') {
      const resource = RESOURCES[resourceMatch[1]];
      if (!resource) return sendJson(res, 404, { error: 'Unknown resource' });
      const receipt = url.searchParams.get('receipt');
      if (receipt && receipts.get(receipt) === resourceMatch[1]) {
        return sendJson(res, 200, {
          resource: resourceMatch[1], title: resource.title,
          content: 'Unlocked. This payload was released only after ORBIT GUARD approved the payment.',
        });
      }
      const merchant = seedAllowlist[resource.merchant];
      return sendJson(res, 402, {
        error: 'Payment required',
        x402Version: 1,
        accepts: [{
          scheme: 'exact', network: 'stellar-testnet', asset: 'XLM',
          amountXlm: resource.priceXlm, category: resource.category,
          payTo: merchant?.address ?? null, merchantLabel: merchant?.label ?? null,
          resource: resourceMatch[1], description: resource.title,
          note: 'Submit the payment through ORBIT GUARD (POST /api/payments). Policy decides.',
        }],
      });
    }

    if (path === '/api/agent/redeem' && req.method === 'POST') {
      const { paymentId, resourceId } = await readBody(req);
      const payment = store.state.ledger.find((e) => e.id === paymentId);
      if (!payment || payment.decision !== 'ALLOW') {
        return sendJson(res, 403, { error: 'No approved payment with that id.' });
      }
      const receiptId = randomUUID();
      receipts.set(receiptId, resourceId);
      return sendJson(res, 200, { receipt: receiptId, resource: resourceId });
    }

    if (path === '/api/reset' && req.method === 'POST') {
      store.reset();
      receipts.clear();
      broadcast('state', publicState());
      return sendJson(res, 200, { ok: true });
    }

    if (path.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });

    // Static dashboard
    const filePath = join(root, 'public', path === '/' ? 'index.html' : normalize(path));
    if (!filePath.startsWith(join(root, 'public')) || !existsSync(filePath)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream' });
    return res.end(readFileSync(filePath));
  } catch (err) {
    return sendJson(res, 400, { error: String(err.message || err) });
  }
});

server.listen(PORT, () => {
  console.log(`ORBIT GUARD listening on http://localhost:${PORT}`);
  console.log(`Execution mode: ${executor.mode}${executor.vaultAddress ? ` (vault ${executor.vaultAddress})` : ''}`);
});
