// Browser QA: desktop + mobile screenshots and console-error capture.
// Requires a running server (npm start) and playwright-core with a Chromium
// binary. Set CHROME_PATH if the default search misses your install.
//
// Usage: node scripts/qa-screenshots.mjs [outputDir]

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { chromium } from 'playwright-core';

const base = process.env.ORBIT_GUARD_URL || 'http://localhost:4173';
const outDir = process.argv[2] || 'docs/screenshots';
mkdirSync(outDir, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      const candidate = join(cache, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (existsSync(candidate)) return candidate;
      const full = join(cache, dir, 'chrome-linux', 'chrome');
      if (existsSync(full)) return full;
    }
  }
  return undefined;
}

const browser = await chromium.launch({ executablePath: findChrome() });
const errors = [];

async function shoot(name, viewport, action) {
  const page = await browser.newPage({ viewport });
  page.on('console', (msg) => {
    // A 403 from /api/payments is a policy DENY verdict, not a page error.
    if (msg.type() === 'error' && !msg.text().includes('status of 403')) {
      errors.push(`${name}: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => errors.push(`${name}: ${err.message}`));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  if (action) await action(page);
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: name.includes('full') });
  console.log(`saved ${join(outDir, `${name}.png`)}`);
  await page.close();
}

await shoot('desktop-hero', { width: 1440, height: 900 });
await shoot('desktop-full', { width: 1440, height: 900 });
await shoot('mobile-hero', { width: 390, height: 844 });
await shoot('desktop-demo', { width: 1440, height: 900 }, async (page) => {
  await page.click('[data-scenario="stranger"]');
  await page.waitForTimeout(1500);
});

await browser.close();
if (errors.length) {
  console.error('Console errors:\n' + errors.join('\n'));
  process.exit(1);
}
console.log('No console errors.');
