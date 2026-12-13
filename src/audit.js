// Append-only, hash-chained audit log.
//
// Every policy change and every payment decision is recorded as a link in a
// SHA-256 chain: hash = sha256(prevHash + canonical(entry)). Editing or
// deleting any historical entry breaks every later link, which the verify
// endpoint (and the dashboard) can detect in one pass. The chain head can
// additionally be anchored on Stellar testnet via the Soroban contract.

import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function hashEntry(prevHash, entry) {
  return createHash('sha256').update(prevHash + canonical(entry)).digest('hex');
}

export class AuditLog {
  constructor(entries = []) {
    this.entries = entries;
  }

  get head() {
    return this.entries.length ? this.entries[this.entries.length - 1].hash : GENESIS_HASH;
  }

  append(type, payload, ts = new Date().toISOString()) {
    const base = { seq: this.entries.length + 1, ts, type, payload, prevHash: this.head };
    const entry = { ...base, hash: hashEntry(base.prevHash, base) };
    this.entries.push(entry);
    return entry;
  }

  /** Recompute the whole chain. Returns {ok, brokenAt} where brokenAt is a seq. */
  verify() {
    let prevHash = GENESIS_HASH;
    for (const entry of this.entries) {
      const { hash, ...base } = entry;
      if (base.prevHash !== prevHash) return { ok: false, brokenAt: entry.seq };
      if (hashEntry(prevHash, base) !== hash) return { ok: false, brokenAt: entry.seq };
      prevHash = hash;
    }
    return { ok: true, brokenAt: null, length: this.entries.length, head: prevHash };
  }
}
