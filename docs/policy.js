// ORBIT GUARD policy engine.
//
// Pure, deterministic evaluation of an agent payment request against a
// spending policy. No I/O, no clock access except the injected `now`, so
// every rule is unit-testable and the same code path serves the dashboard,
// the API, and the demo scenarios.
//
// Design rule: deny by default. A request is allowed only when every check
// passes; every failed check contributes a machine-readable reason code and
// a human sentence a judge (or an auditor) can read in one glance.

import { xlmToStroops, stroopsToXlm } from './money.js';

export const CATEGORIES = ['api', 'data', 'compute', 'subscription', 'other'];

const ADDRESS_RE = /^G[A-Z2-7]{55}$/;

export function isValidStellarAddress(address) {
  return typeof address === 'string' && ADDRESS_RE.test(address);
}

/** Default policy used on first boot and by the one-click demo reset. */
export function defaultPolicy(allowlist = []) {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    killSwitch: false,
    perTxLimitStroops: xlmToStroops('5').toString(),
    dailyLimitStroops: xlmToStroops('20').toString(),
    categoryDailyLimitsStroops: {
      api: xlmToStroops('8').toString(),
      data: xlmToStroops('6').toString(),
      compute: xlmToStroops('10').toString(),
      subscription: xlmToStroops('4').toString(),
      other: xlmToStroops('2').toString(),
    },
    maxTxPerHour: 20,
    allowlist,
  };
}

/** Validate and normalise a policy patch from the API. Throws on bad input. */
export function applyPolicyPatch(policy, patch) {
  const next = structuredClone(policy);
  if (patch.killSwitch !== undefined) {
    if (typeof patch.killSwitch !== 'boolean') throw new Error('killSwitch must be a boolean');
    next.killSwitch = patch.killSwitch;
  }
  for (const field of ['perTxLimitXlm', 'dailyLimitXlm']) {
    if (patch[field] !== undefined) {
      const stroops = xlmToStroops(patch[field]);
      if (stroops < 0n) throw new Error(`${field} cannot be negative`);
      next[field.replace('Xlm', 'Stroops')] = stroops.toString();
    }
  }
  if (patch.categoryDailyLimitsXlm !== undefined) {
    for (const [category, value] of Object.entries(patch.categoryDailyLimitsXlm)) {
      if (!CATEGORIES.includes(category)) throw new Error(`Unknown category: ${category}`);
      const stroops = xlmToStroops(value);
      if (stroops < 0n) throw new Error(`Category limit for ${category} cannot be negative`);
      next.categoryDailyLimitsStroops[category] = stroops.toString();
    }
  }
  if (patch.maxTxPerHour !== undefined) {
    if (!Number.isInteger(patch.maxTxPerHour) || patch.maxTxPerHour < 0 || patch.maxTxPerHour > 10000) {
      throw new Error('maxTxPerHour must be an integer between 0 and 10000');
    }
    next.maxTxPerHour = patch.maxTxPerHour;
  }
  if (patch.allowlist !== undefined) {
    if (!Array.isArray(patch.allowlist)) throw new Error('allowlist must be an array');
    next.allowlist = patch.allowlist.map((entry) => {
      if (!isValidStellarAddress(entry?.address)) {
        throw new Error(`Invalid allowlist address: ${entry?.address}`);
      }
      return { address: entry.address, label: String(entry.label || 'Unnamed').slice(0, 60) };
    });
  }
  next.version = policy.version + 1;
  next.updatedAt = new Date().toISOString();
  return next;
}

function utcDayKey(date) {
  return date.toISOString().slice(0, 10);
}

/**
 * Spend summary derived from the ledger. Only approved payments count;
 * denied attempts never consume budget (that would let an attacker DoS the
 * agent by spamming requests that get refused).
 */
export function summariseSpend(ledger, now = new Date()) {
  const today = utcDayKey(now);
  const hourAgo = now.getTime() - 60 * 60 * 1000;
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0n]));
  let todayTotal = 0n;
  let lastHourCount = 0;
  for (const entry of ledger) {
    if (entry.decision !== 'ALLOW') continue;
    const ts = new Date(entry.ts);
    if (utcDayKey(ts) === today) {
      const amount = BigInt(entry.amountStroops);
      todayTotal += amount;
      if (byCategory[entry.category] !== undefined) byCategory[entry.category] += amount;
    }
    if (ts.getTime() >= hourAgo) lastHourCount += 1;
  }
  return { todayTotal, byCategory, lastHourCount };
}

/**
 * Evaluate one payment request.
 *
 * @param {object} policy
 * @param {object} request {destination, amountXlm|amountStroops, category, nonce}
 * @param {object} context {ledger, now, vaultAddress}
 * @returns {{decision:'ALLOW'|'DENY', amountStroops:string, checks:Array, reasons:Array}}
 */
