// Client-side PDF generation with pdf-lib (loaded from a pinned CDN URL with SRI).
// Text is drawn as real text (selectable/searchable), using the standard Helvetica fonts.
import { present } from './preview.js';
import { partyLines } from './preview.js';

// Characters the standard PDF fonts (WinAnsiEncoding) can draw.
const WIN_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
function winAnsiOk(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_EXTRA.includes(ch) || ch === '\n';
}
const REPLACE = {
  '\u2009': ' ', '\u200a': ' ', '\u2007': ' ', '\u202f': ' ', '\u2002': ' ', '\u2003': ' ', '\u200b': '',
  '−': '-', '‐': '-', '‑': '-', '‒': '-', '⁄': '/', '…': '...',
  '\u200e': '', '\u200f': '', '\u061c': '', '\t': ' ', '\r': '',
};

export function makeSanitizer() {
  const state = { replaced: false };
  const fn = (text) => {
    let out = '';
    for (const ch of String(text ?? '').normalize('NFC')) {
      if (Object.hasOwn(REPLACE, ch)) { out += REPLACE[ch]; continue; }
      if (winAnsiOk(ch)) { out += ch; continue; }
      // Try stripping accents (e.g. "ő" -> "o") before giving up.
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      if (base && [...base].every(winAnsiOk)) { out += base; state.replaced = true; continue; }
      out += '?';
      state.replaced = true;
    }
    return out;
  };
  fn.state = state;
  return fn;
}

const hasNonWin = (s) => [...s].some((ch) => !winAnsiOk(ch) && !Object.hasOwn(REPLACE, ch));

function hexToRgb(hex, rgb) {
  const n = Number.parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}
