import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudSphere,sphereGradient,sphereSample,sphereAtlasMap,makeSphereFlux,updateSphereFlux} from '../../src/cloud-sphere.ts';
import {transportCloudFields} from '../../src/cloud-transport.ts';
import {planets,planetAppearance} from '../../src/planets.ts';
import {createCloudField} from '../../src/cloud-field.ts';
import {initialCloudState} from '../../src/atmosphere-simulation.ts';

test('closed cubed sphere has bounded cell areas and no polar singularity',()=>{
  for(const n of [4,12,24]){
    const m=cloudSphere(n);assert.equal(m.count,6*n*n);assert.equal(m.edges.length,2*m.count);
    assert.ok(Math.abs(m.area.reduce((a,b)=>a+b,0)-4*Math.PI)<1e-10);
    assert.ok(Math.max(...m.area)/Math.min(...m.area)<5.3);
    assert.ok(m.points.every(p=>Math.abs(Math.hypot(...p)-1)<1e-12));
  }
});
test('cube-sphere gradient follows a smooth spherical field across face edges',()=>{
  const m=cloudSphere(24),field=m.points.map(p=>p[1]);let error=0;
  for(let i=0;i<m.count;i++){const [x,y]=sphereGradient(m,field,i);error+=Math.abs(x-m.east[i][1])+Math.abs(y-m.south[i][1]);}
  assert.ok(error/m.count<.015);
});
test('tracer flux is conservative through all cube seams',()=>{
  const m=cloudSphere(12),t=makeSphereFlux(m),n=m.count;
  const e=Float64Array.from({length:n},(_,i)=>Math.sin(i)*300),s=Float64Array.from({length:n},(_,i)=>Math.cos(i*.3)*180);
  updateSphereFlux(m,t,e,s,6e6,1125);
  const a=[0,1,2].map(k=>Float64Array.from({length:n},(_,i)=>.1+Math.sin(i+k)**2)),b=a.map(()=>new Float64Array(n));
  transportCloudFields(t,...a,...b);
  const mass=f=>f.reduce((sum,v,i)=>sum+v*m.area[i],0);
  for(let k=0;k<3;k++){assert.ok(b[k].every(v=>v>=-1e-12));assert.ok(Math.abs(mass(a[k])-mass(b[k]))<1e-10);}
});
test('atlas reconstructs a single pole value and a continuous cube seam',()=>{
  const m=cloudSphere(24),atlas=sphereAtlasMap(m,96,49),field=m.points.map(p=>p[1]+.4*p[0]);
  const value=(p)=>{const a=sphereSample(m,p);return a.indices.reduce((s,i,k)=>s+field[i]*a.weights[k],0);};
  assert.ok(Math.abs(value([1,.3,1-1e-6])-value([1-1e-6,.3,1]))<.025);
  for(const row of [0,48])for(let c=1;c<96;c++)for(let k=0;k<4;k++){
    assert.equal(atlas.indices[4*(row*96+c)+k],atlas.indices[4*row*96+k]);
    assert.equal(atlas.weights[4*(row*96+c)+k],atlas.weights[4*row*96+k]);
  }
});
test('Selene has both transparent and condensed regions, with identical polar samples',()=>{
  const p=planets[0],appearance=planetAppearance(p),layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  assert.ok(layer);
  const {data,width,height}=initialCloudState(layer,appearance.seed+31337,appearance);
  let clear=0,cloudy=0,total=0;
  for(let y=0;y<height;y++){const area=Math.cos((y/(height-1)-.5)*Math.PI);for(let x=0;x<width;x++){
    const d=data[4*(y*width+x)]/255*layer.opacity;total+=area;if(d<.12)clear+=area;if(d>.22)cloudy+=area;
  }}
  const meanOpacity=(min,max)=>{
    let area=0,sum=0;
    for(let row=0;row<height;row++){
      const latitude=Math.abs(row/(height-1)-.5)*180;
      if(latitude<min||latitude>max)continue;
      const weight=Math.cos(latitude*Math.PI/180);
      for(let col=0;col<width;col++){
        area+=weight;
        sum+=weight*data[4*(row*width+col)]/255*layer.opacity;
      }
    }
    return sum/area;
  };
  const tropical=meanOpacity(0,7),subtropical=meanOpacity(17,26),temperate=meanOpacity(38,55);
  console.log('SELENE_LATITUDE', {tropical,subtropical,temperate});
  assert.ok(tropical>subtropical && temperate>subtropical);
  // Detect solid hemisphere-sized decks even when the total coverage is
  // reasonable. A heuristic visual regression for this specific reference
  // world, not a universal law or a cap applied to simulated clouds.
  const occupied=new Uint8Array(width*height),seen=new Uint8Array(occupied.length);
  for(let i=0;i<occupied.length;i++)occupied[i]=data[4*i]/255*layer.opacity>.35?1:0;
  let largest=0,systems=0;
  for(let i=0;i<occupied.length;i++){
    if(!occupied[i]||seen[i])continue;
    const queue=[i];seen[i]=1;let area=0;
    for(let head=0;head<queue.length;head++){
      const j=queue[head],row=Math.floor(j/width),col=j%width;
      area+=Math.cos((row/(height-1)-.5)*Math.PI);
      const neighbors=[row*width+(col+width-1)%width,row*width+(col+1)%width];
      if(row>0)neighbors.push(j-width);if(row+1<height)neighbors.push(j+width);
      for(const k of neighbors)if(occupied[k]&&!seen[k]){seen[k]=1;queue.push(k);}
    }
    largest=Math.max(largest,area/total);if(area/total>.003)systems++;
  }
  console.log('SELENE_WEATHER '+JSON.stringify({clear:clear/total,cloudy:cloudy/total,largest,systems}));
  assert.ok(largest<.30,'a single opaque cloud deck must not occupy nearly a hemisphere');
  assert.ok(systems>=2,'distinct synoptic cloud systems should be visible on Selene');
  assert.ok(clear/total>.25,'surface must be visible through substantial clear areas');
  assert.ok(cloudy/total>.015,'clouds must not be removed merely to reveal the surface');
  for(const row of [0,height-1])for(let x=1;x<width;x++)assert.equal(data[4*(row*width+x)],data[4*row*width]);
});


