// Node test runner (no dependencies): node tests/run.mjs
// Covers money math, strict schema validation and share-link encode/decode.
import assert from 'node:assert/strict';
import { parseMoney, parseQty, parsePct, computeTotals, formatMoney, scaledToString, currencyDigits, divRound } from '../js/money.js';
import { validateDocument, defaultDocument, parseDocumentJSON, ValidationError } from '../js/schema.js';
import { buildShareLink, decodeShareHash } from '../js/share.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

const PNG_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

console.log('money');
await test('parse money with dot/comma/thousands', () => {
  assert.equal(parseMoney('10.5', 2), 1050);
  assert.equal(parseMoney('10,5', 2), 1050);
  assert.equal(parseMoney('1,234.56', 2), 123456);
  assert.equal(parseMoney('1.234,56', 2), 123456);
  assert.equal(parseMoney('1 234,56', 2), 123456);
  assert.equal(parseMoney('1,234', 2), 123400);
  assert.equal(parseMoney('0.005', 2), 1); // half-up
  assert.equal(parseMoney('0.004', 2), 0);
  assert.equal(parseMoney('', 2), 0);
  assert.equal(parseMoney('abc', 2), null);
  assert.equal(parseMoney('-5', 2), null);
  assert.equal(parseMoney('1e5', 2), null);
  assert.equal(parseMoney('99999999999999999', 2), null);
  assert.equal(parseMoney('1500', 0), 1500);
});
await test('parse qty / pct', () => {
  assert.equal(parseQty('2.5'), 2500);
  assert.equal(parseQty('1000001'), null);
  assert.equal(parsePct('7.25'), 7250);
  assert.equal(parsePct('100.001'), null);
});
await test('0.1 + 0.2 style sums are exact', () => {
  const d = defaultDocument('2026-01-01', '');
  d.items = [{ desc: 'a', qty: 1000, price: 10, discount: 0, tax: 0 }, { desc: 'b', qty: 1000, price: 20, discount: 0, tax: 0 }];
  assert.equal(computeTotals(d).total, 30);
});
await test('line discount, global discount, line + global tax, shipping, paid', () => {
  const d = defaultDocument('2026-01-01', '');
  d.items = [
    { desc: 'A', qty: 3000, price: 1999, discount: 10000, tax: 20000 }, // 3 x 19.99 = 59.97, -10% = 5.997->6.00 => 53.97, tax 20%
    { desc: 'B', qty: 1500, price: 1000, discount: 0, tax: 0 }, // 1.5 x 10 = 15.00
  ];
  d.discount = { kind: 'pct', value: 5000 }; // 5%
  d.taxes = [{ label: 'VAT', rate: 10000 }]; // 10%
  d.shipping = 500;
  d.amountPaid = 1000;
  const t = computeTotals(d);
  assert.equal(t.lines[0].gross, 5997);
  assert.equal(t.lines[0].disc, 600);
  assert.equal(t.lines[0].net, 5397);
  assert.equal(t.subtotal, 6897);
  assert.equal(t.discount, 345); // 344.85 -> 345
  assert.equal(t.taxable, 6552);
  // line tax on A's share: 5397 * 6552/6897 * 0.2 = 1025.4 -> 1025
  assert.equal(t.lineTax, 1025);
  assert.equal(t.taxes[0].amount, 655); // 655.2
  assert.equal(t.total, 6552 + 1025 + 655 + 500);
  assert.equal(t.paid, 1000);
  assert.equal(t.balance, t.total - 1000);
});
await test('quote ignores payments; receipt paid in full', () => {
  const d = defaultDocument('2026-01-01', '');
  d.items = [{ desc: 'x', qty: 1000, price: 5000, discount: 0, tax: 0 }];
  d.amountPaid = 100;
  d.type = 'quote';
  assert.equal(computeTotals(d).paid, 0);
  d.type = 'receipt';
  d.paidInFull = true;
  assert.equal(computeTotals(d).balance, 0);
});
await test('fixed discount cannot exceed subtotal', () => {
  const d = defaultDocument('2026-01-01', '');
  d.items = [{ desc: 'x', qty: 1000, price: 500, discount: 0, tax: 0 }];
  d.discount = { kind: 'amount', value: 99999 };
  assert.equal(computeTotals(d).total, 0);
});
await test('rounding helper', () => {
  assert.equal(divRound(5n, 2n), 3n);
  assert.equal(divRound(-5n, 2n), -3n);
  assert.equal(divRound(4n, 3n), 1n);
});
await test('currency digits + formatting', () => {
  assert.equal(currencyDigits('JPY'), 0);
  assert.equal(currencyDigits('KWD'), 3);
  assert.equal(scaledToString(123456, 2), '1234.56');
  assert.equal(scaledToString(5, 2), '0.05');
  assert.equal(formatMoney(123456, 'USD', 'en-US'), '$1,234.56');
  assert.equal(formatMoney(1500, 'JPY', 'en-US'), '¥1,500');
  assert.match(formatMoney(123456, 'EUR', 'de-DE'), /1\.234,56/);
  assert.equal(formatMoney(123456, 'INR', 'en-IN', { code: true }).replace(/\s/g, ' '), 'INR 1,234.56');
});

