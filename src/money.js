// Exact money handling for Stellar amounts.
// 1 XLM = 10,000,000 stroops. All policy math is done in BigInt stroops so
// there is never floating-point drift on a limit boundary.

export const STROOPS_PER_XLM = 10_000_000n;

/**
 * Convert an XLM amount (string or number, max 7 decimal places) to stroops.
 * Throws on anything that cannot be represented exactly.
 */
export function xlmToStroops(value) {
  if (typeof value === 'bigint') return value;
  const text = String(value).trim();
  if (!/^-?\d+(\.\d{1,7})?$/.test(text)) {
    throw new Error(`Invalid XLM amount: ${value}`);
  }
  const negative = text.startsWith('-');
  const [whole, frac = ''] = text.replace('-', '').split('.');
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0') || '0');
  return negative ? -stroops : stroops;
}

/** Convert stroops (BigInt or integer string) to a trimmed XLM decimal string. */
export function stroopsToXlm(stroops) {
  const value = BigInt(stroops);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}${frac ? '.' + frac : ''}`;
}

/** Human display: up to 4 decimals, thousands separators. */
export function formatXlm(stroops) {
  const [whole, frac = ''] = stroopsToXlm(stroops).split('.');
  const grouped = Number(whole).toLocaleString('en-US');
  const trimmed = frac.slice(0, 4).replace(/0+$/, '');
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}
