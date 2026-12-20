import { parentPort,workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { installSurfaceWasm,wasmSimdActive } from '../../src/surface-wasm.ts';
import { createAtmosphereColumnData } from '../../src/atmosphere-column.ts';
const bytes=await readFile(new URL('../../src/generated/surface-transport-simd.wasm',import.meta.url));
await installSurfaceWasm(Uint8Array.from(bytes).buffer);
const {key,start,end}=workerData;
const part=createAtmosphereColumnData(key,start,end);
parentPort.postMessage({part,simd:wasmSimdActive()},[part.buffer]);
