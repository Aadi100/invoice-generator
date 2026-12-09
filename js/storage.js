// localStorage persistence: current document, drafts, business/client profiles, number counters.
// Everything read back is re-validated; corrupt entries are dropped, never trusted.
import { validateDocument, validateParty, FIELD_MAX } from './schema.js';
import { uid } from './utils.js';

const K = {
  current: 'invgen.current.v1',
  drafts: 'invgen.drafts.v1',
  profiles: 'invgen.profiles.v1',
  counters: 'invgen.counters.v1',
  theme: 'invgen.theme',
};
const MAX_DRAFTS = 50;
const MAX_PROFILES = 50;

function read(key, maxChars = 4_000_000) {
  try {
    const txt = localStorage.getItem(key);
    if (!txt || txt.length > maxChars) return null;
    return JSON.parse(txt);
  } catch { return null; }
}

/** Returns true on success; false when storage is full or disabled. */
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// ---- Current working document ----
export function loadCurrent() {
  const d = read(K.current);
  try { return d ? validateDocument(d) : null; } catch { return null; }
}
export const saveCurrent = (doc) => write(K.current, doc);

// ---- Drafts ----
export function listDrafts() {
  const arr = read(K.drafts);
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr.slice(0, MAX_DRAFTS)) {
    try {
      if (typeof it?.id !== 'string' || it.id.length > 64 || typeof it.savedAt !== 'string' || it.savedAt.length > 40) continue;
      out.push({ id: it.id, savedAt: it.savedAt, doc: validateDocument(it.doc) });
    } catch { /* skip invalid */ }
  }
  return out;
}

export function saveDraft(doc, existingId = null) {
  const drafts = listDrafts();
  const id = existingId && drafts.some((d) => d.id === existingId) ? existingId : uid();
  const entry = { id, savedAt: new Date().toISOString(), doc };
  const next = [entry, ...drafts.filter((d) => d.id !== id)].slice(0, MAX_DRAFTS);
  return write(K.drafts, next) ? id : null;
}

export function deleteDraft(id) {
  write(K.drafts, listDrafts().filter((d) => d.id !== id));
}

// ---- Profiles (business / client) ----
export function listProfiles(kind) {
  const all = read(K.profiles);
  const arr = Array.isArray(all?.[kind]) ? all[kind] : [];
  const out = [];
  for (const p of arr.slice(0, MAX_PROFILES)) {
    try {
      if (typeof p?.id !== 'string' || p.id.length > 64) continue;
      if (typeof p.label !== 'string' || p.label.length > FIELD_MAX.name) continue;
      out.push({ id: p.id, label: p.label, data: validateParty(p.data) });
    } catch { /* skip */ }
  }
  return out;
}

export function saveProfile(kind, label, data) {
  const all = { business: listProfiles('business'), client: listProfiles('client') };
  const existing = all[kind].find((p) => p.label.toLowerCase() === label.toLowerCase());
  const entry = { id: existing?.id ?? uid(), label, data };
  all[kind] = [entry, ...all[kind].filter((p) => p.id !== entry.id)].slice(0, MAX_PROFILES);
  return write(K.profiles, all) ? entry.id : null;
}

export function deleteProfile(kind, id) {
  const all = { business: listProfiles('business'), client: listProfiles('client') };
  all[kind] = all[kind].filter((p) => p.id !== id);
  write(K.profiles, all);
}

// ---- Number counters ----
const PREFIX = { invoice: 'INV-', quote: 'QUO-', receipt: 'RCT-' };
function readCounters() {
  const c = read(K.counters);
  const out = { invoice: 1, quote: 1, receipt: 1 };
  if (c && typeof c === 'object') {
    for (const k of Object.keys(out)) {
      if (Number.isSafeInteger(c[k]) && c[k] > 0 && c[k] < 1e9) out[k] = c[k];
    }
  }
  return out;
}

export function peekNumber(type) {
  const n = readCounters()[type] ?? 1;
  return `${PREFIX[type] ?? ''}${String(n).padStart(4, '0')}`;
}

/** Return the next number for `type` and advance the counter. */
export function takeNumber(type) {
  const c = readCounters();
  const n = c[type] ?? 1;
  c[type] = n + 1;
  write(K.counters, c);
  return `${PREFIX[type] ?? ''}${String(n).padStart(4, '0')}`;
}

/**
 * When the user saves/exports a document whose number ends in digits and is
 * >= the counter, move the counter past it so the next one doesn't collide.
 */
export function noteUsedNumber(type, number) {
  const m = /(\d{1,9})$/.exec(number);
  if (!m) return;
  const used = Number(m[1]);
  const c = readCounters();
  if (used >= (c[type] ?? 1)) {
    c[type] = used + 1;
    write(K.counters, c);
  }
}

export function getTheme() {
  try { return localStorage.getItem(K.theme) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}
export function setTheme(t) {
  try { localStorage.setItem(K.theme, t); } catch { /* ignore */ }
}
