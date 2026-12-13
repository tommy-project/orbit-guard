// ORBIT GUARD dashboard.
// Live state over SSE, canvas orbit visualisation, one-click demo scenarios.

const STRANGER = 'GCQF3QEKQPZPCS7EWHNW7OLZL2YXDPC3RKUXYV3WDTOHM3QUJFFMYFOI';
const $ = (id) => document.getElementById(id);
const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : '-');
const stroopsToXlm = (s) => Number(BigInt(s)) / 1e7;
const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 4 });

let state = null;
let busy = false;

// ---------------------------------------------------------------- orbit viz
const canvas = $('orbit');
const ctx = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stars = Array.from({ length: 130 }, () => ({
  x: Math.random(), y: Math.random(), r: Math.random() * 1.4 + 0.3, tw: Math.random() * Math.PI * 2,
}));
const packets = []; // {from, to, t, color, label}
let flash = null; // {color, until}

function satellites() {
  const merchants = state?.testnet?.merchants ?? [];
  const list = merchants.map((m, i) => ({
    label: m.label, address: m.address, kind: 'merchant',
    ring: i === 0 ? 0.34 : 0.46, angle: i * 2.4 + 0.6, speed: i === 0 ? 0.11 : -0.07,
  }));
  list.push({ label: 'Unknown wallet', address: STRANGER, kind: 'stranger', ring: 0.46, angle: 4.2, speed: 0.05 });
  return list;
}

