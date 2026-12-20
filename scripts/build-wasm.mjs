import { execFileSync } from 'node:child_process';
import { mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (cmd, args, env=process.env) => execFileSync(cmd, args, {cwd: root, stdio: 'inherit',env});
run('rustup', ['target', 'add', 'wasm32-unknown-unknown']);
const out = new URL('../src/generated/', import.meta.url);
await mkdir(out, {recursive:true});
for(const [name,feature] of [['surface-transport.wasm','-simd128'],['surface-transport-simd.wasm','+simd128']]){
  run('cargo', ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown',
    '--manifest-path', 'wasm/surface-transport/Cargo.toml'],
    {...process.env,RUSTFLAGS:((process.env.RUSTFLAGS??'')+' -C target-feature='+feature).trim()});
  await copyFile(new URL('../wasm/surface-transport/target/wasm32-unknown-unknown/release/surv_surface.wasm', import.meta.url),new URL(name,out));
}
