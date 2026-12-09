// App wiring: form <-> document state, live preview, items, profiles, drafts,
// signature, logo, PDF download, share links and the read-only shared view.
import { $, $$, el, icon, toast, announce, debounce, todayISO, sanitizeFilename, downloadBlob, errorMessage } from './utils.js';
import { parseMoney, parseQty, parsePct, scaledToString, currencyDigits, computeTotals, formatMoney, mulDiv, LIMITS } from './money.js';
import {
  defaultDocument, validateDocument, parseDocumentJSON, deepClone, emptyParty, ValidationError,
  DOC_TYPES, FIELD_MAX, MAX_ITEMS, MAX_TAXES, MAX_SIGNATURE_CHARS,
} from './schema.js';
import * as store from './storage.js';
import { buildShareLink, decodeShareHash, hashHasDocument } from './share.js';
import { SignaturePad } from './signature.js';
import { processLogo } from './logo.js';
import { renderPreview, labelsFor } from './preview.js';
import { buildPdf } from './pdf.js';

// ---------------- State ----------------
let doc = null;
let currentDraftId = null;
let mode = 'edit'; // edit | shared
let sharedDoc = null;
let autoPaidInFull = false; // set when switching to "receipt" ticked "paid in full" for the user
const form = $('#doc-form');
const previewHost = $('#preview');

// ---------------- Theme ----------------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const b = $('#theme-toggle');
  b.setAttribute('aria-label', t === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
  b.title = t === 'light' ? 'Dark theme' : 'Light theme';
}
applyTheme(store.getTheme());
$('#theme-toggle').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  store.setTheme(t);
  applyTheme(t);
});

// ---------------- File menu ----------------
// A <details> menu: close it after an action, on Escape and on an outside click.
const fileMenu = $('#file-menu');
fileMenu.addEventListener('click', (e) => { if (e.target.closest('.menu-item')) fileMenu.open = false; });
fileMenu.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && fileMenu.open) { fileMenu.open = false; fileMenu.querySelector('summary').focus(); }
});
document.addEventListener('click', (e) => { if (fileMenu.open && !fileMenu.contains(e.target)) fileMenu.open = false; });

// ---------------- Helpers ----------------
// eslint-disable-next-line no-control-regex
const CTRL_SINGLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
// eslint-disable-next-line no-control-regex
const CTRL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function cleanText(v, max, multiline = false) {
  let s = String(v ?? '').replace(/\r\n?/g, '\n');
  s = s.replace(multiline ? CTRL_MULTI : CTRL_SINGLE, multiline ? '' : ' ');
  return s.slice(0, max);
}

const digits = () => currencyDigits(doc.currency);
const moneyStr = (minor) => scaledToString(minor, digits());
const pctStr = (milli) => scaledToString(milli, 3, true);
const qtyStr = (milli) => scaledToString(milli, 3, true);

function setInvalid(input, msg) {
  input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  const id = `${input.id || input.name || 'f'}-err`;
  let err = input.parentElement.querySelector(`.field-error[data-for="${CSS.escape(id)}"]`);
  if (msg) {
    if (!err) {
      err = el('span', { class: 'field-error', id, dataset: { for: id } });
      input.parentElement.append(err);
    }
    err.textContent = msg;
    input.setAttribute('aria-describedby', id);
  } else if (err) {
    err.remove();
    input.removeAttribute('aria-describedby');
  }
}

// ---------------- Selects: currency, locale ----------------
const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CNY', 'INR', 'PKR', 'AUD', 'CAD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'EGP', 'NGN', 'KES', 'ZAR', 'BRL', 'MXN', 'ARS', 'CLP', 'COP', 'TRY', 'RUB', 'UAH', 'ILS', 'SGD', 'HKD', 'NZD', 'KRW', 'THB', 'MYR', 'IDR', 'PHP', 'VND', 'BDT', 'LKR'];
const LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-AU', 'en-CA', 'en-PK', 'de-DE', 'fr-FR', 'es-ES', 'es-MX', 'it-IT', 'nl-NL', 'pt-BR', 'pt-PT', 'sv-SE', 'nb-NO', 'da-DK', 'fi-FI', 'pl-PL', 'cs-CZ', 'tr-TR', 'ru-RU', 'uk-UA', 'ar-SA', 'ar-AE', 'ur-PK', 'hi-IN', 'zh-CN', 'ja-JP', 'ko-KR', 'th-TH', 'id-ID', 'ms-MY', 'vi-VN', 'he-IL'];

