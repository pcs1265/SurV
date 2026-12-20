import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { surfaceGrid } from '../../src/surface-grid.ts';
import { surfaceState, erupt, volume } from '../../src/surface-transport.ts';
import { installSurfaceWasm } from '../../src/surface-wasm.ts';

const near = (a,b) => assert.ok(Math.abs(a-b) <= 1e-10*Math.max(1,Math.abs(a),Math.abs(b)), a+' != '+b);
test('sparse WASM matches reference fields and conserves mass', async () => {
  const cases = [];
  for (const level of [0,3,5,6]) {
    const grid = surfaceGrid(level);
    for (const [radius, gravity, ice, kelvin, silica, depth] of [
      [1000,2,0,1550,0,100], [8e5,.8,.2,1450,.7,1000],
      [1000,2,.1,1100,.5,10], [1000,2,0,1500,.3,0]]) {
      const make = () => {
        const s = surfaceState(grid,radius,gravity,ice);
        for(let i=0;i<grid.n;i++){
          s.rock[i]=100*Math.sin(i*2.1); s.soil[i]=3+Math.cos(i); s.basalt[i]=.2;
        }
        return s;
      };
      const reference = make(), candidate = make();
      const vent = grid.n-1, initial = volume(reference);
      const pulses=[vent,Math.floor(grid.n/2),0].map(i=>[i,depth*reference.area[i]]);
      for(const [i,v] of pulses)erupt(reference,i,v,kelvin,silica);
      cases.push({reference,candidate,pulses,kelvin,silica,initial});
    }
  }
  const bytes = await readFile(new URL('../../src/generated/surface-transport.wasm',import.meta.url));
  await installSurfaceWasm(Uint8Array.from(bytes).buffer);
  for (const {reference,candidate,pulses,kelvin,silica,initial} of cases) {
    for(const [i,v] of pulses)erupt(candidate,i,v,kelvin,silica);
    near(volume(candidate),initial+pulses.reduce((sum,p)=>sum+p[1],0));
    for(const field of ['rock','soil','basalt']) for(let i=0;i<candidate.grid.n;i++)
      near(candidate[field][i],reference[field][i]);
  }
});