function dataUrlBytes(dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function wrap(text, font, size, maxWidth) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/ +/);
    let line = '';
    for (let word of words) {
      // Break words that are longer than the line.
      while (font.widthOfTextAtSize(word, size) > maxWidth && word.length > 1) {
        let cut = word.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxWidth) cut--;
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      const test = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) <= maxWidth) line = test;
      else { if (line) lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

/** Build the PDF and return its bytes. Also reports whether characters had to be substituted. */
export async function buildPdf(doc) {
  const lib = window.PDFLib;
  if (!lib?.PDFDocument) throw new Error('The PDF library did not load. Check your connection or content blocker, then reload the page.');
  const { PDFDocument, StandardFonts, rgb, degrees } = lib;
  const W_ = makeSanitizer();

  // Prefer Latin digits; fall back to ISO codes when the currency symbol can't be drawn.
  let P = present(doc, { latn: true });
  if ([...P.rows.flatMap((r) => [r.price, r.amount]), ...P.totals.map((t) => t.value)].some(hasNonWin)) {
    P = present(doc, { latn: true, code: true });
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle(W_(`${P.L.title} ${doc.number}`.trim()));
  if (doc.business.name) pdf.setAuthor(W_(doc.business.name));
  pdf.setSubject(W_(`${P.L.title} for ${doc.client.name || 'client'}`));
  pdf.setCreator('Invoice Generator (browser)');
  pdf.setProducer('pdf-lib');
  pdf.setCreationDate(new Date());

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [PW, PH] = doc.paper === 'Letter' ? [612, 792] : [595.28, 841.89];
  const M = 48;
  const CW = PW - M * 2;
  const tpl = doc.template;
  const accent = hexToRgb(doc.accent, rgb);
  // Restrained document palette: near-black ink, one grey, hairline rules.
  const ink = rgb(0.09, 0.09, 0.102); // #17171a
  const muted = rgb(0.373, 0.373, 0.4); // #5f5f66
  const line = rgb(0.886, 0.878, 0.855); // #e2e0da

  let page = pdf.addPage([PW, PH]);
  let y = PH - M;

  const text = (s, x, yy, { size = 10, f = font, color = ink, align = 'left', width = 0 } = {}) => {
    const str = W_(s);
    let xx = x;
    if (align !== 'left') {
      const w = f.widthOfTextAtSize(str, size);
      xx = align === 'right' ? x + width - w : x + (width - w) / 2;
    }
    page.drawText(str, { x: xx, y: yy, size, font: f, color });
  };
  const newPage = () => { page = pdf.addPage([PW, PH]); y = PH - M; };
  const ensure = (h, onBreak) => { if (y - h < M + 24) { newPage(); onBreak?.(); } };

  // ---------- Header ----------
  const headTop = y;
  let leftY = y;
  const titleSize = tpl === 'minimal' ? 28 : tpl === 'modern' ? 22 : 18;

  let logo = null;
  if (doc.logo) {
    try {
      const bytes = dataUrlBytes(doc.logo);
      const img = doc.logo.startsWith('data:image/png') ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
      const s = Math.min(150 / img.width, 54 / img.height, 1);
      logo = { img, w: img.width * s, h: img.height * s };
    } catch { /* ignore a bad logo; validated earlier */ }
  }
  const bizWrapped = partyLines(doc.business).flatMap((l) => wrap(W_(l), font, 9, CW * 0.5));
  // Modern: a single accent rule across the top edge of the first page.
  if (tpl === 'modern') page.drawRectangle({ x: 0, y: PH - 5, width: PW, height: 5, color: accent });
  const headColor = ink;
  const headMuted = muted;

  if (logo) {
    page.drawImage(logo.img, { x: M, y: leftY - logo.h, width: logo.w, height: logo.h });
    leftY -= logo.h + 8;
  }
  text(doc.business.name || '', M, leftY - 12, { size: 13, f: bold, color: headColor });
  leftY -= 18;
  for (const wl of bizWrapped) {
    text(wl, M, leftY - 9, { size: 9, color: headMuted });
    leftY -= 12;
  }

  // Title + meta (right column)
  const rightX = M + CW * 0.55;
  const rightW = CW * 0.45;
  let rightY = headTop;
  const titleColor = tpl === 'classic' ? accent : ink;
  const titleText = tpl === 'classic' ? P.L.title.toUpperCase() : P.L.title;
  text(titleText, rightX, rightY - titleSize + 4, { size: titleSize, f: tpl === 'minimal' ? font : bold, color: titleColor, align: 'right', width: rightW });
  rightY -= titleSize + 10;
  for (const m of P.meta) {
    text(m.label, rightX, rightY - 9, { size: 9, color: headMuted, width: rightW * 0.5 });
    text(m.value, rightX, rightY - 9, { size: 9.5, f: bold, color: headColor, align: 'right', width: rightW });
    rightY -= 14;
  }
  y = Math.min(leftY, rightY) - 20;
  if (tpl === 'minimal') {
    page.drawLine({ start: { x: M, y }, end: { x: M + CW, y }, thickness: 0.6, color: line });
    y -= 20;
  }

  // ---------- Client + amount due ----------
  const partyTop = y;
  text(P.L.billTo.toUpperCase(), M, y - 8, { size: 8, f: bold, color: muted });
  y -= 22;
  text(doc.client.name || '-', M, y, { size: 12, f: bold });
  y -= 15;
  for (const l of partyLines(doc.client)) {
    for (const wl of wrap(W_(l), font, 9.5, CW * 0.55)) {
      text(wl, M, y, { size: 9.5, color: muted });
      y -= 13;
    }
  }
  const dueLabel = P.L.showPaid && doc.type !== 'receipt' ? 'BALANCE DUE' : 'TOTAL';
  const dueValue = P.L.showPaid && doc.type !== 'receipt' ? P.balanceText : P.totalText;
  text(dueLabel, rightX, partyTop - 8, { size: 8, f: bold, color: muted, align: 'right', width: rightW });
  text(dueValue, rightX, partyTop - 32, { size: tpl === 'minimal' ? 22 : 18, f: tpl === 'minimal' ? font : bold, color: tpl === 'classic' ? accent : ink, align: 'right', width: rightW });
  y = Math.min(y, partyTop - 44) - 18;

  // ---------- Items table ----------
  const cols = [{ key: 'desc', label: 'Description', w: 0, align: 'left' }, { key: 'qty', label: 'Qty', w: 48, align: 'right' }, { key: 'price', label: 'Unit price', w: 84, align: 'right' }];
  if (P.showDisc) cols.push({ key: 'discount', label: 'Disc.', w: 46, align: 'right' });
  if (P.showTax) cols.push({ key: 'tax', label: 'Tax', w: 46, align: 'right' });
  cols.push({ key: 'amount', label: 'Amount', w: 92, align: 'right' });
  cols[0].w = CW - cols.slice(1).reduce((a, c) => a + c.w, 0);
  const PAD = 6;
  const drawHeader = () => {
    const h = 22;
    // Ruled header: classic gets accent rules above and below, modern an ink rule, minimal a hairline.
    if (tpl === 'classic') page.drawLine({ start: { x: M, y }, end: { x: M + CW, y }, thickness: 1.2, color: accent });
    page.drawLine({
      start: { x: M, y: y - h }, end: { x: M + CW, y: y - h },
      thickness: tpl === 'minimal' ? 0.5 : 0.8, color: tpl === 'classic' ? accent : tpl === 'modern' ? ink : line,
    });
    let x = M;
    for (const c of cols) {
      text(c.label.toUpperCase(), x + PAD, y - 14.5, { size: 7.5, f: tpl === 'minimal' ? font : bold, color: tpl === 'classic' ? ink : muted, align: c.align, width: c.w - PAD * 2 });
      x += c.w;
    }
    y -= h;
  };
  drawHeader();
  P.rows.forEach((r) => {
    const descLines = wrap(W_(r.desc), font, 9.5, cols[0].w - PAD * 2);
    const h = Math.max(1, descLines.length) * 12 + 10;
    ensure(h, drawHeader);
    let x = M;
    for (const c of cols) {
      if (c.key === 'desc') {
        descLines.forEach((dl, i) => text(dl, x + PAD, y - 15 - i * 12, { size: 9.5 }));
      } else {
        text(r[c.key], x + PAD, y - 15, { size: 9.5, align: 'right', width: c.w - PAD * 2, f: c.key === 'amount' ? bold : font });
      }
      x += c.w;
    }
    y -= h;
    page.drawLine({ start: { x: M, y }, end: { x: M + CW, y }, thickness: 0.5, color: line });
  });
  if (!P.rows.length) { text('No line items', M + PAD, y - 15, { size: 9.5, color: muted }); y -= 24; }
  y -= 14;

  // ---------- Totals ----------
  const tx = M + CW * 0.5;
  const tw = CW * 0.5;
  ensure(P.totals.length * 18 + 10);
  const totalsTop = y;
  for (const row of P.totals) {
    if (row.strong) {
      page.drawLine({ start: { x: tx, y: y + 2 }, end: { x: tx + tw, y: y + 2 }, thickness: tpl === 'minimal' ? 0.5 : 0.8, color: tpl === 'minimal' ? line : ink });
    }
    text(row.label, tx + PAD, y - 11, { size: row.strong ? 10.5 : 9.5, f: row.strong ? bold : font, color: row.strong ? ink : muted, width: tw * 0.6 });
    text(row.value, tx, y - 11, { size: row.strong ? 10.5 : 9.5, f: bold, color: row.strong && tpl !== 'minimal' ? accent : ink, align: 'right', width: tw - PAD });
    y -= 20;
  }
  if (P.paid) {
    page.drawText('PAID', {
      x: M + 30, y: totalsTop - 50, size: 42, font: bold, color: rgb(0.184, 0.42, 0.227), opacity: 0.32, rotate: degrees(14),
    });
  }
  y -= 10;

  // ---------- Notes / terms / payment ----------
  for (const [label, body] of [['PAYMENT DETAILS', doc.payment], ['NOTES', doc.notes], ['TERMS & CONDITIONS', doc.terms]]) {
    if (!body) continue;
    const lines = wrap(W_(body), font, 9.5, CW);
    ensure(30);
    text(label, M, y - 8, { size: 8, f: bold, color: muted });
    y -= 22;
    for (const l of lines) {
      ensure(13);
      text(l, M, y, { size: 9.5 });
      y -= 13;
    }
    y -= 10;
  }

  // ---------- Signature ----------
  if (doc.signature || doc.signName) {
    ensure(100);
    const sx = M + CW - 200;
    let sy = y - 10;
    if (doc.signature) {
      try {
        const img = await pdf.embedPng(dataUrlBytes(doc.signature));
        const s = Math.min(180 / img.width, 60 / img.height, 1);
        page.drawImage(img, { x: sx + (200 - img.width * s) / 2, y: sy - img.height * s, width: img.width * s, height: img.height * s });
        sy -= img.height * s + 4;
      } catch { /* ignore */ }
    } else {
      sy -= 40;
    }
    page.drawLine({ start: { x: sx, y: sy }, end: { x: sx + 200, y: sy }, thickness: 0.7, color: ink });
    text(doc.signName || 'Authorized signature', sx, sy - 13, { size: 9, color: muted, align: 'center', width: 200 });
    y = sy - 24;
  }

  // ---------- Footer: page numbers ----------
  const pages = pdf.getPages();
  pages.forEach((pg, i) => {
    const label = W_(`${P.L.title} ${doc.number}  ·  Page ${i + 1} of ${pages.length}`.replace('·', '-'));
    const size = 8;
    pg.drawText(label, { x: PW - M - font.widthOfTextAtSize(label, size), y: M / 2, size, font, color: muted });
  });

  const bytes = await pdf.save();
  return { bytes, substituted: W_.state.replaced };
}
