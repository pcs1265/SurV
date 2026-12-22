import test from 'node:test';
import assert from 'node:assert/strict';
import {ResidencySpatialIndex} from '../../src/engine/streaming/spatial-index.ts';
import {residencyDistance,planLocalResidency,planLocalPrefetch} from '../../src/engine/streaming/local-residency.ts';
import {metersPerSystemUnit as unit} from '../../src/engine/coordinates/space-reference.ts';
const origin=[1e6,-2e6,3e6],range={enterMeters:25,prefetchMeters:50,exitMeters:75};
const at=(id,x,y=0,z=0,offsetMeters=[0,0,0])=>({id,position:[origin[0]+x/unit,origin[1]+y/unit,origin[2]+z/unit],offsetMeters,radiusMeters:2,range,resident:false});
test('BVH prunes remote descriptors without dropping precise residency or prefetch candidates',()=>{
 const entries=Array.from({length:1000},(_,i)=>at(String(i),(i-500)*100,(i%7)*5,0,[i%3*.01,0,0]));
 entries.push(at('offset',10000,0,0,[-10000,0,0]));
 const index=new ResidencySpatialIndex();index.reset(entries);
 const byId=new Map(entries.map(e=>[e.id,e]));
 for(const observer of [origin,at('q',3000).position,at('q',-2300,10).position]){
   const selected=[...index.query(observer)].map(id=>byId.get(id));
   assert.ok(selected.length<20);
   for(const e of entries)if(residencyDistance(e,observer)<=range.prefetchMeters)assert.ok(selected.includes(e),e.id);
   assert.deepEqual(planLocalResidency(selected,observer),planLocalResidency(entries,observer));
   assert.deepEqual(planLocalPrefetch(selected,observer,new Set()),planLocalPrefetch(entries,observer,new Set()));
 }
});
test('moving entries replace old bounds, including after overlay rebuild',()=>{
 const index=new ResidencySpatialIndex(),entries=Array.from({length:160},(_,i)=>at(String(i),10000+i*100));
 index.reset(entries);
 index.update(at('0',0));assert.deepEqual([...index.query(origin)],['0']);
 index.update(at('0',5000));assert.deepEqual([...index.query(origin)],[]);
 for(let i=0;i<50;i++)index.update(at(String(i),0));
 assert.equal(new Set(index.query(origin)).size,50);
 index.reset([]);assert.deepEqual([...index.query(origin)],[]);
});