export function evaluatePayment(policy, request, context = {}) {
  const now = context.now ?? new Date();
  const ledger = context.ledger ?? [];
  const checks = [];
  const reasons = [];
  const check = (name, pass, detail, code) => {
    checks.push({ name, pass, detail });
    if (!pass) reasons.push({ code, message: detail });
    return pass;
  };

  let amount = null;
  try {
    amount = request.amountStroops !== undefined
      ? BigInt(request.amountStroops)
      : xlmToStroops(request.amountXlm);
  } catch {
    amount = null;
  }

  check('Kill switch', !policy.killSwitch,
    policy.killSwitch ? 'Kill switch is ON. All agent payments are frozen.' : 'Kill switch is off.',
    'KILL_SWITCH');

  check('Amount', amount !== null && amount > 0n,
    amount === null ? 'Amount is not a valid XLM value.'
      : amount <= 0n ? 'Amount must be greater than zero.'
        : `Amount is ${stroopsToXlm(amount)} XLM.`,
    'INVALID_AMOUNT');

  const destinationValid = isValidStellarAddress(request.destination);
  check('Destination format', destinationValid,
    destinationValid ? 'Destination is a valid Stellar address.' : 'Destination is not a valid Stellar address.',
    'INVALID_DESTINATION');

  if (context.vaultAddress && request.destination === context.vaultAddress) {
    check('Self-payment', false, 'Agent tried to pay its own vault. Refused.', 'SELF_PAYMENT');
  }

  const allowlisted = policy.allowlist.find((e) => e.address === request.destination);
  check('Allowlist', Boolean(allowlisted),
    allowlisted ? `Destination is allowlisted as "${allowlisted.label}".`
      : 'Destination is not on the allowlist. Unknown recipients never get paid.',
    'NOT_ALLOWLISTED');

  const categoryValid = CATEGORIES.includes(request.category);
  check('Category', categoryValid,
    categoryValid ? `Category "${request.category}" is recognised.` : `Unknown category "${request.category}".`,
    'INVALID_CATEGORY');

  if (request.nonce) {
    const replay = ledger.some((e) => e.nonce === request.nonce && e.decision === 'ALLOW');
    check('Replay protection', !replay,
      replay ? 'This payment nonce was already approved once. Replay refused.'
        : 'Nonce has not been used before.',
      'DUPLICATE_NONCE');
  }

  if (amount !== null && amount > 0n) {
    const perTx = BigInt(policy.perTxLimitStroops);
    check('Per-transaction limit', amount <= perTx,
      amount <= perTx
        ? `${stroopsToXlm(amount)} XLM is within the ${stroopsToXlm(perTx)} XLM per-transaction limit.`
        : `${stroopsToXlm(amount)} XLM exceeds the ${stroopsToXlm(perTx)} XLM per-transaction limit.`,
      'PER_TX_LIMIT');

    const spend = summariseSpend(ledger, now);
    const daily = BigInt(policy.dailyLimitStroops);
    check('Daily budget', spend.todayTotal + amount <= daily,
      spend.todayTotal + amount <= daily
        ? `Daily spend would be ${stroopsToXlm(spend.todayTotal + amount)} of ${stroopsToXlm(daily)} XLM.`
        : `Daily budget exhausted: ${stroopsToXlm(spend.todayTotal)} of ${stroopsToXlm(daily)} XLM already spent today.`,
      'DAILY_LIMIT');

    if (categoryValid) {
      const cap = BigInt(policy.categoryDailyLimitsStroops[request.category]);
      const used = spend.byCategory[request.category];
      check(`Category budget (${request.category})`, used + amount <= cap,
        used + amount <= cap
          ? `${request.category} spend would be ${stroopsToXlm(used + amount)} of ${stroopsToXlm(cap)} XLM today.`
          : `${request.category} budget exhausted: ${stroopsToXlm(used)} of ${stroopsToXlm(cap)} XLM already spent today.`,
        'CATEGORY_LIMIT');
    }

    check('Velocity', spend.lastHourCount < policy.maxTxPerHour,
      spend.lastHourCount < policy.maxTxPerHour
        ? `${spend.lastHourCount} approved payments in the last hour (max ${policy.maxTxPerHour}).`
        : `Velocity limit hit: ${spend.lastHourCount} approved payments in the last hour (max ${policy.maxTxPerHour}).`,
      'VELOCITY_LIMIT');
  }

  return {
    decision: reasons.length === 0 ? 'ALLOW' : 'DENY',
    amountStroops: amount === null ? '0' : amount.toString(),
    destinationLabel: allowlisted?.label ?? null,
    checks,
    reasons,
    policyVersion: policy.version,
    evaluatedAt: now.toISOString(),
  };
}
