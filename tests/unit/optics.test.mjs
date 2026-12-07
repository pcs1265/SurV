import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advanceExposureEV,captureExposureEV,clampEV,visualTargetEV,meteredEV,meterDominantLuminance,exposureFromHistogram,width,height,bins,minLogLuminance,maxLogLuminance} from '../../src/exposure-model.ts';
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
test('a narrow, coherent highlight is protected without sacrificing night vision', () => {
  function capture(highlight, surfaceLog = -20) {
    const pixels = new Uint8Array(width * height * 4);
    function encode(log, offset) {
      const code = Math.round(65535 * (log - minLogLuminance) / (maxLogLuminance - minLogLuminance));
      pixels[offset] = code >> 8;
      pixels[offset + 1] = code & 255;
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 4 * (x + y * width);
      const r = Math.hypot(x - 47.5, y - 26.5);
      const surface = r < 19.5 ? surfaceLog : minLogLuminance;
      encode(surface, i);
      encode(highlight(x, y, r) ?? surface, i + 2);
    }
    return pixels;
  }
  const base = meteredEV(capture(() => undefined));
  assert.equal(base, 16);
  assert.equal(meteredEV(capture((x, y) => x === 48 && y === 27 ? 24 : undefined)), base);
  assert.equal(meteredEV(capture((x, y) => Math.hypot(x - 48, y - 27) < 3 ? 24 : undefined)), base);
  assert.equal(meteredEV(capture((x, y) => x % 4 === 0 && y % 4 === 0 ? 24 : undefined)), base);
  const ring = (x, y, r) => Math.abs(r - 20) < .55 ? -5 : undefined;
  const protectedEV = meteredEV(capture(ring));
  assert.ok(base - protectedEV > .2 && base - protectedEV <= .25);
  assert.ok(meteredEV(capture(ring), [.55, .52]) <= base - .2);
  const dimSurface = meteredEV(capture(() => undefined, -9));
  const brightRing = (x, y, r) => Math.abs(r - 20) < .55 ? -1 : undefined;
  const dimWithRing = meteredEV(capture(brightRing, -9));
  assert.ok(dimSurface - dimWithRing > 1 && dimSurface - dimWithRing <= 1.75);
  assert.ok(meteredEV(capture((x, y, r) => Math.abs(r - 20) < .55 ? -17 : undefined)) > base - .01);
  let applied = base;
  for (let i = 0; i < 480; i++) {
    const next = advanceExposureEV(applied, protectedEV, 1 / 60);
    assert.ok(next <= applied && applied - next < .2);
    applied = next;
  }
  assert.equal(applied, protectedEV);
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
test('the HDR shoulder preserves visible gradation across superwhite stops', () => {
  const blue = peak => {
    const rgb = [.12 * peak, .4 * peak, peak];
    linearToDisplay(rgb);
    return rgb;
  };
  const channels = [2, 8, 32, 128, 512, 2048].map(peak => blue(peak)[2]);
  for (let i = 1; i < channels.length; i++) assert.ok(channels[i] - channels[i - 1] > 1 / 255);
  assert.ok(channels.at(-1) - channels[0] > 10 / 255);
  const belowShoulder = [.18, .4, .49];
  const display = [...belowShoulder];
  linearToDisplay(display);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(srgbToLinear(display[i]) - belowShoulder[i]) < 1e-12);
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
