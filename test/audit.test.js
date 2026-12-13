import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, GENESIS_HASH } from '../src/audit.js';

test('chain links genesis to head and verifies clean', () => {
  const log = new AuditLog();
  const a = log.append('BOOT', { n: 1 }, '2026-12-13T00:00:00Z');
  const b = log.append('PAYMENT_DECISION', { decision: 'ALLOW' }, '2026-12-13T00:01:00Z');
  assert.equal(a.prevHash, GENESIS_HASH);
  assert.equal(b.prevHash, a.hash);
  assert.equal(log.head, b.hash);
  assert.deepEqual(log.verify(), { ok: true, brokenAt: null, length: 2, head: b.hash });
});

test('tampering with a historical entry breaks verification at that link', () => {
  const log = new AuditLog();
  log.append('PAYMENT_DECISION', { amount: '100', decision: 'DENY' });
  log.append('PAYMENT_DECISION', { amount: '200', decision: 'ALLOW' });
  log.entries[0].payload.decision = 'ALLOW'; // rewrite history
  const result = log.verify();
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 1);
});

test('deleting an entry breaks the chain', () => {
  const log = new AuditLog();
  log.append('A', {});
  log.append('B', {});
  log.append('C', {});
  log.entries.splice(1, 1);
  assert.equal(log.verify().ok, false);
});

test('empty log verifies with genesis head', () => {
  const log = new AuditLog();
  assert.equal(log.head, GENESIS_HASH);
  assert.equal(log.verify().ok, true);
});
