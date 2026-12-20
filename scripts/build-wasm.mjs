import { execFileSync } from 'node:child_process';
import { mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (cmd, args) => execFileSync(cmd, args, {cwd: root, stdio: 'inherit'});
// No registry dependencies; Rust's standard wasm32-unknown-unknown target is sufficient.
run('rustup', ['target', 'add', 'wasm32-unknown-unknown']);
run('cargo', ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown',
  '--manifest-path', 'wasm/surface-transport/Cargo.toml']);
const out = new URL('../src/generated/', import.meta.url);
await mkdir(out, {recursive:true});
await copyFile(new URL('../wasm/surface-transport/target/wasm32-unknown-unknown/release/surv_surface.wasm', import.meta.url),
  new URL('surface-transport.wasm', out));
