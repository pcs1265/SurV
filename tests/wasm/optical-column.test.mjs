import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DataUtils } from 'three';
import { createAtmosphereColumnData, appearanceColumnKey } from '../../src/atmosphere-column.ts';
import { planets, planetAppearance } from '../../src/planets.ts';
import { installSurfaceWasm } from '../../src/surface-wasm.ts';

test('WASM optical columns preserve physical atlas layout and split precision',async()=>{
  const profiles=[...new Set([
    ...planets.map(p=>appearanceColumnKey(planetAppearance(p))),
    JSON.stringify([1.03,[.008,.004,.012],[.02,.001],false]),
    JSON.stringify([1.04,[.008,.008,.008],[.03,.002],true]),
    JSON.stringify([1.01,[1,1,1],[0,1],false]),
  ])];
  const references=profiles.map(key=>createAtmosphereColumnData(key));
  const bytes=await readFile(new URL('../../src/generated/surface-transport.wasm',import.meta.url));
  await installSurfaceWasm(Uint8Array.from(bytes).buffer);
  const plane=576*384*4;
  for(let p=0;p<profiles.length;p++){
    const a=references[p],b=createAtmosphereColumnData(profiles[p]);
    assert.equal(a.length,2*plane);assert.equal(b.length,a.length);
    for(let i=0;i<plane;i+=4){
      const decode=(v,j)=>DataUtils.fromHalfFloat(v[j]);
      const channels=v=>[decode(v,i)+decode(v,plane+i),decode(v,i+1),decode(v,i+2),
        decode(v,i+3)+decode(v,plane+i+1),decode(v,plane+i+2)+decode(v,plane+i+3)];
      const expected=channels(a),actual=channels(b);
      for(let k=0;k<5;k++){
        const tolerance=(k===1||k===2 ? .001 : .000003)*Math.abs(expected[k])+1.2e-7;
        assert.ok(Number.isFinite(actual[k]) && Math.abs(actual[k]-expected[k])<=tolerance,
          'profile '+p+' texel '+i+' channel '+k+': '+actual[k]+' != '+expected[k]);
      }
    }
  }
});