function fillCurrencySelect() {
  const sel = $('#f-currency');
  let all = COMMON_CURRENCIES;
  try { if (typeof Intl.supportedValuesOf === 'function') all = Intl.supportedValuesOf('currency'); } catch { /* keep common */ }
  let names = null;
  try { names = new Intl.DisplayNames(['en'], { type: 'currency' }); } catch { /* ignore */ }
  const label = (c) => `${c}${names ? ` (${names.of(c)})` : ''}`;
  const common = COMMON_CURRENCIES.filter((c) => all.includes(c));
  const g1 = el('optgroup', { label: 'Common' }, common.map((c) => el('option', { value: c }, label(c))));
  const g2 = el('optgroup', { label: 'All currencies' }, all.filter((c) => !common.includes(c)).map((c) => el('option', { value: c }, label(c))));
  sel.replaceChildren(g1, g2);
}
function fillLocaleSelect() {
  const sel = $('#f-locale');
  const list = [...new Set([navigator.language, ...LOCALES].filter(Boolean))]
    .filter((l) => { try { return Intl.NumberFormat.supportedLocalesOf([l]).length > 0 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(l); } catch { return false; } });
  let names = null;
  try { names = new Intl.DisplayNames(['en'], { type: 'language' }); } catch { /* ignore */ }
  sel.replaceChildren(...list.map((l) => el('option', { value: l }, names ? `${names.of(l)} (${l})` : l)));
}
fillCurrencySelect();
fillLocaleSelect();

// ---------------- Doc -> Form ----------------
function docToForm() {
  for (const r of $$('input[name="type"]', form)) r.checked = r.value === doc.type;
  $('#f-template').value = doc.template;
  $('#f-accent').value = doc.accent;
  $('#f-paper').value = doc.paper;
  if (![...$('#f-currency').options].some((o) => o.value === doc.currency)) $('#f-currency').append(el('option', { value: doc.currency }, doc.currency));
  $('#f-currency').value = doc.currency;
  if (![...$('#f-locale').options].some((o) => o.value === doc.locale)) $('#f-locale').append(el('option', { value: doc.locale }, doc.locale));
  $('#f-locale').value = doc.locale;
  $('#f-number').value = doc.number;
  $('#f-issue').value = doc.issueDate;
  $('#f-due').value = doc.dueDate;
  for (const party of ['business', 'client']) {
    for (const input of $$(`[data-party="${party}"]`, form)) input.value = doc[party][input.dataset.key];
  }
  $('#f-discount-kind').value = doc.discount.kind;
  $('#f-discount-value').value = doc.discount.kind === 'pct' ? pctStr(doc.discount.value) : moneyStr(doc.discount.value);
  $('#f-shipping').value = moneyStr(doc.shipping);
  $('#f-paid').value = moneyStr(doc.amountPaid);
  $('#f-paid-full').checked = doc.paidInFull;
  $('#f-payment').value = doc.payment;
  $('#f-notes').value = doc.notes;
  $('#f-terms').value = doc.terms;
  $('#f-sign-name').value = doc.signName;
  for (const i of $$('[aria-invalid="true"]', form)) setInvalid(i, '');
  renderLogo();
  renderItems();
  renderTaxes();
  updateTypeUI();
  sigPad.showImage(doc.signature);
}

