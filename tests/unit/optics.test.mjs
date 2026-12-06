import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advanceExposureEV,captureExposureEV,clampEV,visualTargetEV,meteredEV,meterDominantLuminance,exposureFromHistogram,width,height,bins} from '../../src/exposure-model.ts';
import {linearToDisplay,srgbToLinear} from '../../src/hdr-color.ts';
import {atmosphereBoundaries,atmosphereLayerThickness} from '../../src/space-scene.ts';

test('exposure bounds, adaptation and HDR capture rebasing',()=>{
  assert.equal(clampEV(-100),-24);assert.equal(clampEV(100),16);
  assert.equal(visualTargetEV(-100),16);assert.equal(visualTargetEV(100),-24);
  assert.ok(visualTargetEV(-5)>visualTargetEV(0));
  assert.equal(advanceExposureEV(2,2.01,.016),2.01);
  assert.equal(advanceExposureEV(2,5,-1),2);
  for(const [start,end] of [[0,16],[16,-12],[12,11.4],[11,12]]){
    let ev=start,cap;
    for(let i=0;i<1000;i++){
      const next=advanceExposureEV(ev,end,1/60);
      assert.ok(next>=Math.min(ev,end)&&next<=Math.max(ev,end));
      cap=captureExposureEV(next,cap,true);
      assert.ok(Math.abs(next-cap)<=1);
      assert.equal(captureExposureEV(next,cap,false),next);
      assert.ok(Math.abs(2**cap*2**(next-cap)/2**next-1)<1e-12);
      ev=next;
    }
    assert.equal(ev,end);
  }
  assert.equal(captureExposureEV(3,2,true),2);
  assert.equal(captureExposureEV(3.01,2,true),3.01);
});
test('meter responds to extended illumination and resists one isolated bright pixel',()=>{
  const dark=new Uint8Array(width*height*4),bright=new Uint8Array(dark.length);
  for(let i=0;i<bright.length;i+=4){bright[i]=200;bright[i+1]=100;}
  assert.equal(meteredEV(dark),16);
  assert.ok(meteredEV(bright)<0);
  dark[0]=255;dark[1]=255;
  assert.ok(meteredEV(dark)>15);
  for(const moving of [false,true]){
    const reading=meterDominantLuminance(bright,[-1,2],-5,moving);
    assert.ok(Number.isFinite(reading.ev)&&reading.support>0);
  }
  assert.equal(exposureFromHistogram(new Float64Array(bins)).ev,16);
});
test('display curve preserves neutral color and bounds highlights',()=>{
  assert.equal(srgbToLinear(0),0);
  assert.ok(Math.abs(srgbToLinear(1)-1)<1e-12);
  assert.ok(Math.abs(srgbToLinear(.5)-.21404114048223255)<1e-12);
  let previous=0;
  for(let i=0;i<100;i++){
    const value=i===0?0:10**(-5+i*.08),rgb=[value,value,value];
    linearToDisplay(rgb);
    // The shoulder approaches a constant; equivalent multiply/divide
    // operations can round by one ULP at saturation.
    assert.ok(rgb[0]+1e-12>=previous&&rgb[0]<=1);
    assert.deepEqual(rgb,[rgb[0],rgb[0],rgb[0]]);previous=rgb[0];
  }
  const color=[10,0,-1];linearToDisplay(color);assert.ok(color.every(v=>Number.isFinite(v)&&v>=0&&v<=1));
});
test('atmosphere boundaries are descending and include explicit and default shell thickness',()=>{
  assert.deepEqual(atmosphereBoundaries(undefined),[]);
  const cloud={kind:'cloud',altitude:.02,color:[1,1,1],coverage:.5,opacity:.7};
  const aurora={kind:'aurora',altitude:.08,color:[0,1,0],latitude:.7,intensity:1,thickness:.04};
  assert.equal(atmosphereLayerThickness(cloud),.012);
  assert.equal(atmosphereLayerThickness({...aurora,thickness:undefined}),.034);
  assert.equal(atmosphereLayerThickness(aurora),.04);
  const boundaries=atmosphereBoundaries({height:.1,molecules:{scaleHeight:.005},aerosols:{scaleHeight:.01},airglow:{altitude:.06,width:.005},layers:[cloud,aurora]});
  assert.ok(boundaries.every((v,i)=>i===0||v<=boundaries[i-1]));
  for(const v of [1.02,1.032,1.08,1.12,1.005,1.05,1.07])assert.ok(boundaries.some(b=>Math.abs(v-b)<1e-12));
});
