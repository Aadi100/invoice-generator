// Shareable links: document JSON -> deflate-raw (CompressionStream) -> base64url in the URL hash.
// Decoding is size-capped at every stage (hash length, decompressed bytes, JSON chars) and the
// result is validated strictly against the schema before anything is rendered.
import { validateDocument, MAX_JSON_CHARS, ValidationError } from './schema.js';

export const LINK_MAX_CHARS = 30_000; // max hash payload we create
export const LINK_ACCEPT_CHARS = 32_768; // max hash payload we accept
const PREFIX = '#doc=';

const hasCompression = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

function bytesToB64url(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new ValidationError('link', 'contains invalid characters');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  let bin;
  try { bin = atob(b64); } catch { throw new ValidationError('link', 'is not valid base64'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeBytes(bytes, stream, maxOut) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxOut) {
      reader.cancel().catch(() => {});
      throw new ValidationError('link', 'expands to more data than allowed');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

async function encodeDoc(doc) {
  const json = new TextEncoder().encode(JSON.stringify(doc));
  if (hasCompression()) {
    const z = await pipeBytes(json, new CompressionStream('deflate-raw'), 10 * MAX_JSON_CHARS);
    return `z${bytesToB64url(z)}`;
  }
  return `j${bytesToB64url(json)}`;
}

/**
 * Build a share URL. Drops the signature and/or logo if the link would be too long.
 * @returns {Promise<{ url: string, length: number, dropped: string[] }>}
 */
export async function buildShareLink(doc, baseUrl) {
  const attempts = [
    { dropped: [], d: doc },
    { dropped: ['signature'], d: { ...doc, signature: '' } },
    { dropped: ['logo'], d: { ...doc, logo: '' } },
    { dropped: ['signature', 'logo'], d: { ...doc, signature: '', logo: '' } },
  ];
  const seen = new Set();
  for (const a of attempts) {
    const key = `${!!a.d.signature}|${!!a.d.logo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const payload = await encodeDoc(a.d);
    if (payload.length <= LINK_MAX_CHARS) {
      const url = `${baseUrl.split('#')[0]}${PREFIX}${payload}`;
      return { url, length: url.length, dropped: a.dropped.filter((k) => doc[k]) };
    }
  }
  throw new Error('This document is too large for a link even without the logo and signature. Shorten notes or items, or share the PDF instead.');
}

export const hashHasDocument = (hash) => typeof hash === 'string' && hash.startsWith(PREFIX);

/** Decode + strictly validate a document from location.hash. Throws ValidationError on any problem. */
export async function decodeShareHash(hash) {
  if (!hashHasDocument(hash)) throw new ValidationError('link', 'has no document');
  const payload = hash.slice(PREFIX.length);
  if (payload.length < 2 || payload.length > LINK_ACCEPT_CHARS) throw new ValidationError('link', 'has an invalid length');
  const kind = payload[0];
  const bytes = b64urlToBytes(payload.slice(1));
  let jsonBytes;
  if (kind === 'z') {
    if (!hasCompression()) throw new ValidationError('link', 'needs a browser with CompressionStream support');
    try {
      jsonBytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw'), MAX_JSON_CHARS);
    } catch (e) {
      if (e instanceof ValidationError) throw e;
      throw new ValidationError('link', 'is corrupted (could not decompress)');
    }
  } else if (kind === 'j') {
    if (bytes.length > MAX_JSON_CHARS) throw new ValidationError('link', 'is too large');
    jsonBytes = bytes;
  } else {
    throw new ValidationError('link', 'has an unknown format');
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes); } catch { throw new ValidationError('link', 'is not valid UTF-8'); }
  if (text.length > MAX_JSON_CHARS) throw new ValidationError('link', 'is too large');
  let data;
  try { data = JSON.parse(text); } catch { throw new ValidationError('link', 'does not contain valid JSON'); }
  return validateDocument(data);
}
