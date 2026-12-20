import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';

const dist=new URL('../dist/',import.meta.url);
const base=process.env.SURV_BASE_PATH || '/SurV/';
const origin='https://pcs1265.github.io';
const scope=new URL(base,origin);
const html=await readFile(new URL('index.html',dist),'utf8');
const manifest=JSON.parse(await readFile(new URL('manifest.webmanifest',dist),'utf8'));
const sw=await readFile(new URL('sw.js',dist),'utf8');
const build=JSON.parse(sw.match(/^const build = (.+);$/m)[1]);
const refs=[...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map(m=>m[1]);
assert.ok(refs.some(path=>/\.js$/.test(path)),'Missing application JS');
assert.ok(refs.some(path=>/\.css$/.test(path)),'Missing application CSS');
assert.equal(new URL(manifest.start_url,scope).href,scope.href);
assert.equal(new URL(manifest.scope,scope).href,scope.href);
for(const path of [...refs,...manifest.icons.map(icon=>icon.src)]){
  const url=new URL(path,scope);
  assert.equal(url.origin,scope.origin,'Unexpected external asset: '+path);
  assert.ok(url.pathname.startsWith(base),'Asset escapes Pages base: '+path);
  const relative=decodeURIComponent(url.pathname.slice(base.length));
  assert.ok((await stat(new URL(relative,dist))).isFile(),'Missing '+relative);
  assert.ok(build.assets.includes(relative),'Asset is not precached: '+relative);
}
for(const asset of build.assets){
  assert.ok(!asset.startsWith('/'),'Precache must be scope-relative: '+asset);
  assert.ok((await stat(new URL(asset,dist))).isFile(),'Missing precache asset: '+asset);
}
assert.ok(build.assets.includes('assets/aurora-integral-v1.bin'),'Missing optical LUT');
console.log('Pages build verified:',scope.href,build.assets.length,'precache files');
