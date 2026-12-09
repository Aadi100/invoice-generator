# Invoice Generator

Make invoices, quotes and receipts in your browser. It has a live preview, three templates, PDFs with selectable text, and shareable links. There's no account and no backend, and your documents stay on your device.

## Features

- **Document types**: Invoice, Quote and Receipt. Labels, totals and the "PAID" stamp adapt to the type.
- **Parties**: business and client details. Either can be saved as a reusable **profile** in `localStorage`.
- **Logo upload**: accepts PNG, JPEG, WebP and GIF up to 5 MB. The type is validated by MIME type *and* magic bytes. Images are decoded and re-encoded, downscaled to at most 480×200 px and kept small (PNG, or JPEG if smaller). Re-encoding also strips metadata. SVG is rejected.
- **Line items**: add, remove and reorder (↑/↓ buttons). Each line has quantity (up to 3 decimals), unit price, a per-line discount % and a per-line tax %.
- **Totals**: a global discount (% or a fixed amount, applied before tax), up to 5 global taxes (VAT/GST…), shipping, amount paid or "paid in full", and balance due.
- **Decimal-safe money math**: amounts are stored as integer **minor units** (cents, or yen for zero-decimal currencies, or fils for 3-decimal ones). Quantities are integer thousandths and percentages are integer thousandths of a percent. Products use `BigInt` with round-half-away-from-zero, so binary floating point never touches money.
- **Multi-currency**: about 300 ISO currencies, with formatting through `Intl.NumberFormat` and a selectable locale (e.g. `de-DE` gives "1.234,56 €"). Switching currency converts amounts between 0-, 2- and 3-decimal currencies.
- **Numbering**: auto-incrementing `INV-0001` / `QUO-0001` / `RCT-0001` per type. The counter advances only when a number is actually used (PDF download, draft save or share), and "Use next #" fills in the next free number.
- **Dates**: issue date, due date (or "valid until" on quotes), and quick Net 7/14/30 buttons.
- **Notes, terms and payment details.**
- **Signature pad**: a canvas driven by Pointer Events, so it works with mouse, pen (pressure-aware) and touch. Strokes are smoothed, it is HiDPI-aware, and it has undo and clear. The signature is stored as a trimmed transparent PNG.
- **Live preview** with 3 templates (Classic, Modern, Minimal), an accent colour, and A4 or US Letter paper.
- **PDF**: generated client-side with **pdf-lib 1.17.1** (pinned, loaded from jsDelivr with Subresource Integrity). Text is real PDF text, so it can be selected and searched. Long item lists flow onto more pages with repeated table headers and page numbers.
- **Drafts**: save, open and delete documents in `localStorage`. The working document is autosaved.
- **Import/Export JSON**: imports go through the same strict validator as share links.
- **Shareable link**: see below.
- Light theme by default with a dark-theme toggle, responsive layout, labels on every control, visible focus states, and an `aria-live` status region.

## Shareable links

Clicking **Share link** serialises the document to JSON, compresses it with the browser's built-in `CompressionStream('deflate-raw')`, and base64url-encodes it into the URL hash (`#doc=z…`). The hash is never sent to any server.

Opening such a link:

1. Caps the hash length (32 KB) **before** decoding.
2. Decompresses with a streaming **output cap** (600 KB), which defeats decompression bombs.
3. Requires the result to be strict UTF-8 and valid JSON.
4. **Validates strictly against the schema**: unknown keys at any level are rejected (including `__proto__`). Every field must have the right type. Strings have length limits and no control or bidi-override characters. Integers have ranges. Dates must be real calendar dates. The currency must be a supported ISO code and the locale a valid BCP-47 tag. The accent must be `#rrggbb`. Images must be PNG/JPEG data URLs whose bytes match the declared type, within size limits. Lists are capped (100 items, 5 taxes).
5. Renders the document **read-only**, with **Download PDF**, **Edit a copy** and **Close** buttons.

If the link would be longer than 30,000 characters, the signature and then the logo are left out, and the share dialog says so. The UI warns that hash links are **not encrypted**, so anyone holding the link can read everything in it.

## Run it

Requires Node 18+. There are no dependencies to install.

```bash
cd invoice-generator
npm run serve          # or: node server.js 8089
```

Open **http://127.0.0.1:8089/**. ES modules need to be served over http, so opening the file directly won't work.

```bash
npm test               # 31 unit tests: money math, schema validation, share links
npm run check          # node --check on all JS files
```

`server.js` is a tiny dependency-free static server. It binds to 127.0.0.1 only, serves GET and HEAD only, blocks path traversal and dot-files, refuses to serve `server.js` and `package.json`, and sets correct MIME types plus `nosniff`.

