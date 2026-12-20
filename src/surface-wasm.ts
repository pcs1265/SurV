import type { Surface } from './surface-transport';

interface SurfaceExports {
  memory: WebAssembly.Memory;
  workspace(n: number, m: number): number;
  erupt(n: number, m: number, vent: number, volume: number, kelvin: number,
    silica: number, density: number, gravity: number): void;
}
let engine: SurfaceExports | undefined;
let loading: Promise<void> | undefined;

// Explicit byte initialization also permits deterministic Node parity tests.
export async function installSurfaceWasm(bytes: ArrayBuffer) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const e = instance.exports as unknown as SurfaceExports;
  if (!(e.memory instanceof WebAssembly.Memory) || typeof e.workspace !== 'function' || typeof e.erupt !== 'function')
    throw new Error('Invalid surface transport WASM exports');
  engine = e;
}

export function prepareSurfaceWasm() {
  return loading ??= (async () => {
    // Vite fingerprints this asset and includes it in the offline build.
    const response = await fetch(new URL('./generated/surface-transport.wasm', import.meta.url));
    if (!response.ok) throw new Error('Surface WASM load failed: ' + response.status);
    await installSurfaceWasm(await response.arrayBuffer());
  })();
}

export function eruptWasm(s: Surface, vent: number, volume: number, kelvin: number, silica: number) {
  const e = engine;
  if (!e) return false;
  const { grid, area, distance, rock, soil, basalt } = s;
  const n = grid.n, m = grid.from.length;
  const ptr = e.workspace(n, m);
  const size = 10 * n + 3 * m;
  const input = new Float64Array(e.memory.buffer, ptr, size);
  input.set(area, 0); input.set(rock, n); input.set(soil, 2*n); input.set(basalt, 3*n);
  input.set(distance, 4*n); input.set(grid.from, 4*n+m); input.set(grid.to, 4*n+2*m);
  input.set(grid.edges, 4*n+3*m);
  e.erupt(n, m, vent, volume, kelvin, silica, s.density, s.gravity);
  // Rust scratch allocations can grow memory and invalidate the input view.
  const output = new Float64Array(e.memory.buffer, ptr, size);
  rock.set(output.subarray(n, 2*n));
  soil.set(output.subarray(2*n, 3*n));
  basalt.set(output.subarray(3*n, 4*n));
  return true;
}
