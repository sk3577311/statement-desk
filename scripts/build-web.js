'use strict';
// Builds web/ (hosted product assets) and dist/bank-explorer.html (single-file offline explorer).
const fs = require('node:fs');
const path = require('node:path');
const R = path.join(__dirname, '..');
const rd = p => fs.readFileSync(path.join(R, p), 'utf8');
const wr = (p, s) => { fs.mkdirSync(path.dirname(path.join(R, p)), { recursive: true }); fs.writeFileSync(path.join(R, p), s); };
const cp = (a, b) => { fs.mkdirSync(path.dirname(path.join(R, b)), { recursive: true }); fs.copyFileSync(path.join(R, a), path.join(R, b)); };

const LIBS = { 'xlsx.full.min.js': 'node_modules/xlsx/dist/xlsx.full.min.js', 'chart.umd.js': 'node_modules/chart.js/dist/chart.umd.js',
  // pdf.js 6 ships ES modules only; the legacy build supports older phone browsers.
  'pdf.min.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs', 'pdf.worker.min.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs' };
for (const [name, src] of Object.entries(LIBS)) cp(src, 'web/vendor/' + name);

const BM = w => `@fontsource/bodoni-moda/files/bodoni-moda-latin-${w}.woff2`, TW = w => `@fontsource/titillium-web/files/titillium-web-latin-${w}-normal.woff2`;
const FONTS = [['Bodoni Moda', 500, BM('500-normal')], ['Bodoni Moda', 600, BM('600-normal')], ['Bodoni Moda', 700, BM('700-normal')],
  ['Bodoni Moda', 500, BM('500-italic'), 'italic'], ['Bodoni Moda', 600, BM('600-italic'), 'italic'],
  ['Titillium Web', 400, TW(400)], ['Titillium Web', 600, TW(600)], ['Titillium Web', 700, TW(700)],
  ['IBM Plex Mono', 400, '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2'], ['IBM Plex Mono', 500, '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2']];
let fontsCss = '/* Self-hosted fonts (SIL Open Font License) so no third party sees your users. */\n';
for (const [family, weight, src, style = 'normal'] of FONTS) {
  const file = path.basename(src); cp('node_modules/' + src, 'web/vendor/fonts/' + file);
  fontsCss += `@font-face{font-family:"${family}";font-style:${style};font-weight:${weight};font-display:swap;src:url(/vendor/fonts/${file}) format("woff2")}\n`;
}
wr('web/fonts.css', fontsCss);

// Hosted explorer page: no inline scripts (strict CSP), same-origin libraries.
const page = rd('explorer-src/page.html');
const fontLinks = /<link rel="preconnect"[^>]*>\n<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^>]*>\n/;
if (!fontLinks.test(page)) throw new Error('font link block not found in page.html');
const hostStyle = `<style>.hostbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;font-size:.88rem}.hostbar a{color:var(--accent);font-weight:600;text-decoration:none}.hostbar a:hover{text-decoration:underline}.hostbar-status{color:var(--ink-3)}.hostbar-status[data-bad="1"]{color:var(--debit);font-weight:600}</style>\n`;
const hosted = page.replace(fontLinks, () => '<link rel="stylesheet" href="/fonts.css">\n' + hostStyle)
  .replace('<!--LIBS-->', () => Object.keys(LIBS).filter(n => !n.startsWith('pdf')).map(n => `<script src="/vendor/${n}"></script>`).join('\n'))
  .replace('<script>\n/*APP*/\n</script>', () => '<script src="/explorer/host.js"></script>\n<script src="/explorer/app.js"></script>');
if (/<script>/.test(hosted)) throw new Error('inline script left in hosted explorer');
wr('web/explorer.html', '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="robots" content="noindex">\n</head>\n<body>\n' + hosted + '\n</body>\n</html>\n');
cp('explorer-src/app.js', 'web/explorer/app.js');
cp('explorer-src/host.js', 'web/explorer/host.js');

// Offline single-file explorer (free download / lead magnet): everything embedded.
const lib = n => rd(LIBS[n]);
const offlineLibs = `<script>${lib('xlsx.full.min.js')}</script>\n<script>${lib('chart.umd.js')}</script>\n<script type="text/plain" id="lib-pdf">${lib('pdf.min.mjs')}</script>\n<script type="text/plain" id="lib-pdfworker">${lib('pdf.worker.min.mjs')}</script>`;
// Function replacements: inlined code contains $$ and $' which a string replacement would treat as patterns.
const appCode = `window.BTE_SAMPLE_CSV = ${JSON.stringify(rd('explorer-src/sample.csv'))};\n` + rd('explorer-src/app.js');
const offline = page.replace('<!--LIBS-->', () => offlineLibs).replace('/*APP*/', () => appCode);
wr('dist/bank-explorer.html', '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n</head>\n<body>\n' + offline + '\n</body>\n</html>\n');
console.log('built web/ and dist/bank-explorer.html');