## Browser requirements

Current Chrome, Edge, Firefox or Safari (2023+). It relies on ES modules, `CompressionStream` (Chrome 80, Firefox 113, Safari 16.4), Pointer Events, `<dialog>` and `Intl.NumberFormat`. Without `CompressionStream`, links still work but are longer (uncompressed `#doc=j…`). Generating PDFs needs the pdf-lib script from `cdn.jsdelivr.net`, so content blockers or an offline machine will block PDF export, and the app shows an error message when that happens.

## Privacy

- No backend, analytics or tracking. The only network request apart from the page itself is the pinned pdf-lib script, and SRI verifies its integrity.
- Drafts, profiles, the working document and number counters are stored in this browser's `localStorage`. Clearing site data deletes them.
- Share links contain the full document data (names, addresses, amounts, and possibly the logo and signature). They are **not encrypted**. Anyone with the link can read it, and links may end up in browser history, chat logs or link previews. Share them only with the intended recipient.
- Content-Security-Policy: `default-src 'self'`; scripts only from self and `https://cdn.jsdelivr.net` (the pinned file has an SRI hash); no inline scripts or styles; images limited to self, `data:` and `blob:`. All user and link data is inserted with `textContent` / `createElement`, never `innerHTML`.

## Limitations

- **PDF fonts**: the PDF uses the built-in Helvetica fonts (WinAnsi / Latin-1 character set), which keeps files small and text selectable. Characters outside that set are handled like this: accents are stripped where possible, currency symbols such as ₹ or ₦ are printed as ISO codes (`INR 1,234.00`), and anything else (CJK, Arabic, Cyrillic, emoji) becomes `?`. The app warns you when this happens. The on-screen preview shows every script correctly. Fully supporting other scripts in the PDF would mean embedding a Unicode font (about 100 KB or more per script).
- The PDF layout approximates the HTML preview. They match closely but are not pixel-identical.
- Logos and signatures often push links past the size limit, so they are dropped from links (with a warning). The PDF always includes them.
- Amounts are limited to 100 billion with 2 decimals, quantities to 1,000,000, and documents to 100 line items.
- Numbers typed as `1,234` are read as 1234 (thousands separator), while `1,5` is read as 1.5. Mixed formats such as `1.234,56` are handled. Check the preview if in doubt.
- `localStorage` usually holds about 5 MB. Many drafts with logos can fill it, and the app warns when saving fails.

## What was tested

- `npm test` passes all 31 tests. They cover exact money math, including discount, tax and rounding cases and zero- and three-decimal currencies, plus strict schema rejection cases and share-link round trips. The tests also check that an oversized signature is dropped and reported, that tampered or garbage hashes are rejected, and that a decompression bomb is refused.
- `npm run check` (`node --check` on every JS file) passes.
- A headless Microsoft Edge end-to-end run passed. It filled the form, added items and taxes, drew a signature, switched templates, types, currencies and locales, downloaded a PDF, saved a draft, created a share link, opened the read-only shared view and downloaded its PDF. A tampered link was rejected with a visible error, and no console errors appeared. Text was extracted from the generated PDF to confirm it is real, selectable text.
- The static server was checked to return 200 for app files, 403 for traversal, dot-files and `server.js`, and 405 for POST.
- A 100-item document with long notes and terms was generated in all 3 templates in headless Edge. Each produced a valid 8-page PDF of about 25 KB.
- Not tested: Safari and Firefox, and real touch devices for the signature pad. Pointer Events should cover touch, but this was only checked with synthetic events. The visual layout of multi-page PDFs was not inspected by eye.

## Files

```
index.html         UI + CSP + pinned pdf-lib (SRI)
css/styles.css     App theme (dark/light) + 3 preview templates
js/app.js          Wiring: form/state, items, taxes, profiles, drafts, share, shared view
js/money.js        Integer/BigInt money math, parsing, Intl formatting
js/schema.js       Defaults + strict validator (unknown keys, types, lengths, ranges, images)
js/share.js        CompressionStream + base64url links with size/bomb caps
js/storage.js      localStorage drafts, profiles, counters (re-validated on read)
js/preview.js      HTML preview renderer (createElement only)
js/pdf.js          pdf-lib PDF renderer (3 templates, pagination, WinAnsi sanitising)
js/signature.js    Pointer-events signature pad
js/logo.js         Logo validation, downscale, re-encode
tests/run.mjs      Node unit tests
server.js          Local static server (127.0.0.1)
```

## Ownership

Built and maintained by Radixyn. © 2026 Radixyn. All rights reserved. See [LICENSE](LICENSE). Third-party libraries and models keep their own licenses.
