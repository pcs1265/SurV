import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudTimeline} from '../../src/cloud-timeline.ts';
import {createCloudColumn} from '../../src/cloud-field.ts';
import {circulationResolution} from '../../src/air-column.ts';
import {planets,planetAppearance} from '../../src/planets.ts';

test('production weather output tiers use an identical physical carrier',()=>{
 assert.equal(circulationResolution(512),circulationResolution(1024));
});
test('changing reconstruction size preserves tracer mass and exact output at the same time',()=>{
 const appearance=planetAppearance(planets[0]),layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
 const model=createCloudColumn([layer],42,appearance,24,12);
 for(let tick=-24;tick<=0;tick++)model.step(tick);
 const before=model.budgets();
 const low=new Uint8Array(24*12*4),high=new Uint8Array(26*13*4),again=new Uint8Array(low.length);
 model.write(low,0,.5);model.write(high,0,.5,26,13);model.write(again,0,.5,24,12);
 assert.deepEqual(model.budgets(),before);
 assert.deepEqual(again,low);
});
test('reconstruction resize across overlapping replay windows agrees with direct output',()=>{
 const appearance=planetAppearance(planets[0]),layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
 const live=createCloudTimeline(layer,42,appearance,24,12),direct=createCloudTimeline(layer,42,appearance,26,13);
 const low=new Uint8Array(24*12*4),high=new Uint8Array(26*13*4),expected=new Uint8Array(high.length);
 live.write(low,0,59.25);
 live.write(high,0,59.25,26,13);direct.write(expected,0,59.25);
 assert.deepEqual(high,expected);
 live.write(high,0,64.25,26,13);direct.write(expected,0,64.25);
 assert.deepEqual(high,expected);
});