function updateTypeUI() {
  const L = labelsFor(doc.type);
  $('#lbl-number').textContent = L.number;
  $('#lbl-issue').textContent = L.issue;
  $('#due-wrap').hidden = !L.due;
  $('#lbl-due').textContent = L.due || 'Due date';
  $('#paid-wrap').hidden = !L.showPaid;
  $('#lbl-client').textContent = L.billTo;
  $('#btn-pdf').textContent = `Download ${L.title} PDF`;
  const sym = (() => {
    try {
      return new Intl.NumberFormat(doc.locale, { style: 'currency', currency: doc.currency }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? doc.currency;
    } catch { return doc.currency; }
  })();
  for (const s of $$('.cur-sym')) s.textContent = sym;
  $('#f-discount-unit').textContent = doc.discount.kind === 'pct' ? '%' : sym;
}

// ---------------- Items ----------------
const itemsList = $('#items');

function renderItems(focusSel = null) {
  itemsList.replaceChildren();
  doc.items.forEach((it, i) => {
    const n = i + 1;
    const row = el('li', { class: 'item', dataset: { index: String(i) } },
      el('div', { class: 'item-main' },
        el('label', { class: 'item-desc' }, el('span', { class: 'visually-hidden' }, `Item ${n} description`),
          el('textarea', { class: 'input', rows: '1', maxlength: String(FIELD_MAX.desc), placeholder: 'Description', dataset: { item: 'desc' } })),
        el('div', { class: 'item-nums' },
          numField(`Qty`, 'qty', qtyStr(it.qty), n),
          numField(`Unit price`, 'price', moneyStr(it.price), n),
          numField(`Disc. %`, 'discount', pctStr(it.discount), n),
          numField(`Tax %`, 'tax', pctStr(it.tax), n),
          el('div', { class: 'item-amount' }, el('span', { class: 'small muted' }, 'Amount'), el('output', { class: 'line-total', 'aria-label': `Item ${n} amount` })))),
      el('div', { class: 'item-actions' },
        el('button', { type: 'button', class: 'icon-btn', dataset: { act: 'up' }, 'aria-label': `Move item ${n} up`, title: 'Move up', disabled: i === 0 }, icon('up')),
        el('button', { type: 'button', class: 'icon-btn', dataset: { act: 'down' }, 'aria-label': `Move item ${n} down`, title: 'Move down', disabled: i === doc.items.length - 1 }, icon('down')),
        el('button', { type: 'button', class: 'icon-btn danger', dataset: { act: 'remove' }, 'aria-label': `Remove item ${n}`, title: 'Remove' }, icon('x'))));
    row.querySelector('textarea').value = it.desc;
    itemsList.append(row);
  });
  $('#btn-add-item').disabled = doc.items.length >= MAX_ITEMS;
  $('#items-empty').hidden = doc.items.length > 0;
  updateLineTotals();
  if (focusSel) itemsList.querySelector(focusSel)?.focus();
}

function numField(label, key, value, n) {
  const input = el('input', { class: 'input num', type: 'text', inputmode: 'decimal', autocomplete: 'off', value, dataset: { item: key }, 'aria-label': `Item ${n} ${label}`, maxlength: '20' });
  return el('label', { class: 'num-field' }, el('span', { class: 'small muted', 'aria-hidden': 'true' }, label), input);
}

function updateLineTotals() {
  const t = computeTotals(doc);
  $$('.item', itemsList).forEach((row, i) => {
    const out = row.querySelector('.line-total');
    if (out && t.lines[i]) out.textContent = formatMoney(t.lines[i].net, doc.currency, doc.locale);
  });
}

itemsList.addEventListener('input', (e) => {
  const input = e.target.closest('[data-item]');
  if (!input) return;
  const i = Number(input.closest('.item').dataset.index);
  const it = doc.items[i];
  if (!it) return;
  const key = input.dataset.item;
  if (key === 'desc') {
    it.desc = cleanText(input.value, FIELD_MAX.desc, true);
  } else {
    const parsed = key === 'qty' ? parseQty(input.value) : key === 'price' ? parseMoney(input.value, digits()) : parsePct(input.value);
    if (parsed === null) {
      setInvalid(input, key === 'qty' ? `0 – 1,000,000, up to 3 decimals` : key === 'price' ? 'Enter a valid amount' : '0 – 100');
      return;
    }
    setInvalid(input, '');
    it[key] = parsed;
  }
  changed({ items: false });
});
itemsList.addEventListener('focusout', (e) => {
  const input = e.target.closest('input[data-item]');
  if (!input || input.getAttribute('aria-invalid') === 'true') return;
  const it = doc.items[Number(input.closest('.item').dataset.index)];
  if (!it) return;
  const key = input.dataset.item;
  input.value = key === 'price' ? moneyStr(it.price) : key === 'qty' ? qtyStr(it.qty) : pctStr(it[key]);
});
itemsList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const i = Number(btn.closest('.item').dataset.index);
  const act = btn.dataset.act;
  if (act === 'remove') {
    doc.items.splice(i, 1);
    renderItems(`.item[data-index="${Math.min(i, doc.items.length - 1)}"] textarea`);
    if (!doc.items.length) $('#btn-add-item').focus();
    announce(`Item ${i + 1} removed`);
  } else if (act === 'up' && i > 0) {
    [doc.items[i - 1], doc.items[i]] = [doc.items[i], doc.items[i - 1]];
    renderItems(`.item[data-index="${i - 1}"] [data-act="${i - 1 === 0 ? 'down' : 'up'}"]`);
    announce(`Item moved to position ${i}`);
  } else if (act === 'down' && i < doc.items.length - 1) {
    [doc.items[i + 1], doc.items[i]] = [doc.items[i], doc.items[i + 1]];
    renderItems(`.item[data-index="${i + 1}"] [data-act="${i + 1 === doc.items.length - 1 ? 'up' : 'down'}"]`);
    announce(`Item moved to position ${i + 2}`);
  }
  changed({ items: false });
});
$('#btn-add-item').addEventListener('click', () => {
  if (doc.items.length >= MAX_ITEMS) return toast(`At most ${MAX_ITEMS} items.`, 'warn');
  const last = doc.items[doc.items.length - 1];
  doc.items.push({ desc: '', qty: 1000, price: 0, discount: 0, tax: last?.tax ?? 0 });
  renderItems(`.item[data-index="${doc.items.length - 1}"] textarea`);
  changed({ items: false });
});

