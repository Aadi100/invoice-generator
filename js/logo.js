// Logo upload: validate type + size + magic bytes, decode, downscale, re-encode as PNG
// (or JPEG if the PNG is too large). Re-encoding also strips metadata.
import { MAX_LOGO_CHARS } from './schema.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_W = 480;
const MAX_H = 200;
const ACCEPT = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  return '';
}

/** @returns {Promise<string>} data URL (PNG or JPEG) */
export async function processLogo(file) {
  if (!(file instanceof Blob)) throw new Error('No file selected.');
  if (file.size === 0) throw new Error('The file is empty.');
  if (file.size > MAX_FILE_BYTES) throw new Error('Logo must be 5 MB or smaller.');
  if (file.type && !ACCEPT.includes(file.type)) throw new Error('Logo must be a PNG, JPEG, WebP or GIF image (SVG is not accepted).');
  const real = await sniff(file);
  if (!real) throw new Error('That file is not a valid PNG, JPEG, WebP or GIF image.');

  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try { await img.decode(); } catch { throw new Error('The image could not be decoded.'); }
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (!w0 || !h0 || w0 > 10000 || h0 > 10000) throw new Error('Image dimensions are invalid or too large (max 10000 px).');
    const s = Math.min(1, MAX_W / w0, MAX_H / h0);
    const w = Math.max(1, Math.round(w0 * s));
    const h = Math.max(1, Math.round(h0 * s));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    let out = c.toDataURL('image/png');
    if (out.length > MAX_LOGO_CHARS || out.length > 120_000) {
      // Fall back to JPEG on a white background (pdf-lib embeds PNG/JPEG only).
      const j = document.createElement('canvas');
      j.width = w;
      j.height = h;
      const jctx = j.getContext('2d');
      jctx.fillStyle = '#ffffff';
      jctx.fillRect(0, 0, w, h);
      jctx.drawImage(c, 0, 0);
      for (const q of [0.9, 0.8, 0.65, 0.5]) {
        out = j.toDataURL('image/jpeg', q);
        if (out.length <= 80_000) break;
      }
    }
    if (out.length > MAX_LOGO_CHARS) throw new Error('Logo is still too large after compression. Try a simpler image.');
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}
