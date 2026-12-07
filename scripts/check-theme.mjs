import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const css = read('style.css');
const token = name => {
  const match = css.match(new RegExp('^\\s*--' + name + ':\\s*(#[0-9a-f]{6});', 'mi'));
  assert.ok(match, 'Missing color token: ' + name);
  return match[1].toLowerCase();
};
const primary = token('color-primary');
const secondary = token('color-secondary');
const background = token('color-background');
const surface = token('color-surface');
const foreground = token('color-foreground');
const onPrimary = token('color-on-primary');
const annotations = read('src/ui-colors.ts');
assert.ok(annotations.includes("orbit: '" + secondary + "'"), 'Orbit color must match secondary');
assert.ok(annotations.includes("selectedOrbit: '" + primary + "'"), 'Selected orbit must match primary');
const manifest = JSON.parse(read('public/manifest.webmanifest'));
assert.equal(manifest.theme_color, background);
assert.equal(manifest.background_color, background);
assert.ok(read('index.html').includes('name="theme-color" content="' + background + '"'));
for (const size of [192, 512]) {
  const icon = readFileSync(new URL('../public/assets/app-icon-' + size + '.png', import.meta.url));
  assert.equal(icon.readUInt32BE(16), size);
  assert.equal(icon.readUInt32BE(20), size);
  let palette;
  for (let i = 8; i + 12 <= icon.length;) {
    const length = icon.readUInt32BE(i);
    if (icon.toString('ascii', i + 4, i + 8) === 'PLTE') palette = icon.subarray(i + 8, i + 8 + length);
    i += length + 12;
  }
  assert.ok(palette, 'Expected indexed PNG palette');
  const colors = [];
  for (let i = 0; i < palette.length; i += 3) colors.push('#' + palette.subarray(i, i + 3).toString('hex'));
  for (const color of [primary, background, onPrimary]) assert.ok(colors.includes(color), 'Missing icon color ' + color);
}
const luminance = hex => {
  const rgb = hex.slice(1).match(/../g).map(c => parseInt(c, 16) / 255)
    .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
};
function checkContrast(a, b) {
  const pair = [luminance(a), luminance(b)].sort((a, b) => b - a);
  const ratio = (pair[0] + .05) / (pair[1] + .05);
  assert.ok(ratio >= 4.5, a + ' / ' + b + ': ' + ratio.toFixed(2) + ' below AA for normal text');
  console.log(a + ' / ' + b + ': ' + ratio.toFixed(2) + ':1');
}
for (const bg of [background, surface]) {
  for (const fg of [primary, secondary, foreground]) checkContrast(fg, bg);
}
checkContrast(onPrimary, primary);
checkContrast(onPrimary, token('color-primary-hover'));
console.log('SurV theme checks passed.');
