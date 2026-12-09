// Live HTML preview of a document (3 templates). Built with createElement/textContent only.
import { el } from './utils.js';
import { computeTotals, formatMoney, formatPct, formatQty } from './money.js';

export function labelsFor(type) {
  switch (type) {
    case 'quote':
      return { title: 'Quote', number: 'Quote #', issue: 'Date', due: 'Valid until', billTo: 'Prepared for', total: 'Total', showPaid: false };
    case 'receipt':
      return { title: 'Receipt', number: 'Receipt #', issue: 'Payment date', due: '', billTo: 'Received from', total: 'Total', showPaid: true };
    default:
      return { title: 'Invoice', number: 'Invoice #', issue: 'Issue date', due: 'Due date', billTo: 'Bill to', total: 'Total', showPaid: true };
  }
}

export function formatDate(iso, locale, latn = false) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC', ...(latn ? { numberingSystem: 'latn' } : {}) })
      .format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return iso;
  }
}

/** Collect the printable lines of a party block. */
export function partyLines(p) {
  const lines = [];
  if (p.address) lines.push(...p.address.split('\n').map((s) => s.trim()).filter(Boolean));
  if (p.email) lines.push(p.email);
  if (p.phone) lines.push(p.phone);
  if (p.website) lines.push(p.website);
  if (p.taxId) lines.push(`Tax ID: ${p.taxId}`);
  return lines;
}

/** Everything the preview and the PDF need, computed once. */
export function present(doc, opts = {}) {
  const latn = !!opts.latn;
  const money = (v) => formatMoney(v, doc.currency, doc.locale, { latn, code: !!opts.code });
  const t = computeTotals(doc);
  const L = labelsFor(doc.type);
  const showDisc = doc.items.some((i) => i.discount > 0);
  const showTax = doc.items.some((i) => i.tax > 0);
  const rows = doc.items.map((it, i) => ({
    desc: it.desc || '—',
    qty: formatQty(it.qty, doc.locale, latn),
    price: money(it.price),
    discount: it.discount ? formatPct(it.discount, doc.locale, latn) : '',
    tax: it.tax ? formatPct(it.tax, doc.locale, latn) : '',
    amount: money(t.lines[i].net),
  }));
  const totals = [{ label: 'Subtotal', value: money(t.subtotal) }];
  if (t.discount) {
    totals.push({ label: doc.discount.kind === 'pct' ? `Discount (${formatPct(doc.discount.value, doc.locale, latn)})` : 'Discount', value: `−${money(t.discount)}` });
  }
  for (const lt of t.lineTaxes) totals.push({ label: `Item tax ${formatPct(lt.rate, doc.locale, latn)}`, value: money(lt.amount) });
  for (const tx of t.taxes) totals.push({ label: `${tx.label || 'Tax'} (${formatPct(tx.rate, doc.locale, latn)})`, value: money(tx.amount) });
  if (t.shipping) totals.push({ label: 'Shipping', value: money(t.shipping) });
  totals.push({ label: L.total, value: money(t.total), strong: true });
  if (L.showPaid && (t.paid || doc.type === 'receipt')) {
    totals.push({ label: 'Amount paid', value: `−${money(t.paid)}` });
    totals.push({ label: doc.type === 'receipt' ? 'Balance' : 'Balance due', value: money(t.balance), strong: true });
  }
  const meta = [{ label: L.number, value: doc.number || '—' }, { label: L.issue, value: formatDate(doc.issueDate, doc.locale, latn) }];
  if (L.due && doc.dueDate) meta.push({ label: L.due, value: formatDate(doc.dueDate, doc.locale, latn) });
  return {
    L, t, rows, totals, meta, showDisc, showTax,
    paid: doc.type !== 'quote' && t.total > 0 && t.balance <= 0,
    totalText: money(t.total),
    balanceText: money(t.balance),
  };
}