console.log('schema');
const valid = () => {
  const d = defaultDocument('2026-03-01', '2026-03-31');
  d.business.name = 'Acme';
  d.items = [{ desc: 'Work', qty: 2000, price: 15000, discount: 0, tax: 0 }];
  return d;
};
await test('default document is valid', () => { validateDocument(valid()); });
const rejects = (mutate, re) => () => {
  const d = valid();
  mutate(d);
  assert.throws(() => validateDocument(d), (e) => e instanceof ValidationError && (!re || re.test(e.message)));
};
await test('rejects unknown top-level key', rejects((d) => { d.evil = 1; }, /unknown key/));
await test('rejects unknown nested key', rejects((d) => { d.items[0].x = 1; }, /unknown key/));
await test('rejects __proto__ key from JSON', () => {
  assert.throws(() => parseDocumentJSON(JSON.stringify(valid()).replace('{', '{"__proto__":{"x":1},')), /unknown key/);
});
await test('rejects missing key', rejects((d) => { delete d.notes; }, /missing key/));
await test('rejects wrong types', rejects((d) => { d.shipping = '5'; }, /integer/));
await test('rejects floats in money', rejects((d) => { d.items[0].price = 1.5; }, /integer/));
await test('rejects out-of-range pct', rejects((d) => { d.items[0].tax = 100001; }, /range/));
await test('rejects long strings', rejects((d) => { d.notes = 'x'.repeat(2001); }, /too long/));
await test('rejects control/bidi chars', rejects((d) => { d.business.name = 'a\u202eb'; }, /control/));
await test('rejects bad dates', rejects((d) => { d.issueDate = '2026-02-30'; }, /real date/));
await test('rejects bad currency', rejects((d) => { d.currency = 'XYZ1'; }));
await test('rejects bad locale', rejects((d) => { d.locale = 'not a locale!'; }));
await test('rejects bad accent', rejects((d) => { d.accent = 'red;}'; }));
await test('rejects too many items', rejects((d) => { d.items = Array.from({ length: 101 }, () => ({ desc: '', qty: 0, price: 0, discount: 0, tax: 0 })); }, /at most/));
await test('rejects svg / non-image logos', rejects((d) => { d.logo = 'data:image/svg+xml;base64,PHN2Zz4='; }, /data URL/));
await test('rejects logo whose bytes are not PNG', rejects((d) => { d.logo = 'data:image/png;base64,/9j/4AAQSkZJRgABAQ=='; }, /does not match/));
await test('accepts real PNG logo + signature', () => { const d = valid(); d.logo = PNG_1x1; d.signature = PNG_1x1; validateDocument(d); });
await test('rejects arrays/null as objects', rejects((d) => { d.business = null; }, /object/));

console.log('share links');
await test('round-trip encode/decode', async () => {
  const d = valid();
  d.notes = 'Thanks! Ünïcödé ✓ 日本語';
  const { url, dropped } = await buildShareLink(d, 'http://127.0.0.1:8089/index.html');
  assert.deepEqual(dropped, []);
  const back = await decodeShareHash(url.slice(url.indexOf('#')));
  assert.deepEqual(back, d);
});
await test('drops big signature/logo and reports it', async () => {
  const d = valid();
  // ~100k chars of incompressible base64 behind a valid PNG header
  const { randomBytes } = await import('node:crypto');
  const noise = randomBytes(72000).toString('base64'); // 96000 chars, incompressible
  d.signature = `${PNG_1x1.slice(0, 40)}${noise.replace(/=+$/, '')}`;
  validateDocument(d);
  const { url, dropped } = await buildShareLink(d, 'http://x/');
  assert.deepEqual(dropped, ['signature']);
  const back = await decodeShareHash(url.slice(url.indexOf('#')));
  assert.equal(back.signature, '');
});
await test('rejects tampered / malicious hashes', async () => {
  await assert.rejects(decodeShareHash('#doc=z!!!!'), /invalid characters/);
  await assert.rejects(decodeShareHash('#doc=q' + 'A'.repeat(10)), /unknown format/);
  await assert.rejects(decodeShareHash('#doc=z' + 'A'.repeat(40000)), /length/);
  await assert.rejects(decodeShareHash('#doc=zAAAA'), /corrupted|JSON|UTF-8/);
  const evil = Buffer.from(JSON.stringify({ ...valid(), extra: '<img src=x onerror=alert(1)>' })).toString('base64url');
  await assert.rejects(decodeShareHash('#doc=j' + evil), /unknown key/);
});
await test('rejects decompression bombs', async () => {
  const big = new TextEncoder().encode(' '.repeat(5_000_000));
  const cs = new Blob([big]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const z = new Uint8Array(await new Response(cs).arrayBuffer());
  const hash = '#doc=z' + Buffer.from(z).toString('base64url');
  assert.ok(hash.length < 32768, `bomb hash length ${hash.length}`);
  await assert.rejects(decodeShareHash(hash), /more data than allowed/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
