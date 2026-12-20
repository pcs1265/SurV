import { parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { installSurfaceWasm,wasmSimdActive } from '../src/surface-wasm.ts';
import { createAtmosphereColumnData } from '../src/atmosphere-column.ts';
await installSurfaceWasm(Uint8Array.from(await readFile(new URL('../src/generated/surface-transport-simd.wasm',import.meta.url))).buffer);
parentPort.on('message',({key,start,end})=>{
  const part=createAtmosphereColumnData(key,start,end);
  parentPort.postMessage(part,[part.buffer]);
});
parentPort.postMessage({ready:true,simd:wasmSimdActive()});