export function renderPreview(doc, host) {
  const P = present(doc);
  const sheet = el('article', { class: `sheet tpl-${doc.template}`, 'aria-label': `${P.L.title} preview` });
  sheet.style.setProperty('--accent', doc.accent);

  // Header
  const brand = el('div', { class: 'sheet-brand' });
  if (doc.logo) brand.append(el('img', { class: 'sheet-logo', src: doc.logo, alt: doc.business.name ? `${doc.business.name} logo` : 'Logo' }));
  brand.append(el('div', { class: 'sheet-bizname' }, doc.business.name || 'Your business'));
  const bizLines = el('div', { class: 'sheet-lines' });
  for (const line of partyLines(doc.business)) bizLines.append(el('div', {}, line));
  brand.append(bizLines);

  const titleBox = el('div', { class: 'sheet-titlebox' }, el('h2', { class: 'sheet-title' }, P.L.title));
  const meta = el('dl', { class: 'sheet-meta' });
  for (const m of P.meta) meta.append(el('dt', {}, m.label), el('dd', {}, m.value));
  titleBox.append(meta);
  sheet.append(el('header', { class: 'sheet-head' }, brand, titleBox));

  // Client
  const client = el('section', { class: 'sheet-client' }, el('div', { class: 'sheet-label' }, P.L.billTo));
  client.append(el('div', { class: 'sheet-clientname' }, doc.client.name || '—'));
  for (const line of partyLines(doc.client)) client.append(el('div', { class: 'sheet-lines' }, line));
  const summary = el('div', { class: 'sheet-summary' },
    el('div', { class: 'sheet-label' }, P.L.showPaid && doc.type !== 'receipt' ? 'Balance due' : P.L.total),
    el('div', { class: 'sheet-big' }, P.L.showPaid && doc.type !== 'receipt' ? P.balanceText : P.totalText));
  sheet.append(el('div', { class: 'sheet-parties' }, client, summary));

  // Items
  const table = el('table', { class: 'sheet-table' });
  const headRow = el('tr', {}, el('th', { scope: 'col' }, 'Description'), el('th', { scope: 'col', class: 'num' }, 'Qty'), el('th', { scope: 'col', class: 'num' }, 'Unit price'));
  if (P.showDisc) headRow.append(el('th', { scope: 'col', class: 'num' }, 'Disc.'));
  if (P.showTax) headRow.append(el('th', { scope: 'col', class: 'num' }, 'Tax'));
  headRow.append(el('th', { scope: 'col', class: 'num' }, 'Amount'));
  table.append(el('thead', {}, headRow));
  const tbody = el('tbody');
  for (const r of P.rows) {
    const tr = el('tr', {}, el('td', { class: 'desc' }, r.desc), el('td', { class: 'num' }, r.qty), el('td', { class: 'num' }, r.price));
    if (P.showDisc) tr.append(el('td', { class: 'num' }, r.discount));
    if (P.showTax) tr.append(el('td', { class: 'num' }, r.tax));
    tr.append(el('td', { class: 'num' }, r.amount));
    tbody.append(tr);
  }
  if (!P.rows.length) tbody.append(el('tr', {}, el('td', { colspan: '6', class: 'muted' }, 'No line items')));
  table.append(tbody);
  sheet.append(el('div', { class: 'sheet-tablewrap' }, table));

  // Totals
  const totals = el('dl', { class: 'sheet-totals' });
  for (const row of P.totals) {
    totals.append(el('dt', { class: row.strong ? 'strong' : null }, row.label), el('dd', { class: row.strong ? 'strong' : null }, row.value));
  }
  sheet.append(totals);
  if (P.paid) sheet.append(el('div', { class: 'sheet-stamp', 'aria-label': 'Paid' }, 'PAID'));

  // Footer blocks
  const foot = el('div', { class: 'sheet-foot' });
  for (const [label, text] of [['Payment details', doc.payment], ['Notes', doc.notes], ['Terms & conditions', doc.terms]]) {
    if (!text) continue;
    foot.append(el('section', {}, el('div', { class: 'sheet-label' }, label), el('p', { class: 'sheet-text' }, text)));
  }
  if (doc.signature || doc.signName) {
    const sig = el('section', { class: 'sheet-sign' });
    if (doc.signature) sig.append(el('img', { src: doc.signature, alt: 'Signature', class: 'sheet-sigimg' }));
    sig.append(el('div', { class: 'sheet-sigline' }, doc.signName || 'Authorized signature'));
    foot.append(sig);
  }
  sheet.append(foot);
  host.replaceChildren(sheet);
  return P;
}