// ---------------- Global taxes ----------------
const taxList = $('#taxes');
function renderTaxes() {
  taxList.replaceChildren();
  doc.taxes.forEach((t, i) => {
    const label = el('input', { class: 'input', type: 'text', maxlength: String(FIELD_MAX.taxLabel), value: t.label, dataset: { tax: 'label' }, 'aria-label': `Tax ${i + 1} name`, placeholder: 'e.g. VAT' });
    const rate = el('input', { class: 'input num', type: 'text', inputmode: 'decimal', value: pctStr(t.rate), dataset: { tax: 'rate' }, 'aria-label': `Tax ${i + 1} rate percent`, maxlength: '10' });
    taxList.append(el('li', { class: 'tax-row', dataset: { index: String(i) } },
      label, el('label', { class: 'suffix' }, rate, el('span', { 'aria-hidden': 'true' }, '%')),
      el('button', { type: 'button', class: 'icon-btn danger', 'aria-label': `Remove tax ${i + 1}`, dataset: { act: 'remove-tax' }, title: 'Remove tax' }, icon('x'))));
  });
  $('#btn-add-tax').disabled = doc.taxes.length >= MAX_TAXES;
}
taxList.addEventListener('input', (e) => {
  const input = e.target.closest('[data-tax]');
  if (!input) return;
  const t = doc.taxes[Number(input.closest('.tax-row').dataset.index)];
  if (!t) return;
  if (input.dataset.tax === 'label') t.label = cleanText(input.value, FIELD_MAX.taxLabel);
  else {
    const v = parsePct(input.value);
    if (v === null) return setInvalid(input, '0 – 100');
    setInvalid(input, '');
    t.rate = v;
  }
  changed({ items: false });
});
taxList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act="remove-tax"]');
  if (!btn) return;
  doc.taxes.splice(Number(btn.closest('.tax-row').dataset.index), 1);
  renderTaxes();
  $('#btn-add-tax').focus();
  changed({ items: false });
});
$('#btn-add-tax').addEventListener('click', () => {
  if (doc.taxes.length >= MAX_TAXES) return;
  doc.taxes.push({ label: 'Tax', rate: 0 });
  renderTaxes();
  taxList.lastElementChild?.querySelector('input')?.focus();
  changed({ items: false });
});

// ---------------- Main form fields ----------------
form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('input', (e) => onField(e.target));
form.addEventListener('change', (e) => onField(e.target, true));

