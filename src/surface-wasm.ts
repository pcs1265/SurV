import type { Surface } from './surface-transport';
import type { CloudSphere, SphereFlux } from './cloud-sphere';

interface SurfaceExports {
  memory: WebAssembly.Memory;
  workspace(n: number, m: number): number;
  erupt(n: number, m: number, vent: number, volume: number, kelvin: number,
    silica: number, density: number, gravity: number): number;
  cloud_workspace(n: number, m: number): number;
  cloud_step(n: number, m: number, fields: number): void;
  optical_column(radius: number, hx: number, hy: number, hz: number, glow: number, hw: number, giant: number, start:number, end:number): number;
  simd_enabled(): number;
}
let engine: SurfaceExports | undefined;
let loading: Promise<void> | undefined;
let surfaceGeometry: { area: Float64Array; distance: Float64Array; grid: Surface['grid']; ptr: number } | undefined;
let cloudGeometry: { mesh: CloudSphere; weights: Float64Array; ptr: number } | undefined;
let cloudFlux: { transport: SphereFlux; revision: number } | undefined;

// Explicit byte initialization also permits deterministic Node parity tests.
export async function installSurfaceWasm(bytes: ArrayBuffer) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const e = instance.exports as unknown as SurfaceExports;
  if (!(e.memory instanceof WebAssembly.Memory) || typeof e.workspace !== 'function' || typeof e.erupt !== 'function' || typeof e.cloud_workspace !== 'function' || typeof e.cloud_step !== 'function' || typeof e.optical_column !== 'function' || typeof e.simd_enabled !== 'function')
    throw new Error('Invalid surface transport WASM exports');
  engine = e;
  surfaceGeometry = undefined;
  cloudGeometry = undefined;
  cloudFlux = undefined;
}

export function wasmSimdActive(){return engine?.simd_enabled()===1;}

// Minimal module containing v128.const; validates support without network.
export function supportsWasmSimd(){
  return typeof WebAssembly!=='undefined' && WebAssembly.validate(new Uint8Array([
    0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,23,1,21,0,
    253,12,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,26,11
  ]));
}

export function prepareSurfaceWasm() {
  return loading ??= (async () => {
    // Vite fingerprints this asset and includes it in the offline build.
    const load=async(url:URL)=>{
      const response=await fetch(url,{signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new Error('Surface WASM load failed: '+response.status);
      await installSurfaceWasm(await response.arrayBuffer());
    };
    if(supportsWasmSimd()){
      try{await load(new URL('./generated/surface-transport-simd.wasm', import.meta.url));return;}
      catch(error){console.warn('SIMD WASM unavailable; using scalar WASM',error);}
    }
    await load(new URL('./generated/surface-transport.wasm', import.meta.url));
  })();
}

export function eruptWasm(s: Surface, vent: number, volume: number, kelvin: number, silica: number) {
  const e = engine;
  if (!e) return false;
  const { grid, area, distance, rock, soil, basalt } = s;
  const n = grid.n, m = grid.from.length;
  const ptr = e.workspace(n, m);
  const size = 11 * n + 3 * m;
  const input = new Float64Array(e.memory.buffer, ptr, size);
  if (surfaceGeometry?.area !== area || surfaceGeometry.distance !== distance ||
      surfaceGeometry.grid !== grid || surfaceGeometry.ptr !== ptr) {
    input.set(area, 0);
    input.set(distance, 4*n); input.set(grid.from, 4*n+m); input.set(grid.to, 4*n+2*m);
    input.set(grid.edges, 4*n+3*m);
    surfaceGeometry = {area, distance, grid, ptr};
  }
  input.set(rock, n); input.set(soil, 2*n); input.set(basalt, 3*n);
  const count = e.erupt(n, m, vent, volume, kelvin, silica, s.density, s.gravity);
  // Rust scratch allocations can grow memory and invalidate the input view.
  const output = new Float64Array(e.memory.buffer, ptr, size);
  // Only the wet vertices can have changed. Keep the full-copy path for
  // dense pulses, when sequential typed-array copies are cheaper.
  if (count > n/8) {
    rock.set(output.subarray(n, 2*n)); soil.set(output.subarray(2*n, 3*n));
    basalt.set(output.subarray(3*n, 4*n));
  } else for (let k=0;k<count;k++) {
    const i=output[10*n+3*m+k];
    rock[i]=output[n+i]; soil[i]=output[2*n+i]; basalt[i]=output[3*n+i];
  }
  return true;
}


// The sphere geometry and wind flux are shared by the carrier and every
// species. Upload them only on changes, rather than once per tracer/step.
export function advectMixWasm(mesh: CloudSphere, weights: Float64Array, transport: SphereFlux,
  fields: readonly Float64Array[], outputs: readonly Float64Array[]) {
  const e = engine;
  if (!e) return false;
  const n=mesh.count, m=mesh.edges.length, ptr=e.cloud_workspace(n,m);
  const buffer=new Float64Array(e.memory.buffer,ptr,7*n+7*m);
  if (cloudGeometry?.mesh !== mesh || cloudGeometry.weights !== weights || cloudGeometry.ptr !== ptr) {
    buffer.set(mesh.area,0);
    for(let k=0;k<m;k++){
      const {i,j}=mesh.edges[k];
      buffer[n+k]=i; buffer[n+m+k]=j;
      buffer[n+2*m+k]=weights[k]/mesh.area[i];
      buffer[n+3*m+k]=weights[k]/mesh.area[j];
    }
    cloudGeometry={mesh,weights,ptr};
    cloudFlux=undefined;
  }
  if(cloudFlux?.transport!==transport || cloudFlux.revision!==transport.revision){
    buffer.set(transport.donor,n+4*m); buffer.set(transport.receiver,n+5*m);
    buffer.set(transport.fraction,n+6*m);
    cloudFlux={transport,revision:transport.revision};
  }
  const offset=n+7*m;
  fields.forEach((field,k)=>buffer.set(field,offset+k*n));
  e.cloud_step(n,m,fields.length);
  outputs.forEach((field,k)=>field.set(buffer.subarray(offset+k*n,offset+(k+1)*n)));
  return true;
}


// Keep transport functional when a stale offline cache or a device policy
// prevents WASM initialization. Do not hide failures inside a running kernel.
export function prepareOptionalWasm() {
  return prepareSurfaceWasm().catch(error => { console.warn('SurV WASM initialization failed; using reference CPU kernels', error); });
}

export function opticalColumnWasm(radius:number, heights:number[], glow:number[], giant:boolean, start=0,end=576) {
  const e=engine;
  if(!e || ![radius,...heights,...glow].every(Number.isFinite) || heights.length!==3 || glow.length!==2 || radius<1)
    return undefined;
  const ptr=e.optical_column(radius,heights[0],heights[1],heights[2],glow[0],glow[1],Number(giant),start,end);
  // The atlas is sent through a transferable message. Never detach WASM
  // memory; copy exactly once into its own buffer.
  return new Uint16Array(e.memory.buffer,ptr,(end-start)*768*4).slice();
}