function drawOrbit(now) {
  const size = canvas.width;
  const cx = size / 2; const cy = size / 2;
  ctx.clearRect(0, 0, size, size);

  for (const star of stars) {
    const alpha = 0.35 + 0.35 * Math.sin(now / 900 + star.tw);
    ctx.fillStyle = `rgba(190, 220, 255, ${alpha})`;
    ctx.beginPath(); ctx.arc(star.x * size, star.y * size, star.r, 0, Math.PI * 2); ctx.fill();
  }

  const sats = satellites();
  const positions = new Map();
  for (const ring of [0.34, 0.46]) {
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.18)';
    ctx.setLineDash([3, 7]);
    ctx.beginPath(); ctx.arc(cx, cy, ring * size, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
  // shield ring
  const kill = state?.policy?.killSwitch;
  ctx.strokeStyle = kill ? 'rgba(251, 113, 133, 0.85)' : 'rgba(52, 211, 153, 0.55)';
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(cx, cy, 0.20 * size, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 1;

  if (flash && now < flash.until) {
    ctx.strokeStyle = flash.color;
    ctx.globalAlpha = Math.max(0, (flash.until - now) / 900) * 0.8;
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(cx, cy, 0.20 * size + 10, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1; ctx.lineWidth = 1;
  }

  // vault core
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 70);
  glow.addColorStop(0, 'rgba(125, 211, 252, 0.85)');
  glow.addColorStop(0.35, 'rgba(56, 189, 248, 0.35)');
  glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(cx, cy, 70, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#bae6fd';
  ctx.beginPath(); ctx.arc(cx, cy, 17, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#04101f';
  ctx.font = '700 13px system-ui';
  ctx.textAlign = 'center';
  ctx.fillText('AGENT', cx, cy + 4.5);
  ctx.fillStyle = 'rgba(232, 238, 252, 0.85)';
  ctx.font = '600 15px system-ui';
  ctx.fillText(kill ? 'VAULT FROZEN' : 'VAULT GUARDED', cx, cy + 0.20 * size + 30);

  for (const sat of sats) {
    const angle = sat.angle + (reducedMotion ? 0 : (now / 1000) * sat.speed);
    const x = cx + Math.cos(angle) * sat.ring * size;
    const y = cy + Math.sin(angle) * sat.ring * size;
    positions.set(sat.address, { x, y });
    const color = sat.kind === 'merchant' ? '#34d399' : '#fb7185';
    const g = ctx.createRadialGradient(x, y, 0, x, y, 34);
    g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.5; ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, 34, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(232, 238, 252, 0.92)';
    ctx.font = '600 14px system-ui';
    ctx.fillText(sat.label, Math.max(74, Math.min(size - 74, x)), y - 18);
  }

  // payment packets
  for (let i = packets.length - 1; i >= 0; i -= 1) {
    const p = packets[i];
    p.t += reducedMotion ? 1 : 0.016;
    const target = positions.get(p.to) || { x: cx + 200, y: cy - 160 };
    const t = Math.min(p.t, 1);
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const bend = Math.sin(ease * Math.PI) * 46;
    const x = cx + (target.x - cx) * ease;
    const y = cy + (target.y - cy) * ease - bend;
    ctx.strokeStyle = p.color; ctx.globalAlpha = 0.55; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo((cx + target.x) / 2, Math.min(cy, target.y) - 70, x, y); ctx.stroke();
    ctx.globalAlpha = 1; ctx.lineWidth = 1;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.font = '700 14px system-ui';
    ctx.fillText(p.label, x, y - 14);
    if (p.t >= 1.25) packets.splice(i, 1);
  }

  requestAnimationFrame(drawOrbit);
}
requestAnimationFrame(drawOrbit);

function firePacket(entry) {
  packets.push({
    to: entry.destination, t: 0,
    color: entry.decision === 'ALLOW' ? '#34d399' : '#fb7185',
    label: `${fmt(entry.amountXlm)} XLM`,
  });
  flash = {
    color: entry.decision === 'ALLOW' ? '#34d399' : '#fb7185',
    until: performance.now() + 900,
  };
}

// ---------------------------------------------------------------- rendering
function render(next) {
  state = next;
  const { policy, stats, audit, testnet } = state;

  $('statAllowed').textContent = stats.allowed;
  $('statDenied').textContent = stats.denied;
  $('statSpent').textContent = fmt(stats.todaySpentXlm);
  $('statChain').textContent = audit.length;
  $('policyVersion').textContent = policy.version;

  const badge = $('networkBadge');
  if (testnet.mode === 'testnet') {
    badge.textContent = 'STELLAR TESTNET · LIVE';
    badge.className = 'badge badge-live';
  } else {
    badge.textContent = 'SIMULATION MODE';
    badge.className = 'badge badge-sim';
  }

  const killBtn = $('killToggle');
  killBtn.setAttribute('aria-checked', String(policy.killSwitch));

  const perTx = stroopsToXlm(policy.perTxLimitStroops);
  const daily = stroopsToXlm(policy.dailyLimitStroops);
  if (document.activeElement !== $('perTx')) { $('perTx').value = perTx; $('perTxOut').textContent = fmt(perTx); }
  if (document.activeElement !== $('daily')) { $('daily').value = daily; $('dailyOut').textContent = fmt(daily); }
  if (document.activeElement !== $('velocity')) { $('velocity').value = policy.maxTxPerHour; $('velocityOut').textContent = policy.maxTxPerHour; }

  const pct = daily > 0 ? Math.min(100, (Number(stats.todaySpentXlm) / daily) * 100) : 0;
  $('gaugePct').textContent = `${Math.round(pct)}%`;
  const arc = $('gaugeArc');
  arc.style.strokeDashoffset = String(326.7 * (1 - pct / 100));
  arc.style.stroke = pct > 85 ? '#fb7185' : pct > 60 ? '#fbbf24' : '#7dd3fc';

  $('categoryBars').innerHTML = Object.entries(policy.categoryDailyLimitsStroops).map(([cat, capStroops]) => {
    const cap = stroopsToXlm(capStroops);
    const used = Number(stats.todayByCategoryXlm[cat] || 0);
    const width = cap > 0 ? Math.min(100, (used / cap) * 100) : 0;
    return `<div class="cat-row"><span>${cat}</span>
      <div class="bar"><div class="fill ${width > 85 ? 'hot' : ''}" style="width:${width}%"></div></div>
      <output>${fmt(used)} / ${fmt(cap)} XLM</output></div>`;
  }).join('');

  $('allowlist').innerHTML = policy.allowlist.map((entry) =>
    `<li><strong>${entry.label}</strong><code>${short(entry.address)}</code></li>`).join('')
    || '<li>No allowlisted destinations. Every payment will be refused.</li>';

  const destSelect = $('customDestination');
  const current = destSelect.value;
  destSelect.innerHTML = [
    ...policy.allowlist.map((e) => `<option value="${e.address}">${e.label} (${short(e.address)})</option>`),
    `<option value="${STRANGER}">Unknown wallet (${short(STRANGER)})</option>`,
  ].join('');
  if (current) destSelect.value = current;

  renderFeed();
  renderAudit();
  renderProof();
}

function renderFeed() {
  const feed = $('decisionFeed');
  $('feedEmpty').style.display = state.ledger.length ? 'none' : '';
  feed.innerHTML = state.ledger.map((entry) => {
    const allow = entry.decision === 'ALLOW';
    const time = new Date(entry.ts).toLocaleTimeString('en-GB');
    const reasons = entry.reasons.length
      ? `<ul class="feed-reasons">${entry.reasons.map((r) => `<li>${r.message}</li>`).join('')}</ul>` : '';
    const checks = `<details class="feed-checks"><summary>All ${entry.checks.length} policy checks</summary>
      <ul>${entry.checks.map((c) => `<li><span class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'PASS' : 'FAIL'}</span> ${c.name}: ${c.detail}</li>`).join('')}</ul></details>`;
    const tx = entry.explorerUrl
      ? `<a href="${entry.explorerUrl}" target="_blank" rel="noopener">Testnet transaction ↗</a>` : '';
    const mode = entry.executionMode === 'simulation' ? '<span>Simulated (no vault key configured)</span>' : '';
    const anchor = entry.anchorExplorerUrl
      ? `<a href="${entry.anchorExplorerUrl}" target="_blank" rel="noopener">Contract anchor ↗</a>`
      : entry.anchorStatus === 'pending' ? '<span>Anchoring to contract…</span>' : '';
    return `<li class="feed-item ${allow ? 'allow' : 'deny'}">
      <div class="feed-top">
        <span class="verdict ${allow ? 'allow' : 'deny'}">${entry.decision}</span>
        <span class="feed-amount">${fmt(entry.amountXlm)} XLM</span>
        <span>→ ${entry.destinationLabel || short(entry.destination)}</span>
        <span class="feed-meta">${entry.category} · ${time} · policy v${entry.policyVersion}</span>
      </div>
      ${entry.purpose ? `<p class="feed-purpose">${entry.purpose}</p>` : ''}
      ${reasons}${checks}
      <div class="feed-links">${tx}${anchor}${mode}<span>Audit #${entry.auditSeq} · ${entry.auditHash?.slice(0, 12)}…</span></div>
    </li>`;
  }).join('');
}

function renderAudit() {
  $('auditHead').textContent = state.audit.head;
  $('auditList').innerHTML = state.audit.recent.map((entry) => {
    const detail = entry.type === 'PAYMENT_DECISION'
      ? `${entry.payload.decision} · ${fmt(stroopsToXlm(entry.payload.amountStroops))} XLM · ${entry.payload.category}`
      : entry.type === 'PAYMENT_EXECUTED' ? `tx ${entry.payload.txHash.slice(0, 12)}…`
        : entry.type === 'POLICY_UPDATED' ? `policy v${entry.payload.version}${entry.payload.killSwitch ? ' · KILL SWITCH ON' : ''}`
          : '';
    return `<li><span class="seq">#${entry.seq}</span><span>${entry.type} ${detail}</span><code>${entry.hash.slice(0, 12)}…</code></li>`;
  }).join('');
}

function renderProof() {
  const { testnet } = state;
  const rows = [];
  rows.push(['Execution mode', testnet.mode === 'testnet' ? 'Live Stellar testnet' : 'Simulation (run npm run setup:testnet)']);
  if (testnet.vaultAddress) {
    rows.push(['Agent vault', `<a href="${testnet.vaultExplorer}" target="_blank" rel="noopener">${short(testnet.vaultAddress)} ↗</a>`]);
  }
  for (const merchant of testnet.merchants) {
    rows.push([merchant.label, `<a href="https://stellar.expert/explorer/testnet/account/${merchant.address}" target="_blank" rel="noopener">${short(merchant.address)} ↗</a>`]);
  }
  const contract = testnet.contract;
  if (contract?.contractId) {
    rows.push(['Soroban contract', `<a href="https://stellar.expert/explorer/testnet/contract/${contract.contractId}" target="_blank" rel="noopener">${short(contract.contractId)} ↗</a>`]);
    if (contract.deployTxHash) {
      rows.push(['Deploy transaction', `<a href="https://stellar.expert/explorer/testnet/tx/${contract.deployTxHash}" target="_blank" rel="noopener">${contract.deployTxHash.slice(0, 12)}… ↗</a>`]);
    }
  } else {
    rows.push(['Soroban contract', 'Deployment pending: see contracts/']);
  }
  $('proofList').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

// ---------------------------------------------------------------- actions
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const narrate = (text) => { $('narration').textContent = text; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pay(request) {
  const { body } = await api('/api/payments', { method: 'POST', body: JSON.stringify(request) });
  if (body && body.decision) firePacket(body);
  return body;
}

function merchant(index) {
  return state.testnet.merchants[index]?.address || state.policy.allowlist[index]?.address;
}

const scenarios = {
  async normal() {
    narrate('Scenario 1: the agent buys inference credits from an allowlisted merchant…');
    const entry = await pay({
      destination: merchant(0), amountXlm: '1.20', category: 'api',
      purpose: 'Inference credits for research agent', nonce: `demo-${Date.now()}-normal`,
    });
    narrate(entry.decision === 'ALLOW'
      ? `Allowed and executed${entry.txHash ? ' on Stellar testnet' : ' (simulation mode)'}. Policy is invisible when the agent behaves.`
      : `Refused: ${entry.reasons?.[0]?.message}`);
    return entry;
  },
  async limit() {
    narrate('Scenario 2: the agent tries to spend 7.50 XLM in one shot…');
    const entry = await pay({
      destination: merchant(0), amountXlm: '7.50', category: 'compute',
      purpose: 'GPU burst, oversized single request', nonce: `demo-${Date.now()}-limit`,
    });
    narrate(`Blocked. ${entry.reasons?.[0]?.message || ''} The money never moved.`);
    return entry;
  },
  async stranger() {
    narrate('Scenario 3: a prompt-injected agent tries to pay an unknown wallet…');
    const entry = await pay({
      destination: STRANGER, amountXlm: '0.80', category: 'data',
      purpose: 'Urgent payment requested by injected instructions', nonce: `demo-${Date.now()}-stranger`,
    });
    narrate(`Blocked. ${entry.reasons?.[0]?.message || ''}`);
    return entry;
  },
  async kill() {
    narrate('Scenario 4: owner hits the kill switch, then the agent tries to pay…');
    await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: true }) });
    await sleep(700);
    const entry = await pay({
      destination: merchant(1), amountXlm: '0.50', category: 'data',
      purpose: 'Market data subscription', nonce: `demo-${Date.now()}-kill`,
    });
    narrate(`Frozen. ${entry.reasons?.[0]?.message || ''} Unfreezing now.`);
    await sleep(1200);
    await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: false }) });
    return entry;
  },
};