function onField(t, isChange = false) {
  if (t.closest('#items') || t.closest('#taxes')) return;
  if (t.name === 'type' && t.checked) {
    const oldType = doc.type;
    doc.type = DOC_TYPES.includes(t.value) ? t.value : 'invoice';
    // If the number still has the old type's auto prefix, switch to the new type's next number.
    if (/^(INV|QUO|RCT)-\d+$/.test(doc.number) && oldType !== doc.type) {
      doc.number = store.peekNumber(doc.type);
      $('#f-number').value = doc.number;
    }
    // Receipts default to "paid in full"; undo that automatic tick when switching back.
    if (doc.type === 'receipt' && oldType !== 'receipt' && !doc.paidInFull && !doc.amountPaid) {
      doc.paidInFull = true;
      autoPaidInFull = true;
    } else if (oldType === 'receipt' && doc.type !== 'receipt' && autoPaidInFull) {
      doc.paidInFull = false;
      autoPaidInFull = false;
    }
    $('#f-paid-full').checked = doc.paidInFull;
    updateTypeUI();
    return changed();
  }
  if (t.dataset.party) {
    const multiline = t.tagName === 'TEXTAREA';
    doc[t.dataset.party][t.dataset.key] = cleanText(t.value, FIELD_MAX[t.dataset.key] ?? 120, multiline);
    return changed();
  }
  switch (t.id) {
    case 'f-template': doc.template = ['classic', 'modern', 'minimal'].includes(t.value) ? t.value : 'classic'; break;
    case 'f-accent': if (/^#[0-9a-f]{6}$/i.test(t.value)) doc.accent = t.value.toLowerCase(); break;
    case 'f-paper': doc.paper = t.value === 'Letter' ? 'Letter' : 'A4'; break;
    case 'f-currency': {
      if (!isChange) return;
      const oldD = digits();
      const next = t.value;
      try { new Intl.NumberFormat('en', { style: 'currency', currency: next }); } catch { return; }
      doc.currency = next;
      const newD = digits();
      if (newD !== oldD) rescaleMoney(oldD, newD);
      docToForm();
      break;
    }
    case 'f-locale': if (isChange) { doc.locale = t.value; updateTypeUI(); updateLineTotals(); } break;
    case 'f-number': doc.number = cleanText(t.value, FIELD_MAX.number).trim(); break;
    case 'f-issue': if (!t.value || /^\d{4}-\d{2}-\d{2}$/.test(t.value)) doc.issueDate = t.value || todayISO(); break;
    case 'f-due': if (!t.value || /^\d{4}-\d{2}-\d{2}$/.test(t.value)) doc.dueDate = t.value; break;
    case 'f-discount-kind': {
      const kind = t.value === 'amount' ? 'amount' : 'pct';
      if (kind !== doc.discount.kind) {
        doc.discount = { kind, value: 0 };
        $('#f-discount-value').value = '0';
        updateTypeUI();
      }
      break;
    }
    case 'f-discount-value': {
      const v = doc.discount.kind === 'pct' ? parsePct(t.value) : parseMoney(t.value, digits());
      if (v === null) return setInvalid(t, doc.discount.kind === 'pct' ? '0 – 100' : 'Enter a valid amount');
      setInvalid(t, '');
      doc.discount.value = v;
      break;
    }
    case 'f-shipping':
    case 'f-paid': {
      const v = parseMoney(t.value, digits());
      if (v === null) return setInvalid(t, 'Enter a valid amount');
      setInvalid(t, '');
      doc[t.id === 'f-shipping' ? 'shipping' : 'amountPaid'] = v;
      if (isChange) t.value = moneyStr(v);
      break;
    }
    case 'f-paid-full': doc.paidInFull = t.checked; autoPaidInFull = false; break;
    case 'f-payment': doc.payment = cleanText(t.value, FIELD_MAX.payment, true); break;
    case 'f-notes': doc.notes = cleanText(t.value, FIELD_MAX.notes, true); break;
    case 'f-terms': doc.terms = cleanText(t.value, FIELD_MAX.terms, true); break;
    case 'f-sign-name': doc.signName = cleanText(t.value, FIELD_MAX.signName); break;
    default: return;
  }
  changed();
}

function rescaleMoney(oldD, newD) {
  const conv = (v) => Math.min(LIMITS.MAX_MINOR, Math.max(0, mulDiv(v, 10 ** newD, 10 ** oldD)));
  for (const it of doc.items) it.price = conv(it.price);
  doc.shipping = conv(doc.shipping);
  doc.amountPaid = conv(doc.amountPaid);
  if (doc.discount.kind === 'amount') doc.discount.value = conv(doc.discount.value);
}

$('#btn-next-number').addEventListener('click', () => {
  doc.number = store.peekNumber(doc.type);
  $('#f-number').value = doc.number;
  changed();
  announce(`Number set to ${doc.number}`);
});
for (const b of $$('[data-due-days]')) {
  b.addEventListener('click', () => {
    const days = Number(b.dataset.dueDays);
    const [y, m, d] = (doc.issueDate || todayISO()).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    doc.dueDate = dt.toISOString().slice(0, 10);
    $('#f-due').value = doc.dueDate;
    changed();
    announce(`Due date set to ${days} days after issue`);
  });
}

// ---------------- Logo ----------------
function renderLogo() {
  const img = $('#logo-thumb');
  if (doc.logo) { img.src = doc.logo; img.hidden = false; $('#btn-logo-remove').hidden = false; }
  else { img.removeAttribute('src'); img.hidden = true; $('#btn-logo-remove').hidden = true; }
}
$('#f-logo').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    doc.logo = await processLogo(file);
    renderLogo();
    changed();
    toast('Logo added (resized and re-encoded).', 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
});
$('#btn-logo-remove').addEventListener('click', () => { doc.logo = ''; renderLogo(); changed(); announce('Logo removed'); });

