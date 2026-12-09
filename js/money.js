// Decimal-safe money math. All amounts are integers in MINOR units (cents etc.).
// Quantities are integer thousandths ("milli"), percentages are integer
// thousandths of a percent (7.25% -> 7250). Products use BigInt with
// round-half-away-from-zero so nothing ever goes through binary floating point.

export const LIMITS = Object.freeze({
  MAX_MINOR: 1e13, // 100 billion with 2 decimals; well under 2^53
  MAX_QTY_MILLI: 1e9, // quantity up to 1,000,000
  MAX_PCT_MILLI: 100000, // 100%
  QTY_DECIMALS: 3,
  PCT_DECIMALS: 3,
});

/** Integer division of BigInts with half-away-from-zero rounding. */
export function divRound(num, den) {
  if (den === 0n) return 0n;
  const neg = (num < 0n) !== (den < 0n);
  const n = num < 0n ? -num : num;
  const d = den < 0n ? -den : den;
  const q = n / d;
  const r = n % d;
  const res = r * 2n >= d ? q + 1n : q;
  return neg ? -res : res;
}

/** round(a * b / d) for integers, exact. Returns Number. */
export function mulDiv(a, b, d) {
  return Number(divRound(BigInt(a) * BigInt(b), BigInt(d)));
}

