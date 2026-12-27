import test from 'node:test';
import assert from 'node:assert/strict';
import { overturn } from '../../src/engine/atmosphere/overturning.ts';

const air={radiusM:1e6,gravity:10,omega:1e-4,cv:700,gasConstants:[287]};
const w=8,h=5,n=w*h,r=new Float32Array([0,.001,.0025]),base=2*w;
function column(lapse=0){
  const gas=Float32Array.from({length:n*r.length},(_,i)=>Math.exp(-120*r[Math.floor(i/n)]));
  const capacity=gas.map(x=>x*air.cv);
  const energy=capacity.map((x,i)=>x*(300-lapse*r[Math.floor(i/n)]*1000));
  return [gas,energy,capacity,new Float32Array(gas.length)];
}
function integral(field){
  return field.reduce((sum,x,i)=>{
    const k=Math.floor(i/n),j=Math.floor(i%n/w);
    const dz=.5*(r[Math.min(k+1,r.length-1)]-r[Math.max(0,k-1)]);
    return sum+x*dz*(1+r[k])**2*Math.sin(j*Math.PI/(h-1));
  },0);
}

test('stable air rests while a superadiabatic column mixes vertically',()=>{
  for(const lapse of [5,15]){
    const fields=column(lapse);
    fields[3][base]=1;
    overturn(air,fields,w,h,r,3600);
    assert.equal(fields[3][base+n]>0,lapse===15);
    assert.equal(fields[3][base+1],0);
  }
});

test('warm updraft and return flow cross the seam and conserve every inventory',()=>{
  const fields=column();
  for(let i=base;i<fields[0].length;i+=n)fields[1][i]*=1.05;
  fields[3][base]=1;
  const descending=new Float32Array(n*r.length);
  descending[base+n+w-1]=1;
  fields.push(descending);
  const original=fields.map(f=>f.slice());
  overturn(air,fields,w,h,r,0);
  assert.deepEqual(fields,original);
  overturn(air,fields,w,h,r,1e12);
  assert.ok(fields[3][base+n]>0);
  assert.ok(descending[base+w-1]>0);
  assert.equal(fields[3][base+n+w-1],fields[3][base+n+1]);
  assert.ok(fields[3][base+n+1]>0);
  for(const [q,f] of fields.entries()){
    assert.ok(f.every(x=>Number.isFinite(x)&&x>=0));
    assert.ok(Math.abs(integral(f)/integral(original[q])-1)<1e-7);
    assert.deepEqual(f.slice(0,w),original[q].slice(0,w));
  }
});

test('a lower pressure excess drives circulation at constant temperature',()=>{
  const fields=column();
  for(const f of fields)f[base]*=1.02;
  fields[3][base]=1;
  overturn(air,fields,w,h,r,120);
  assert.ok(fields[3][base+n]>0);
});

test('invalid time, field sizes and collapsed layers are rejected',()=>{
  for(const t of [-1,Infinity,NaN])assert.throws(()=>overturn(air,column(),w,h,r,t),RangeError);
  assert.throws(()=>overturn(air,column().slice(0,2),w,h,r,1),RangeError);
  assert.throws(()=>overturn(air,column(),w,h,new Float32Array(3),1),RangeError);
});