// ---------------- Signature ----------------
const sigPad = new SignaturePad($('#sig-canvas'));
sigPad.addEventListener('change', () => {
  const url = sigPad.toDataURL();
  if (url.length > MAX_SIGNATURE_CHARS) {
    toast('This signature is too detailed to store. Clear it and sign again with fewer strokes.', 'error');
    return;
  }
  doc.signature = url;
  changed();
});
$('#btn-sig-clear').addEventListener('click', () => { sigPad.clear(); doc.signature = ''; changed(); announce('Signature cleared'); });
$('#btn-sig-undo').addEventListener('click', () => { if (!sigPad.isEmpty()) sigPad.undo(); });

// ---------------- Profiles ----------------
function renderProfiles(kind) {
  const sel = $(`#${kind[0]}-profile`);
  const list = store.listProfiles(kind);
  sel.replaceChildren(el('option', { value: '' }, list.length ? `Load saved ${kind}…` : `No saved ${kind === 'business' ? 'businesses' : 'clients'}`),
    ...list.map((p) => el('option', { value: p.id }, p.label)));
  $(`#${kind[0]}-profile-delete`).disabled = true;
}
for (const kind of ['business', 'client']) {
  const k = kind[0];
  renderProfiles(kind);
  $(`#${k}-profile`).addEventListener('change', (e) => {
    const id = e.target.value;
    $(`#${k}-profile-delete`).disabled = !id;
    if (!id) return;
    const p = store.listProfiles(kind).find((x) => x.id === id);
    if (!p) return;
    doc[kind] = { ...emptyParty(), ...p.data };
    for (const input of $$(`[data-party="${kind}"]`, form)) input.value = doc[kind][input.dataset.key];
    changed();
    announce(`Loaded ${kind} profile ${p.label}`);
  });
  $(`#${k}-profile-save`).addEventListener('click', () => {
    const label = doc[kind].name.trim();
    if (!label) return toast(`Enter a ${kind} name first. The profile is saved under that name.`, 'warn');
    const id = store.saveProfile(kind, label, deepClone(doc[kind]));
    if (!id) return toast('Could not save: browser storage is full or disabled.', 'error');
    renderProfiles(kind);
    $(`#${k}-profile`).value = id;
    $(`#${k}-profile-delete`).disabled = false;
    toast(`Saved ${kind} profile “${label}”.`, 'success');
  });
  $(`#${k}-profile-delete`).addEventListener('click', () => {
    const sel = $(`#${k}-profile`);
    const p = store.listProfiles(kind).find((x) => x.id === sel.value);
    if (!p || !confirm(`Delete saved ${kind} “${p.label}”?`)) return;
    store.deleteProfile(kind, p.id);
    renderProfiles(kind);
    announce('Profile deleted');
  });
}

// ---------------- Change handling + preview ----------------
let previewQueued = false;
const autosave = debounce(() => {
  if (mode !== 'edit') return;
  if (!store.saveCurrent(doc)) $('#storage-warning').hidden = false;
  else $('#storage-warning').hidden = true;
}, 500);

function changed() {
  updateLineTotals();
  schedulePreview();
  autosave();
}

function schedulePreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => {
    previewQueued = false;
    const target = mode === 'shared' ? sharedDoc : doc;
    try {
      const P = renderPreview(target, previewHost);
      $('#summary').textContent = `${P.L.title} total ${P.totalText}${P.L.showPaid && P.t.paid ? ` · balance ${P.balanceText}` : ''}`;
    } catch (err) {
      previewHost.replaceChildren(el('p', { class: 'field-error' }, `Preview error: ${errorMessage(err)}`));
    }
  });
}

/** Validate the working document before PDF/share/save. Returns a clean copy or null. */
function checkedDoc() {
  const bad = $('[aria-invalid="true"]', form);
  if (bad) {
    bad.focus();
    toast('Fix the highlighted field first.', 'warn');
    return null;
  }
  try {
    return validateDocument(deepClone(doc));
  } catch (err) {
    toast(`Cannot continue: ${err instanceof ValidationError ? err.message : errorMessage(err)}`, 'error', 8000);
    return null;
  }
}