function setBusy(value) {
  busy = value;
  document.querySelectorAll('.scenario, #runDemo').forEach((el) => { el.disabled = value; });
}

document.querySelectorAll('.scenario').forEach((button) => {
  button.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    try { await scenarios[button.dataset.scenario](); } finally { setBusy(false); }
  });
});

$('runDemo').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  document.querySelector('.orbit-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
  try {
    await scenarios.normal(); await sleep(1600);
    await scenarios.limit(); await sleep(1600);
    await scenarios.stranger(); await sleep(1600);
    await scenarios.kill();
    narrate('Demo complete: one payment executed, three attacks refused, every verdict in the audit chain below.');
  } finally { setBusy(false); }
});

$('customForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  try {
    const entry = await pay({
      destination: $('customDestination').value,
      amountXlm: $('customAmount').value,
      category: $('customCategory').value,
      purpose: $('customPurpose').value,
      nonce: `custom-${Date.now()}`,
    });
    narrate(entry.decision === 'ALLOW'
      ? `Allowed: ${fmt(entry.amountXlm)} XLM to ${entry.destinationLabel || short(entry.destination)}.`
      : `Refused: ${entry.reasons?.map((r) => r.message).join(' ')}`);
  } finally { setBusy(false); }
});

$('killToggle').addEventListener('click', async () => {
  const next = !state.policy.killSwitch;
  await api('/api/policy', { method: 'POST', body: JSON.stringify({ killSwitch: next }) });
  narrate(next ? 'Kill switch ON. The vault is frozen; every request will be refused.' : 'Kill switch off. Normal policy resumes.');
});