const currencyDigitCache = new Map();
/** Number of minor-unit digits for a currency (JPY 0, USD 2, KWD 3). */
export function currencyDigits(currency) {
  if (currencyDigitCache.has(currency)) return currencyDigitCache.get(currency);
  let d = 2;
  try {
    d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch { /* invalid currency -> 2 */ }
  d = Math.min(4, Math.max(0, d | 0));
  currencyDigitCache.set(currency, d);
  return d;
}

/**
 * Parse a user-typed non-negative decimal into a scaled integer.
 * Accepts "1234", "1234.5", "1234,5", "1,234.50", "1 234,50". Rounds extra decimals half-up.
 * Returns null when invalid or out of range.
 */
export function parseScaled(input, decimals, max) {
  let s = String(input ?? '').trim().replace(/[\s\u00a0\u202f']/g, '');
  if (s === '') return 0;
  if (s.length > 30) return null;
  // Work out which of "." / "," is the decimal separator: the LAST one present
  // is decimal if it's followed by something other than exactly 3 digits or both are present.
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let decSep = '';
  if (lastDot >= 0 && lastComma >= 0) decSep = lastDot > lastComma ? '.' : ',';
  else if (lastDot >= 0) decSep = s.split('.').length > 2 ? '' : '.';
  else if (lastComma >= 0) decSep = s.split(',').length > 2 || /^\d{1,3},\d{3}$/.test(s) ? '' : ',';
  let intPart = s;
  let fracPart = '';
  if (decSep) {
    const idx = s.lastIndexOf(decSep);
    intPart = s.slice(0, idx);
    fracPart = s.slice(idx + 1);
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) return null;
  if (intPart === '' && fracPart === '') return null;
  if (intPart.length > 15) return null;
  let scaled = BigInt(intPart || '0') * 10n ** BigInt(decimals);
  if (fracPart) {
    const keep = fracPart.slice(0, decimals).padEnd(decimals, '0');
    scaled += BigInt(keep || '0');
    const next = fracPart.charCodeAt(decimals);
    if (fracPart.length > decimals && next >= 53 /* '5' */) scaled += 1n;
  }
  if (scaled > BigInt(max)) return null;
  return Number(scaled);
}

/** Scaled integer -> plain decimal string ("1234.50"). */
export function scaledToString(value, decimals, trimZeros = false) {
  const neg = value < 0;
  let s = String(Math.abs(Math.trunc(value))).padStart(decimals + 1, '0');
  let out = decimals ? `${s.slice(0, -decimals)}.${s.slice(-decimals)}` : s;
  if (trimZeros && decimals) out = out.replace(/\.?0+$/, '');
  return (neg ? '-' : '') + out;
}

export const parseMoney = (input, digits) => parseScaled(input, digits, LIMITS.MAX_MINOR);
export const parseQty = (input) => parseScaled(input, LIMITS.QTY_DECIMALS, LIMITS.MAX_QTY_MILLI);
export const parsePct = (input) => parseScaled(input, LIMITS.PCT_DECIMALS, LIMITS.MAX_PCT_MILLI);

/**
 * Compute every total from a validated document. Pure and exact.
 * doc: { items:[{qty, price, discount, tax}], discount:{kind,value}, taxes:[{label,rate}], shipping, amountPaid, paidInFull, type }
 */
export function computeTotals(doc) {
  const lines = doc.items.map((it) => {
    const gross = mulDiv(it.qty, it.price, 1000);
    const disc = mulDiv(gross, it.discount, 100000);
    const net = gross - disc;
    return { gross, disc, net, taxRate: it.tax };
  });
  const subtotal = lines.reduce((a, l) => a + l.net, 0);
  let discount = 0;
  if (doc.discount.kind === 'pct') discount = mulDiv(subtotal, doc.discount.value, 100000);
  else discount = Math.min(doc.discount.value, Math.max(0, subtotal));
  const taxable = subtotal - discount;

  // Item taxes are charged on each line's share of the discounted subtotal.
  const lineTaxByRate = new Map();
  let lineTax = 0;
  for (const l of lines) {
    if (!l.taxRate || subtotal <= 0) { l.tax = 0; continue; }
    // tax = net * (taxable/subtotal) * rate/100000
    l.tax = Number(divRound(BigInt(l.net) * BigInt(taxable) * BigInt(l.taxRate), BigInt(subtotal) * 100000n));
    lineTax += l.tax;
    lineTaxByRate.set(l.taxRate, (lineTaxByRate.get(l.taxRate) ?? 0) + l.tax);
  }
  const taxes = doc.taxes.map((t) => ({ label: t.label, rate: t.rate, amount: mulDiv(taxable, t.rate, 100000) }));
  const globalTax = taxes.reduce((a, t) => a + t.amount, 0);
  const shipping = doc.shipping;
  const total = taxable + lineTax + globalTax + shipping;
  let paid = 0;
  if (doc.type !== 'quote') paid = doc.paidInFull ? total : Math.min(doc.amountPaid, Math.max(total, 0));
  return {
    lines,
    subtotal,
    discount,
    taxable,
    lineTax,
    lineTaxes: [...lineTaxByRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, amount]) => ({ rate, amount })),
    taxes,
    shipping,
    total,
    paid,
    balance: total - paid,
  };
}

const fmtCache = new Map();
function getFormatter(locale, currency, digits, { latn = false, code = false } = {}) {
  const key = `${locale}|${currency}|${digits}|${latn}|${code}`;
  let f = fmtCache.get(key);
  if (!f) {
    const opts = { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits };
    if (latn) opts.numberingSystem = 'latn';
    if (code) opts.currencyDisplay = 'code';
    try { f = new Intl.NumberFormat(locale, opts); } catch { f = new Intl.NumberFormat('en-US', opts); }
    fmtCache.set(key, f);
  }
  return f;
}

/** Format integer minor units as a localized currency string. */
export function formatMoney(minor, currency, locale, opts = {}) {
  const digits = currencyDigits(currency);
  const str = scaledToString(minor, digits);
  const f = getFormatter(locale, currency, digits, opts);
  // Intl accepts decimal strings exactly in modern engines; older ones coerce to Number (fine for display).
  return f.format(str);
}

export function formatPct(milli, locale, latn = false) {
  const v = scaledToString(milli, 3, true);
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 3, ...(latn ? { numberingSystem: 'latn' } : {}) }).format(v) + '%';
  } catch { return `${v}%`; }
}

export function formatQty(milli, locale, latn = false) {
  const v = scaledToString(milli, 3, true);
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 3, ...(latn ? { numberingSystem: 'latn' } : {}) }).format(v);
  } catch { return v; }
}
