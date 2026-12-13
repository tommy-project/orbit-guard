// One-time Stellar testnet setup for ORBIT GUARD.
//
// Creates three throwaway testnet accounts (agent vault + two merchants),
// funds them with Friendbot, writes public addresses to
// config/testnet-accounts.json (safe to commit) and secrets to .env.local
// (gitignored, never commit). Re-running is safe: existing .env.local is kept
// unless --force is passed.
//
// Usage: npm run setup:testnet [-- --force]

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.env.local');
const configPath = join(root, 'config', 'testnet-accounts.json');
const force = process.argv.includes('--force');

if (existsSync(envPath) && !force) {
  console.log('.env.local already exists. Pass --force to regenerate testnet accounts.');
  process.exit(0);
}

const roles = [
  ['ORBIT_VAULT', 'Agent Vault'],
  ['MERCHANT_API', 'Nebula API Co.'],
  ['MERCHANT_DATA', 'Pulsar Data Market'],
];

async function fund(address) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${address}: HTTP ${res.status}`);
  return res.json();
}

const accounts = {};
const envLines = ['# ORBIT GUARD testnet secrets. Throwaway testnet keys only. NEVER commit.'];
for (const [key, label] of roles) {
  const kp = Keypair.random();
  process.stdout.write(`Funding ${label} ${kp.publicKey()} ... `);
  await fund(kp.publicKey());
  console.log('ok');
  accounts[key] = { label, address: kp.publicKey() };
  envLines.push(`${key}_SECRET=${kp.secret()}`);
}

mkdirSync(dirname(configPath), { recursive: true });
writeFileSync(configPath, JSON.stringify({
  network: 'testnet',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  createdAt: new Date().toISOString(),
  accounts,
}, null, 2) + '\n');
writeFileSync(envPath, envLines.join('\n') + '\n', { mode: 0o600 });
console.log(`\nPublic accounts written to config/testnet-accounts.json`);
console.log(`Secrets written to .env.local (mode 600, gitignored).`);
