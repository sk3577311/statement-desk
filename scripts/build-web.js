'use strict';
// Copies self-hosted libraries and fonts into web/.
const fs = require('node:fs');
const path = require('node:path');
const R = path.join(__dirname, '..');
const wr = (p, s) => { fs.mkdirSync(path.dirname(path.join(R, p)), { recursive: true }); fs.writeFileSync(path.join(R, p), s); };
const cp = (a, b) => { fs.mkdirSync(path.dirname(path.join(R, b)), { recursive: true }); fs.copyFileSync(path.join(R, a), path.join(R, b)); };

const LIBS = { 'xlsx.full.min.js': 'node_modules/xlsx/dist/xlsx.full.min.js' };
for (const [name, src] of Object.entries(LIBS)) cp(src, 'web/vendor/' + name);

const IN = w => `@fontsource/inter/files/inter-latin-${w}-normal.woff2`;
const SG = w => `@fontsource/space-grotesk/files/space-grotesk-latin-${w}-normal.woff2`;
const FONTS = [['Inter', 400, IN(400)], ['Inter', 500, IN(500)], ['Inter', 600, IN(600)], ['Inter', 700, IN(700)],
  ['Space Grotesk', 400, SG(400)], ['Space Grotesk', 500, SG(500)], ['Space Grotesk', 700, SG(700)],
  ['IBM Plex Mono', 400, '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2'], ['IBM Plex Mono', 500, '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2']];
let fontsCss = '/* Self-hosted fonts (SIL Open Font License) so no third party sees your users. */\n';
for (const [family, weight, src, style = 'normal'] of FONTS) {
  const file = path.basename(src); cp('node_modules/' + src, 'web/vendor/fonts/' + file);
  fontsCss += `@font-face{font-family:"${family}";font-style:${style};font-weight:${weight};font-display:swap;src:url(/vendor/fonts/${file}) format("woff2")}\n`;
}
wr('web/fonts.css', fontsCss);

console.log('built web/');
