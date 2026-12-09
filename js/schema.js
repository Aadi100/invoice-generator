// Document model, defaults and STRICT validation (used for share links, storage and imports).
// Rejects unknown keys, wrong types, over-long strings, out-of-range numbers and bad images.
import { LIMITS } from './money.js';

export const SCHEMA_VERSION = 1;
export const DOC_TYPES = ['invoice', 'quote', 'receipt'];
export const TEMPLATES = ['classic', 'modern', 'minimal'];
export const PAPERS = ['A4', 'Letter'];
export const MAX_ITEMS = 100;
export const MAX_TAXES = 5;
export const MAX_LOGO_CHARS = 200_000; // data URL length (~150 KB binary)
export const MAX_SIGNATURE_CHARS = 150_000;
export const MAX_JSON_CHARS = 600_000; // hard cap on any serialized document we accept

export const FIELD_MAX = Object.freeze({
  number: 40, name: 120, email: 160, phone: 40, address: 400, taxId: 60, website: 160,
  desc: 300, taxLabel: 40, notes: 2000, terms: 2000, payment: 1000, signName: 80, title: 60,
});

export class ValidationError extends Error {
  constructor(path, msg) {
    super(`${path}: ${msg}`);
    this.name = 'ValidationError';
    this.path = path;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function obj(v, keys, path, required = keys) {
  if (!isPlainObject(v)) throw new ValidationError(path, 'must be an object');
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new ValidationError(path, `unknown key "${k.slice(0, 40)}"`);
  for (const k of required) if (!Object.hasOwn(v, k)) throw new ValidationError(path, `missing key "${k}"`);
  return v;
}

// eslint-disable-next-line no-control-regex
const CTRL_SINGLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// eslint-disable-next-line no-control-regex
const CTRL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

function str(v, max, path, { multiline = false, pattern = null } = {}) {
  if (typeof v !== 'string') throw new ValidationError(path, 'must be a string');
  if (v.length > max) throw new ValidationError(path, `too long (max ${max})`);
  if ((multiline ? CTRL_MULTI : CTRL_SINGLE).test(v)) throw new ValidationError(path, 'contains control characters');
  if (pattern && v !== '' && !pattern.test(v)) throw new ValidationError(path, 'has an invalid format');
  return v;
}

function int(v, min, max, path) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new ValidationError(path, 'must be an integer');
  if (v < min || v > max) throw new ValidationError(path, `out of range (${min}..${max})`);
  return v;
}

function bool(v, path) {
  if (typeof v !== 'boolean') throw new ValidationError(path, 'must be true/false');
  return v;
}

function oneOf(v, list, path) {
  if (!list.includes(v)) throw new ValidationError(path, `must be one of ${list.join(', ')}`);
  return v;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function date(v, path, allowEmpty) {
  str(v, 10, path);
  if (v === '' && allowEmpty) return v;
  if (!DATE.test(v)) throw new ValidationError(path, 'must be YYYY-MM-DD');
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || y > 2200 || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) throw new ValidationError(path, 'is not a real date');
  return v;
}

function currency(v, path) {
  str(v, 3, path, { pattern: /^[A-Z]{3}$/ });
  if (v.length !== 3) throw new ValidationError(path, 'must be a 3-letter ISO code');
  try {
    const supported = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : null;
    if (supported && !supported.includes(v)) throw new ValidationError(path, 'unsupported currency');
    new Intl.NumberFormat('en', { style: 'currency', currency: v });
  } catch (e) {
    if (e instanceof ValidationError) throw e;
    throw new ValidationError(path, 'unsupported currency');
  }
  return v;
}

function locale(v, path) {
  str(v, 35, path, { pattern: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/ });
  try {
    if (Intl.NumberFormat.supportedLocalesOf([v]).length === 0) throw new Error();
  } catch {
    throw new ValidationError(path, 'unsupported locale');
  }
  return v;
}

const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;
function image(v, max, path, allowed) {
  if (v === '') return v;
  str(v, max, path);
  const m = DATA_URL.exec(v);
  if (!m || !allowed.includes(m[1])) throw new ValidationError(path, `must be a ${allowed.join('/')} data URL`);
  // Check magic bytes so the declared type matches the content.
  let head;
  try { head = atob(m[2].slice(0, 16)); } catch { throw new ValidationError(path, 'invalid base64'); }
  const png = head.charCodeAt(0) === 0x89 && head.slice(1, 4) === 'PNG';
  const jpg = head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff;
  if ((m[1] === 'png' && !png) || (m[1] === 'jpeg' && !jpg)) throw new ValidationError(path, 'content does not match image type');
  return v;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const PARTY_KEYS = ['name', 'email', 'phone', 'address', 'taxId', 'website'];

function party(v, path) {
  obj(v, PARTY_KEYS, path);
  str(v.name, FIELD_MAX.name, `${path}.name`);
  str(v.email, FIELD_MAX.email, `${path}.email`);
  str(v.phone, FIELD_MAX.phone, `${path}.phone`);
  str(v.address, FIELD_MAX.address, `${path}.address`, { multiline: true });
  str(v.taxId, FIELD_MAX.taxId, `${path}.taxId`);
  str(v.website, FIELD_MAX.website, `${path}.website`);
  return v;
}

export const DOC_KEYS = [
  'v', 'type', 'number', 'issueDate', 'dueDate', 'currency', 'locale', 'template', 'accent', 'paper',
  'business', 'client', 'items', 'discount', 'taxes', 'shipping', 'amountPaid', 'paidInFull',
  'notes', 'terms', 'payment', 'logo', 'signature', 'signName',
];

/** Strictly validate a whole document. Returns the same object when valid; throws ValidationError otherwise. */
export function validateDocument(d) {
  obj(d, DOC_KEYS, 'document');
  int(d.v, SCHEMA_VERSION, SCHEMA_VERSION, 'v');
  oneOf(d.type, DOC_TYPES, 'type');
  str(d.number, FIELD_MAX.number, 'number');
  date(d.issueDate, 'issueDate', false);
  date(d.dueDate, 'dueDate', true);
  currency(d.currency, 'currency');
  locale(d.locale, 'locale');
  oneOf(d.template, TEMPLATES, 'template');
  str(d.accent, 7, 'accent', { pattern: HEX });
  if (!HEX.test(d.accent)) throw new ValidationError('accent', 'must be #rrggbb');
  oneOf(d.paper, PAPERS, 'paper');
  party(d.business, 'business');
  party(d.client, 'client');

  if (!Array.isArray(d.items)) throw new ValidationError('items', 'must be an array');
  if (d.items.length > MAX_ITEMS) throw new ValidationError('items', `at most ${MAX_ITEMS} items`);
  d.items.forEach((it, i) => {
    const p = `items[${i}]`;
    obj(it, ['desc', 'qty', 'price', 'discount', 'tax'], p);
    str(it.desc, FIELD_MAX.desc, `${p}.desc`, { multiline: true });
    int(it.qty, 0, LIMITS.MAX_QTY_MILLI, `${p}.qty`);
    int(it.price, 0, LIMITS.MAX_MINOR, `${p}.price`);
    int(it.discount, 0, LIMITS.MAX_PCT_MILLI, `${p}.discount`);
    int(it.tax, 0, LIMITS.MAX_PCT_MILLI, `${p}.tax`);
  });

  obj(d.discount, ['kind', 'value'], 'discount');
  oneOf(d.discount.kind, ['pct', 'amount'], 'discount.kind');
  int(d.discount.value, 0, d.discount.kind === 'pct' ? LIMITS.MAX_PCT_MILLI : LIMITS.MAX_MINOR, 'discount.value');

  if (!Array.isArray(d.taxes)) throw new ValidationError('taxes', 'must be an array');
  if (d.taxes.length > MAX_TAXES) throw new ValidationError('taxes', `at most ${MAX_TAXES} taxes`);
  d.taxes.forEach((t, i) => {
    obj(t, ['label', 'rate'], `taxes[${i}]`);
    str(t.label, FIELD_MAX.taxLabel, `taxes[${i}].label`);
    int(t.rate, 0, LIMITS.MAX_PCT_MILLI, `taxes[${i}].rate`);
  });

  int(d.shipping, 0, LIMITS.MAX_MINOR, 'shipping');
  int(d.amountPaid, 0, LIMITS.MAX_MINOR, 'amountPaid');
  bool(d.paidInFull, 'paidInFull');
  str(d.notes, FIELD_MAX.notes, 'notes', { multiline: true });
  str(d.terms, FIELD_MAX.terms, 'terms', { multiline: true });
  str(d.payment, FIELD_MAX.payment, 'payment', { multiline: true });
  image(d.logo, MAX_LOGO_CHARS, 'logo', ['png', 'jpeg']);
  image(d.signature, MAX_SIGNATURE_CHARS, 'signature', ['png']);
  str(d.signName, FIELD_MAX.signName, 'signName');
  return d;
}

/** Parse JSON text with a size cap, then validate strictly. */
export function parseDocumentJSON(text) {
  if (typeof text !== 'string') throw new ValidationError('document', 'must be text');
  if (text.length > MAX_JSON_CHARS) throw new ValidationError('document', 'is too large');
  let data;
  try { data = JSON.parse(text); } catch { throw new ValidationError('document', 'is not valid JSON'); }
  return validateDocument(data);
}

export function emptyParty() {
  return { name: '', email: '', phone: '', address: '', taxId: '', website: '' };
}

export function defaultDocument(today, due) {
  return {
    v: SCHEMA_VERSION,
    type: 'invoice',
    number: 'INV-0001',
    issueDate: today,
    dueDate: due,
    currency: 'USD',
    locale: 'en-US',
    template: 'classic',
    accent: '#17171a',
    paper: 'A4',
    business: emptyParty(),
    client: emptyParty(),
    items: [{ desc: '', qty: 1000, price: 0, discount: 0, tax: 0 }],
    discount: { kind: 'pct', value: 0 },
    taxes: [],
    shipping: 0,
    amountPaid: 0,
    paidInFull: false,
    notes: '',
    terms: '',
    payment: '',
    logo: '',
    signature: '',
    signName: '',
  };
}

export function validateParty(p) {
  return party(p, 'profile');
}

export const deepClone = (o) => JSON.parse(JSON.stringify(o));
