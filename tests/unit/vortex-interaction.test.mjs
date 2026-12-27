import test from 'node:test';
import assert from 'node:assert/strict';
import { DataUtils } from 'three';
import { interactVortices } from '../../src/vortex-interaction.ts';
import { createVortexField,parcelOrigin,parcelRotation } from '../../src/atmospheric-vortices.ts';
import { createCloudMotion } from '../../src/engine/atmosphere/cloud-motion.ts';
import { layerDrift } from '../../src/engine/atmosphere/cloud-strata.ts';
import { retainedPigment } from '../../src/engine/atmosphere/trace-absorber.ts';
import { planetAppearance,planets } from '../../src/planets.ts';

const giant=planetAppearance(planets.find(p=>p.id==='nereid'));
const at=createVortexField(giant.physical,giant.seed,24);
const center=v=>[v.x,v.y,v.z];
const core=(lon,rate)=>({x:Math.cos(lon),y:0,z:Math.sin(lon),extent:.04,aspect:1,rate});
const impulse=pair=>[0,1,2].map(k=>pair.reduce((sum,v)=>sum+center(v)[k]*v.rate*v.extent/v.aspect,0));
const distance=(p,q)=>Math.hypot(...p.map((x,i)=>x-q[i]));
const dot=(p,q)=>p.reduce((s,x,i)=>s+x*q[i],0);

test('finite cores deflect each other while preserving separation, impulse and tangent frames',()=>{
  for(const sign of [1,-1]){
    const pair=[core(0,1),core(.15,sign)],initial=pair.map(center),moment=impulse(pair);
    interactVortices(pair,1);
    assert.ok(pair[0].y*pair[1].y*sign<0);
    assert.ok(distance(moment,impulse(pair))<1e-12);
    assert.ok(Math.abs(distance(...pair.map(center))-distance(...initial))<1e-12);
    for(const v of pair){
      assert.ok(Math.abs(Math.hypot(...center(v))-1)<1e-12);
      for(const axis of [v.east,v.south])assert.ok(Math.abs(dot(center(v),axis))<1e-12);
    }
    interactVortices(pair,-1);
    pair.forEach((v,i)=>assert.ok(distance(center(v),initial[i])<1e-12));
  }
  const isolated=[core(0,1),core(2,-1)],copy=structuredClone(isolated);
  interactVortices(isolated,100);
  assert.deepEqual(isolated,copy);
  assert.throws(()=>interactVortices([],Infinity),RangeError);
});

test('the full volume uses the same rotation across grid splits and dilution stays bounded',()=>{
  const field=at(0),fine=createVortexField(giant.physical,giant.seed,48)(0);
  const core=field.reduce((a,b)=>Math.abs(a.rotation)>Math.abs(b.rotation)?a:b);
  const p=center(core);
  assert.ok(Math.abs(parcelRotation(...p,[core])-core.rotation)<1e-10);
  assert.equal(parcelRotation(...p,[core,{...core,rotation:-core.rotation}]),0);
  assert.equal(retainedPigment(10,0),1);
  assert.equal(retainedPigment(0,20),1);
  assert.ok(retainedPigment(10,2)>1&&retainedPigment(10,2)<11);
  assert.equal(retainedPigment(10,-2),retainedPigment(10,2));
  for(const storm of field){
    const point=center(storm).map((v,i)=>v*Math.cos(.025)+storm.east[i]*Math.sin(.025));
    assert.deepEqual(parcelOrigin(...point,field,true),parcelOrigin(...point,fine,true));
  }
});

test('the deep layer follows the same sphere at zero height and replays after seeking',()=>{
  const width=128,height=65;
  const source={base:{width,height,data:new Float32Array(width*height).fill(1)},
    width,height,columns:new Float64Array(width*height).fill(1),resolution:24,movingBoundary:true};
  const frame=createCloudMotion(source,giant.physical,giant.seed);
  const time=86400,storms=at(time),drift=layerDrift(giant.physical,time);
  const map=frame(time).boundary;
  assert.notDeepEqual(map.data,frame(0).boundary.data);
  assert.deepEqual(map.data,frame(time).boundary.data);
  for(let j=0;j<map.height;j++)for(let i=0;i<map.width;i++){
    const lat=(j/(map.height-1)-.5)*Math.PI,lon=i/map.width*2*Math.PI;
    const [x,y,z]=parcelOrigin(Math.cos(lat)*Math.cos(lon),Math.sin(lat),Math.cos(lat)*Math.sin(lon),storms,true);
    const angle=2*Math.PI*drift(y,0),c=Math.cos(angle),s=Math.sin(angle);
    const index=4*(j*map.width+i);
    const value=Array.from(map.data.slice(index,index+3),DataUtils.fromHalfFloat);
    assert.ok(distance(value,[x*c+z*s,y,z*c-x*s])<.0006);
  }
  assert.equal(createCloudMotion({...source,movingBoundary:false},giant.physical,giant.seed)(0).boundary,undefined);
});