test('symmetric spherical mixing preserves mass and removes grid-scale oscillations',async()=>{
  const {sphereMixing,mixSphereColumns}=await import('../../src/cloud-sphere.ts');
  const m=cloudSphere(12),w=sphereMixing(m,.20),n=m.count;
  const a=Float64Array.from({length:n},(_,i)=>i%2),b=new Float64Array(n).fill(2);
  const mass=x=>x.reduce((s,v,i)=>s+v*m.area[i],0);
  const before=mass(a),variance=x=>x.reduce((s,v,i)=>s+(v-.5)**2*m.area[i],0);
  const v=variance(a);
  for(let i=0;i<8;i++)mixSphereColumns(m,w,[a,b],[new Float64Array(n),new Float64Array(n)]);
  assert.ok(Math.abs(mass(a)-before)<1e-10);
  assert.ok(a.every(x=>x>=0&&x<=1));assert.ok(b.every(x=>x===2));
  assert.ok(variance(a)<v*.5);
});

test('shear and unresolved turbulence conserve area-weighted condensate across replay',()=>{
  const appearance=planetAppearance(planets[0]);
  const layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  const field=createCloudField(layer,57,appearance,128,64);
  const data=new Uint8Array(128*64*4);
  for(let tick=0;tick<=90;tick++){
    field.step(tick);
    if(tick%15)continue;
    const {before,after}=field.write(data,0,.7);
    assert.ok(before>0);
    assert.ok(Math.abs(before-after)<before*1e-10);
  }
});
