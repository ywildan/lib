import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_DIR = path.resolve(process.cwd(), 'apps/web/dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

const MAX_INITIAL_JS_GZIP_KB = 150;
const MAX_INITIAL_CSS_GZIP_KB = 30;

if (!fs.existsSync(INDEX_HTML)) {
  console.error(`[budget] Missing ${INDEX_HTML}. Run "npm run build" first.`);
  process.exit(1);
}

const html = fs.readFileSync(INDEX_HTML, 'utf8');

function extractHrefs(regex) {
  const results = new Set();
  let match;
  while ((match = regex.exec(html)) !== null) {
    const ref = match[1].replace(/^\//, '');
    if (ref.startsWith('assets/')) results.add(ref);
  }
  return [...results];
}

const initialJsFiles = new Set([
  ...extractHrefs(/<script[^>]+src="([^"]+\.js)"/g),
  ...extractHrefs(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g),
  ...extractHrefs(/<link[^>]+href="([^"]+\.js)"[^>]+rel="modulepreload"/g),
]);

const initialCssFiles = new Set([
  ...extractHrefs(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/g),
  ...extractHrefs(/<link[^>]+href="([^"]+\.css)"[^>]+rel="stylesheet"/g),
]);

function gzipSize(relPath) {
  const full = path.join(DIST_DIR, relPath);
  const raw = fs.readFileSync(full);
  const gz = zlib.gzipSync(raw, { level: 9 });
  return { rawBytes: raw.length, gzipBytes: gz.length };
}

let totalJsGzip = 0;
let totalCssGzip = 0;

console.log('=== StudyShelf Initial Bundle Performance Budget Check ===');
for (const file of initialJsFiles) {
  const { rawBytes, gzipBytes } = gzipSize(file);
  totalJsGzip += gzipBytes;
  console.log(`  [initial JS]  ${file.padEnd(42)} ${(rawBytes / 1024).toFixed(1)} KB raw | ${(gzipBytes / 1024).toFixed(1)} KB gzip`);
}

for (const file of initialCssFiles) {
  const { rawBytes, gzipBytes } = gzipSize(file);
  totalCssGzip += gzipBytes;
  console.log(`  [initial CSS] ${file.padEnd(42)} ${(rawBytes / 1024).toFixed(1)} KB raw | ${(gzipBytes / 1024).toFixed(1)} KB gzip`);
}

const assetsDir = path.join(DIST_DIR, 'assets');
if (fs.existsSync(assetsDir)) {
  const allAssets = fs.readdirSync(assetsDir).map((f) => `assets/${f}`);
  const lazyAssets = allAssets.filter(
    (f) => (f.endsWith('.js') || f.endsWith('.css')) && !initialJsFiles.has(f) && !initialCssFiles.has(f)
  );
  if (lazyAssets.length > 0) {
    console.log('--- Lazy-loaded route & feature chunks (excluded from initial load) ---');
    for (const file of lazyAssets) {
      const { rawBytes, gzipBytes } = gzipSize(file);
      console.log(`  [lazy chunk]  ${file.padEnd(42)} ${(rawBytes / 1024).toFixed(1)} KB raw | ${(gzipBytes / 1024).toFixed(1)} KB gzip`);
    }
  }
}

const jsKb = totalJsGzip / 1024;
const cssKb = totalCssGzip / 1024;

console.log('----------------------------------------------------------');
console.log(`Total Initial JS (gzip):  ${jsKb.toFixed(2)} KB  (budget <= ${MAX_INITIAL_JS_GZIP_KB} KB)`);
console.log(`Total Initial CSS (gzip): ${cssKb.toFixed(2)} KB  (budget <= ${MAX_INITIAL_CSS_GZIP_KB} KB)`);

let failed = false;
if (jsKb > MAX_INITIAL_JS_GZIP_KB) {
  console.error(`FAIL: Initial JS (${jsKb.toFixed(2)} KB gzip) exceeds ${MAX_INITIAL_JS_GZIP_KB} KB budget!`);
  failed = true;
}
if (cssKb > MAX_INITIAL_CSS_GZIP_KB) {
  console.error(`FAIL: Initial CSS (${cssKb.toFixed(2)} KB gzip) exceeds ${MAX_INITIAL_CSS_GZIP_KB} KB budget!`);
  failed = true;
}

if (failed) {
  process.exit(1);
}
console.log('PASS: All initial bundle budgets satisfied.');
