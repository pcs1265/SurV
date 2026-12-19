import assert from 'node:assert/strict';
import test from 'node:test';
import { addVortexWind, createVortexField, parcelOrigin, writeParcelMap, displacementScale } from '../../src/atmospheric-vortices.ts';
import { cloudSphere } from '../../src/cloud-sphere.ts';
import { circulationResolution } from '../../src/air-column.ts';
import { weatherWidth, createAtmosphereSimulation } from '../../src/atmosphere-simulation.ts';
import { planetAppearance, planets } from '../../src/planets.ts';

const giant = planetAppearance(planets.find(p=>p.id==='nereid'));
const field = () => createVortexField(giant.physical,giant.seed,48);
const norm = p => Math.hypot(...p);
const distance = (a,b) => norm(a.map((v,k)=>v-b[k]));

test('storms advect independently of replay history, survive window changes and decay', () => {
  const at=field(), first=at(0), next=at(72000);
  assert.ok(first.length>0 && next.length>0);
  assert.ok(first.some(v=>next.some(w=>v.slot===w.slot && v.generation===w.generation && v.y===w.y && v.x!==w.x)));
  const later=at(3600*24*365);
  assert.ok(first.every(v=>!later.some(w=>v.slot===w.slot && v.generation===w.generation)));
  const storm=first[0];
  const strength = fraction => Math.abs(at(storm.birth+fraction*storm.lifetime)
    .find(w=>w.slot===storm.slot && w.generation===storm.generation).spin);
  assert.ok(strength(.01)<strength(.4)*.01);
  assert.ok(strength(.99)<strength(.4)*.01);
  for (const t of [-1e8,0,72000,1e8,0]) assert.deepEqual(at(t),field()(t));
  assert.throws(()=>at(Infinity),RangeError);
  assert.throws(()=>createVortexField(giant.physical,7,0),RangeError);
  const still = {...giant.physical,body:{...giant.physical.body,transmission:1}};
  const weak = createVortexField(still,giant.seed,48)(0);
  assert.ok(Math.max(...weak.map(v=>Math.abs(v.twist))) < Math.max(...first.map(v=>Math.abs(v.twist))));
});

test('spherical parcel backtrace preserves area, is reversible and matches the wind derivative', () => {
  const storms=field()(0);
  const inverse=storms.map(v=>({...v,twist:-v.twist})).reverse();
  const mesh=cloudSphere(20),east=new Float64Array(mesh.count),south=east.slice();
  const dt=.1, radius=giant.physical.radiusKm*1000;
  addVortexWind(mesh,storms,radius,east,south);
  const short=storms.map(v=>({...v,twist:v.spin*dt}));
  let moving=0;
  for (let i=0;i<mesh.count;i++) {
    const p=mesh.points[i],q=parcelOrigin(...p,storms);
    assert.ok(Math.abs(norm(q)-1)<1e-12);
    assert.ok(distance(p,parcelOrigin(...q,inverse))<1e-10);
    const previous=parcelOrigin(...p,short);
    const expected=p.map((_,k)=>east[i]*mesh.east[i][k]+south[i]*mesh.south[i][k]);
    assert.ok(distance(expected,p.map((v,k)=>(v-previous[k])*radius/dt))<.01);
    if (norm(expected)<1) continue;
    moving++;
    const derivative=axis=>{
      const sample=d=>{
        const a=p.map((v,k)=>v+d*axis[k]);
        return parcelOrigin(...a.map(x=>x/norm(a)),storms);
      };
      const h=1e-7,lo=sample(-h);
      return sample(h).map((x,k)=>(x-lo[k])/(2*h));
    };
    const [x,y,z]=derivative(mesh.east[i]),[a,b,c]=derivative(mesh.south[i]);
    assert.ok(Math.abs(Math.hypot(y*c-z*b,z*a-x*c,x*b-y*a)-1)<1e-4);
  }
  assert.ok(moving>10);
});

test('parcel atlas uses signed displacements with a single value at each pole',()=>{
  const width=128,height=65,offset=24,data=new Uint8Array(offset+width*height*4);
  const storms=field()(0);
  writeParcelMap(data,offset,width,height,storms);
  assert.ok(data.subarray(0,offset).every(v=>!v));
  for(let row=0;row<height;row++)for(let col=0;col<width;col++){
    const lat=Math.PI*(row/(height-1)-.5),lon=2*Math.PI*col/width;
    const p=[Math.cos(lat)*Math.cos(lon),Math.sin(lat),Math.cos(lat)*Math.sin(lon)];
    const q=parcelOrigin(...p,storms),i=offset+4*(row*width+col);
    for(let k=0;k<3;k++){
      const delta=(data[i+k]-128)*displacementScale/127;
      assert.ok(Math.abs(delta-(q[k]-p[k]))<=.501*displacementScale/127);
      if(!row||row===height-1)assert.equal(data[i+k],data[i+k-4*col]);
    }
  }
});

test('close-up resolution adds samples without changing the physical clock or mesh',()=>{
  assert.equal(weatherWidth(127),512);
  assert.equal(weatherWidth(128),1024);
  assert.equal(weatherWidth(110,1024),1024);
  assert.equal(weatherWidth(95,1024),512);
  assert.equal(circulationResolution(512),circulationResolution(1024));
  const layers=giant.atmosphere.layers;
  const a=createAtmosphereSimulation(layers,giant,512),b=createAtmosphereSimulation(layers,giant,1024);
  a.advance(4);b.advance(4);
  assert.deepEqual(a.storms(),b.storms());
  const atlas=b.snapshot();
  assert.equal(atlas.cloudRows,512);
  assert.equal(atlas.flowRow,b.height);
  assert.equal(atlas.data.length,4*1024*(b.height+512));
  assert.deepEqual(atlas.data.subarray(0,b.data.length),b.data);
});