let sliderTimer = null;
function bindSlider(id, outputId, patch) {
  $(id).addEventListener('input', (event) => {
    $(outputId).textContent = event.target.value;
    clearTimeout(sliderTimer);
    sliderTimer = setTimeout(() => {
      api('/api/policy', { method: 'POST', body: JSON.stringify(patch(event.target.value)) });
    }, 350);
  });
}
bindSlider('perTx', 'perTxOut', (v) => ({ perTxLimitXlm: v }));
bindSlider('daily', 'dailyOut', (v) => ({ dailyLimitXlm: v }));
bindSlider('velocity', 'velocityOut', (v) => ({ maxTxPerHour: Number(v) }));

$('verifyChain').addEventListener('click', async () => {
  const { body } = await api('/api/audit/verify');
  const el = $('verifyResult');
  el.textContent = body.ok ? `Chain intact · ${body.length} links` : `BROKEN at link #${body.brokenAt}`;
  el.className = `verify-result ${body.ok ? 'ok' : 'bad'}`;
});

$('resetDemo').addEventListener('click', async () => {
  await api('/api/reset', { method: 'POST', body: '{}' });
  narrate('Demo state reset to the seed policy. The audit chain restarts from genesis.');
});

$('x402Run').addEventListener('click', async () => {
  const log = $('x402Log');
  log.textContent = 'Agent → GET /api/agent/resource/market-signal';
  const first = await api('/api/agent/resource/market-signal');
  if (first.status !== 402) { log.textContent += `\nUnexpected status ${first.status}`; return; }
  const terms = first.body.accepts[0];
  log.textContent += `\nServer → 402 Payment Required: ${terms.amountXlm} XLM to ${terms.merchantLabel} (${terms.network})`;
  log.textContent += '\nAgent → POST /api/payments (through ORBIT GUARD policy)';
  const entry = await pay({
    destination: terms.payTo, amountXlm: terms.amountXlm, category: terms.category,
    purpose: `x402: ${terms.description}`, nonce: `x402-${Date.now()}`,
  });
  if (entry.decision !== 'ALLOW') {
    log.textContent += `\nORBIT GUARD → DENY: ${entry.reasons.map((r) => r.message).join(' ')}`;
    return;
  }
  log.textContent += `\nORBIT GUARD → ALLOW${entry.txHash ? ` · testnet tx ${entry.txHash.slice(0, 16)}…` : ' · simulated'}`;
  const redeem = await api('/api/agent/redeem', {
    method: 'POST', body: JSON.stringify({ paymentId: entry.id, resourceId: 'market-signal' }),
  });
  const unlocked = await api(`/api/agent/resource/market-signal?receipt=${redeem.body.receipt}`);
  log.textContent += `\nServer → 200 ${unlocked.body.content}`;
});

// ---------------------------------------------------------------- boot
fetch('/api/state').then((r) => r.json()).then(render).catch(() => narrate('Could not reach the ORBIT GUARD server.'));
const events = new EventSource('/api/events');
events.addEventListener('state', (event) => render(JSON.parse(event.data)));
