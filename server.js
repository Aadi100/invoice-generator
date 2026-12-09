// Tiny dependency-free static file server for local development.
// Binds to 127.0.0.1 only. Usage: node server.js [port]   (or PORT=xxxx)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

// Text types worth compressing (fonts and images are already compressed).
const COMPRESSIBLE = /^(text\/|application\/(json|xml|manifest\+json)|image\/svg\+xml)/;

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const DEFAULT_PORT = 8089;

const rawPort = process.argv[2] ?? process.env.PORT ?? DEFAULT_PORT;
const PORT = Number.parseInt(String(rawPort), 10);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Invalid port: ${rawPort}`);
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

// Files that must never be served even though they live in the project root.
const BLOCKED = new Set(['server.js', 'package.json', 'package-lock.json']);

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(body);
}

// Long-lived caching for fonts; a day for social/icon images; HTML and app code stay no-cache.
const DAY_CACHED = new Set(['og-image.png', 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png', 'icon-512.png']);
function cacheControlFor(filePath) {
  const rel = path.relative(ROOT, filePath).split(path.sep);
  if (rel[0] === 'fonts') return 'public, max-age=31536000, immutable';
  if (rel.length === 1 && DAY_CACHED.has(rel[0])) return 'public, max-age=86400';
  return 'no-cache';
}

// Friendly HTML 404 page (falls back to plain text if 404.html is missing).
function sendNotFound(req, res) {
  fs.readFile(path.join(ROOT, '404.html'), (err, buf) => {
    if (err) return send(res, 404, 'Not Found');
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

function resolveSafe(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const segments = decoded.split(/[\\/]+/).filter(Boolean);
  // Reject dot-files / dot-dirs (".git", "..", ".env") outright.
  if (segments.some((s) => s.startsWith('.'))) return null;
  if (segments.some((s) => s === 'node_modules')) return null;
  const resolved = path.resolve(ROOT, ...segments);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  if (segments.length === 1 && BLOCKED.has(segments[0])) return null;
  return resolved;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
  }
  let pathname;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return send(res, 400, 'Bad Request');
  }
  let filePath = resolveSafe(pathname);
  if (!filePath) return send(res, 403, 'Forbidden');

  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      return fs.stat(filePath, (err2, stat2) => serveFile(err2, stat2));
    }
    serveFile(err, stat);
  });

  function serveFile(err, stat) {
    if (err || !stat.isFile()) return sendNotFound(req, res);
    const type = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const compressible = COMPRESSIBLE.test(type);
    const gzip = compressible && stat.size > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const headers = {
      'Content-Type': type,
      'Cache-Control': cacheControlFor(filePath),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
    };
    if (compressible) headers.Vary = 'Accept-Encoding';
    if (gzip) headers['Content-Encoding'] = 'gzip';
    else headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    if (gzip) stream.pipe(createGzip()).pipe(res);
    else stream.pipe(res);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Serving ${ROOT}`);
  console.log(`Open http://127.0.0.1:${PORT}/  (Ctrl+C to stop)`);
});
