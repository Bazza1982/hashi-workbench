import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BROWSER_BRANDING } from '../src/features/workbench-shell/browserBranding.js';

// One bold, straight H. Its integer-aligned outline remains legible at 16px;
// neither host fonts nor the full five-letter wordmark are used for tiny icons.
const MONOGRAM = 'M0 0H24V36H56V0H80V96H56V60H24V96H0Z';
const publicRoot = new URL('../public/', import.meta.url);
const iconRoot = new URL('icons/v2/', publicRoot);
await mkdir(iconRoot, { recursive: true });

function svgFor(theme, { master = false, favicon = false, maskable = false } = {}) {
  const palette = BROWSER_BRANDING[theme];
  // 16px favicon: H spans x=3..13, y=2..14; stems are exactly 3px wide.
  // Maskable glyph's bounding-box corners are inside the central 80% circle.
  const scale = favicon ? 4 : maskable ? 3 : 3.25;
  const width = 80 * scale;
  const height = 96 * scale;
  const defs = master ? `<defs>
    <radialGradient id="red" cx="0%" cy="0%" r="85%">
      <stop stop-color="${palette.foreground}" stop-opacity=".38"/>
      <stop offset=".75" stop-color="${palette.foreground}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="cyan" cx="100%" cy="100%" r="90%">
      <stop stop-color="${BROWSER_BRANDING.cli.foreground}" stop-opacity=".32"/>
      <stop offset=".75" stop-color="${BROWSER_BRANDING.cli.foreground}" stop-opacity="0"/>
    </radialGradient>
  </defs>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <title>HASHI ${master ? 'Master' : theme}</title>
  ${defs}
  <rect width="512" height="512" fill="${palette.background}"/>
  ${master ? '<rect width="512" height="512" fill="url(#red)"/><rect width="512" height="512" fill="url(#cyan)"/>' : ''}
  <g data-monogram="H" transform="translate(${(512 - width) / 2} ${(512 - height) / 2}) scale(${scale})">
    <path fill="${palette.foreground}" d="${MONOGRAM}"/>
  </g>
</svg>\n`;
}
async function savePng(svg, filename, size) {
  // Full-bleed opaque square; the operating system supplies corner/shape masks.
  const bytes = await sharp(Buffer.from(svg), { density: 288 })
    .resize(size, size).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
  await writeFile(new URL(filename, iconRoot), bytes);
  return bytes;
}
const fallback = [];
for (const theme of Object.keys(BROWSER_BRANDING)) {
  const icon = svgFor(theme);
  const favicon = svgFor(theme, { favicon: true });
  await writeFile(new URL(`hashi-${theme}.svg`, iconRoot), icon);
  await writeFile(new URL(`favicon-${theme}.svg`, iconRoot), favicon);
  await savePng(icon, `hashi-${theme}-512.png`, 512);
  for (const size of [16, 32, 64]) {
    const bytes = await savePng(favicon, `favicon-${theme}-${size}.png`, size);
    if (theme === 'dark' && size <= 32) fallback.push({ size, bytes });
  }
}
const master = svgFor('dark', { master: true });
const maskable = svgFor('dark', { master: true, maskable: true });
await writeFile(new URL('hashi-master.svg', iconRoot), master);
await writeFile(new URL('hashi-master-maskable.svg', iconRoot), maskable);
for (const size of [180, 192, 512]) {
  const bytes = await savePng(master, `hashi-master-${size}.png`, size);
  if (size === 180) await writeFile(new URL('apple-touch-icon.png', publicRoot), bytes);
}
await savePng(maskable, 'hashi-master-maskable-512.png', 512);

const directory = Buffer.alloc(6 + 16 * fallback.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(fallback.length, 4);
let offset = directory.length;
for (const [index, { size, bytes }] of fallback.entries()) {
  const entry = 6 + 16 * index;
  directory[entry] = size; directory[entry + 1] = size;
  directory.writeUInt16LE(1, entry + 4); directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(bytes.length, entry + 8); directory.writeUInt32LE(offset, entry + 12);
  offset += bytes.length;
}
await writeFile(new URL('favicon.ico', publicRoot), Buffer.concat([directory, ...fallback.map(({ bytes }) => bytes)]));
console.log(`Generated versioned HASHI H artwork in ${fileURLToPath(iconRoot)}`);
