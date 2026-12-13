// CLI demo: fires the four canonical scenarios at a running ORBIT GUARD server.
// Usage: npm start (in another terminal), then npm run demo:cli

const base = process.env.ORBIT_GUARD_URL || 'http://localhost:4173';

async function api(path, options = {}) {
  const res = await fetch(base + path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const { body: state } = await api('/api/state');
const [nebula, pulsar] = state.testnet.merchants;
if (!nebula) {
  console.error('No merchants configured. Run: npm run setup:testnet');
  process.exit(1);
}
console.log(`Execution mode: ${state.testnet.mode}\n`);

async function scenario(name, request) {
  const { body } = await api('/api/payments', { method: 'POST', body: JSON.stringify(request) });
  console.log(`${name}: ${body.decision} (${body.amountXlm} XLM, ${body.status})`);
  for (const reason of body.reasons || []) console.log(`  - ${reason.message}`);
  if (body.explorerUrl) console.log(`  tx: ${body.explorerUrl}`);
  return body;
}

const stamp = Date.now();
await scenario('1. Normal purchase   ', {
  destination: nebula.address, amountXlm: '1.20', category: 'api',
  purpose: 'Inference credits', nonce: `cli-${stamp}-1`,
});
await scenario('2. Limit breach      ', {
  destination: nebula.address, amountXlm: '7.50', category: 'compute',
  purpose: 'Oversized GPU burst', nonce: `cli-${stamp}-2`,
});
await scenario('3. Stranger address  ', {
  destination: 'GCQF3QEKQPZPCS7EWHNW7OLZL2YXDPC3RKUXYV3WDTOHM3QUJFFMYFOI',
  amountXlm: '0.80', category: 'data',
  purpose: 'Injected instruction payment', nonce: `cli-${stamp}-3`,
});
await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: true }) });
await scenario('4. Kill switch       ', {
  destination: pulsar.address, amountXlm: '0.50', category: 'data',
  purpose: 'Market data', nonce: `cli-${stamp}-4`,
});
await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: false }) });

const { body: verify } = await api('/api/audit/verify');
console.log(`\nAudit chain: ${verify.ok ? `intact, ${verify.length} links` : `BROKEN at #${verify.brokenAt}`}`);
console.log(`Head: ${verify.head}`);
