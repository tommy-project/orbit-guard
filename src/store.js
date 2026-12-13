// Tiny JSON persistence with atomic writes. One file, no database to install:
// judges can clone, run, and read the exact state the dashboard shows.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AuditLog } from './audit.js';
import { defaultPolicy } from './policy.js';

export class Store {
  constructor(filePath, seedAllowlist = []) {
    this.filePath = filePath;
    this.seedAllowlist = seedAllowlist;
    this.state = this.#load();
    this.audit = new AuditLog(this.state.audit);
  }

  #load() {
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (parsed && parsed.policy && Array.isArray(parsed.ledger)) return parsed;
      } catch {
        // Corrupt state falls through to a fresh seed rather than crashing.
      }
    }
    return { policy: defaultPolicy(this.seedAllowlist), ledger: [], audit: [] };
  }

  save() {
    this.state.audit = this.audit.entries;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.filePath);
  }

  reset() {
    this.state = { policy: defaultPolicy(this.seedAllowlist), ledger: [], audit: [] };
    this.audit = new AuditLog([]);
    this.audit.append('SYSTEM_RESET', { note: 'Demo state reset to seed policy.' });
    this.save();
  }
}