// ---------------- PDF ----------------
async function downloadPdf(source) {
  const btns = $$('[data-pdf-btn]');
  btns.forEach((b) => { b.disabled = true; });
  announce('Generating PDF…');
  try {
    const { bytes, substituted } = await buildPdf(source);
    const L = labelsFor(source.type);
    const name = sanitizeFilename(`${L.title}-${source.number || 'draft'}${source.client.name ? `-${source.client.name}` : ''}`, L.title);
    downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${name}.pdf`);
    if (mode === 'edit') store.noteUsedNumber(source.type, source.number);
    $('#pdf-warning').hidden = !substituted;
    toast(substituted ? 'PDF downloaded. Some characters were not supported by the PDF font and were replaced.' : 'PDF downloaded.', substituted ? 'warn' : 'success', 7000);
  } catch (err) {
    toast(`PDF generation failed: ${errorMessage(err)}`, 'error', 8000);
  } finally {
    btns.forEach((b) => { b.disabled = false; });
  }
}
$('#btn-pdf').addEventListener('click', () => { const d = checkedDoc(); if (d) downloadPdf(d); });
$('#btn-shared-pdf').addEventListener('click', () => { if (sharedDoc) downloadPdf(sharedDoc); });

// ---------------- Share link ----------------
const shareDlg = $('#share-dialog');
$('#btn-share').addEventListener('click', async () => {
  const d = checkedDoc();
  if (!d) return;
  try {
    const { url, length, dropped } = await buildShareLink(d, location.href);
    $('#share-url').value = url;
    const notes = $('#share-notes');
    notes.replaceChildren();
    notes.append(el('li', {}, `Link length: ${length.toLocaleString()} characters.`));
    if (dropped.length) {
      notes.append(el('li', { class: 'warn' }, `The ${dropped.join(' and ')} ${dropped.length > 1 ? 'were' : 'was'} left out to keep the link short enough. Send the PDF if they matter.`));
    }
    store.noteUsedNumber(d.type, d.number);
    shareDlg.showModal();
    $('#share-url').select();
  } catch (err) {
    toast(errorMessage(err), 'error', 8000);
  }
});
$('#btn-copy').addEventListener('click', async () => {
  const v = $('#share-url').value;
  try {
    await navigator.clipboard.writeText(v);
    toast('Link copied to clipboard.', 'success');
  } catch {
    $('#share-url').select();
    toast('Could not copy automatically. The link is selected, so press Ctrl+C (Cmd+C on a Mac).', 'warn');
  }
});
$('#share-close').addEventListener('click', () => shareDlg.close());

// ---------------- Drafts ----------------
const draftsDlg = $('#drafts-dialog');
function renderDrafts() {
  const list = $('#drafts-list');
  const drafts = store.listDrafts();
  list.replaceChildren();
  $('#drafts-empty').hidden = drafts.length > 0;
  for (const d of drafts) {
    const L = labelsFor(d.doc.type);
    let total = '';
    try { total = formatMoney(computeTotals(d.doc).total, d.doc.currency, d.doc.locale); } catch { /* ignore */ }
    const when = new Date(d.savedAt);
    list.append(el('li', { class: 'draft' },
      el('div', {},
        el('strong', {}, `${L.title} ${d.doc.number || '(no number)'}`),
        el('div', { class: 'small muted' }, `${d.doc.client.name || 'No client'} · ${total} · saved ${Number.isNaN(when.getTime()) ? '' : when.toLocaleString()}`)),
      el('div', { class: 'row gap' },
        el('button', { type: 'button', class: 'btn btn-small', onclick: () => {
          doc = deepClone(d.doc);
          currentDraftId = d.id;
          docToForm();
          changed();
          draftsDlg.close();
          toast(`Loaded ${L.title.toLowerCase()} ${d.doc.number}.`, 'success');
        } }, 'Open'),
        el('button', { type: 'button', class: 'btn btn-small btn-danger', 'aria-label': `Delete draft ${d.doc.number}`, onclick: () => {
          if (!confirm('Delete this draft?')) return;
          store.deleteDraft(d.id);
          if (currentDraftId === d.id) currentDraftId = null;
          renderDrafts();
          announce('Draft deleted');
        } }, 'Delete'))));
  }
}
$('#btn-drafts').addEventListener('click', () => { renderDrafts(); draftsDlg.showModal(); });
$('#drafts-close').addEventListener('click', () => draftsDlg.close());
$('#btn-save-draft').addEventListener('click', () => {
  const d = checkedDoc();
  if (!d) return;
  const id = store.saveDraft(d, currentDraftId);
  if (!id) return toast('Could not save the draft: browser storage is full or disabled. Try removing the logo or old drafts.', 'error', 8000);
  currentDraftId = id;
  store.noteUsedNumber(d.type, d.number);
  toast('Draft saved in this browser.', 'success');
});

// ---------------- New document ----------------
$('#btn-new').addEventListener('click', () => {
  if (!confirm('Start a new document? Unsaved changes to the current one will be lost (business details, logo and settings are kept).')) return;
  const keep = doc;
  doc = defaultDocument(todayISO(), todayISO(30));
  Object.assign(doc, {
    type: keep.type, currency: keep.currency, locale: keep.locale, template: keep.template, accent: keep.accent, paper: keep.paper,
    business: deepClone(keep.business), logo: keep.logo, payment: keep.payment, terms: keep.terms, taxes: deepClone(keep.taxes),
    signName: keep.signName,
  });
  if (doc.type === 'receipt') doc.paidInFull = true;
  doc.number = store.peekNumber(doc.type);
  currentDraftId = null;
  docToForm();
  changed();
  toast('New document started.', 'success');
});

// ---------------- JSON import/export ----------------
$('#btn-export-json').addEventListener('click', () => {
  const d = checkedDoc();
  if (!d) return;
  const name = sanitizeFilename(`${labelsFor(d.type).title}-${d.number || 'draft'}`);
  downloadBlob(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), `${name}.json`);
});
$('#btn-import-json').addEventListener('click', () => $('#file-json').click());
$('#file-json').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 1024 * 1024) return toast('JSON file is too large (max 1 MB).', 'error');
  if (file.type && !/json|text\/plain/.test(file.type)) return toast('Choose a .json file.', 'error');
  try {
    const d = parseDocumentJSON(await file.text());
    doc = d;
    currentDraftId = null;
    docToForm();
    changed();
    toast('Document imported.', 'success');
  } catch (err) {
    toast(`Import rejected: ${errorMessage(err)}`, 'error', 8000);
  }
});

// ---------------- Shared (read-only) view ----------------
async function enterSharedMode() {
  try {
    sharedDoc = await decodeShareHash(location.hash);
  } catch (err) {
    sharedDoc = null;
    toast(`This shared link could not be opened: ${errorMessage(err)}`, 'error', 10000);
    history.replaceState(null, '', location.pathname + location.search);
    return false;
  }
  mode = 'shared';
  document.body.dataset.mode = 'shared';
  $('#shared-banner').hidden = false;
  $('#editor').hidden = true;
  $('#edit-toolbar').hidden = true;
  $('#shared-title').textContent = `${labelsFor(sharedDoc.type).title} ${sharedDoc.number}${sharedDoc.business.name ? ` from ${sharedDoc.business.name}` : ''}`;
  schedulePreview();
  announce('Viewing a shared document (read-only).');
  return true;
}

function leaveSharedMode() {
  mode = 'edit';
  sharedDoc = null;
  document.body.dataset.mode = 'edit';
  $('#shared-banner').hidden = true;
  $('#editor').hidden = false;
  $('#edit-toolbar').hidden = false;
  history.replaceState(null, '', location.pathname + location.search);
  schedulePreview();
}

$('#btn-shared-edit').addEventListener('click', () => {
  if (!sharedDoc) return;
  if (!confirm('Copy this document into your editor? It replaces the document you are currently editing in this browser.')) return;
  doc = deepClone(sharedDoc);
  currentDraftId = null;
  leaveSharedMode();
  docToForm();
  changed();
  toast('Copied into the editor.', 'success');
});
$('#btn-shared-close').addEventListener('click', () => leaveSharedMode());
window.addEventListener('hashchange', async () => {
  if (hashHasDocument(location.hash)) await enterSharedMode();
});

// ---------------- Phones: "Preview" jump button, hidden while the preview is on screen ----------------
{
  const jump = $('#preview-jump');
  const target = $('.preview-col');
  if (jump && target && 'IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      for (const e of entries) jump.classList.toggle('is-away', !e.isIntersecting);
    }).observe(target);
  } else if (jump) jump.classList.add('is-away');
}

// ---------------- Boot ----------------
(async function boot() {
  doc = store.loadCurrent();
  if (doc && doc.accent === '#4f46e5') doc.accent = '#17171a'; // old default accent -> new ink default
  if (!doc) {
    doc = defaultDocument(todayISO(), todayISO(30));
    doc.number = store.peekNumber('invoice');
  }
  docToForm();
  if (hashHasDocument(location.hash)) await enterSharedMode();
  schedulePreview();
  if (typeof CompressionStream !== 'function') $('#share-compat').hidden = false;
})();
