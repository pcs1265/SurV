import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = new URL('../dist/', import.meta.url);
const workerOutput = new URL('sw.js', output);
const worker = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8');
const files = (await readdir(output, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && !entry.name.endsWith('.txt'))
  .map(entry => join(entry.parentPath, entry.name))
  .filter(file => file !== fileURLToPath(workerOutput))
  .sort();
const version = createHash('sha256').update(worker);
const assets = [];

for (const file of files) {
  const asset = relative(fileURLToPath(output), file).split(sep).join('/');
  assets.push(asset);
  version.update(JSON.stringify(asset)).update(await readFile(file));
}

const config = JSON.stringify({ version: version.digest('hex').slice(0, 16), assets });
await writeFile(workerOutput, `const build = ${config};\n${worker}`);
