import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyGraphicsQuality, defaultGraphicsSettings, graphicsQuality, graphicsQualityPresets,
  readGraphicsSettings, saveGraphicsSettings } from '../../src/graphics-settings.ts';

test('all quality presets preserve independent settings and the original object', () => {
  const initial = {...defaultGraphicsSettings, renderScale:75, exposureMode:'manual', exposureEV:3, performanceOverlay:true};
  const copy = {...initial};
  for (const name of Object.keys(graphicsQualityPresets)) {
    const next = applyGraphicsQuality(initial, name);
    assert.equal(graphicsQuality(next), name);
    for (const key of ['renderScale','exposureMode','exposureEV','performanceOverlay']) assert.equal(next[key], initial[key]);
    assert.notEqual(next, initial);
  }
  assert.deepEqual(initial, copy);
  assert.equal(graphicsQuality({...initial, galaxyVolume:'fast'}), 'custom');
});

test('stored settings round-trip, validate corrupt values and retain legacy custom values', () => {
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let raw=null;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem(key){assert.equal(key,'space-graphics-settings');return raw;},
    setItem(key,value){assert.equal(key,'space-graphics-settings');raw=value;}
  }});
  try {
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    for (const name of Object.keys(graphicsQualityPresets)) {
      const settings=applyGraphicsQuality({...defaultGraphicsSettings,renderScale:60,exposureMode:'hdr',exposureEV:-8},name);
      saveGraphicsSettings(settings);
      assert.deepEqual(readGraphicsSettings(),settings);
    }
    for(const value of ['{','null','"text"','42']){
      raw=value;assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    }
    raw=JSON.stringify({renderScale:12,atmosphere:'bad',galaxyVolume:'bad',antialias:'bad',exposureMode:'bad',exposureEV:'4',bloom:'false',cloudDetail:0,performanceOverlay:1});
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    for(const [exposureEV,expected] of [[-100,-24],[100,24],[2.5,2.5]]){
      raw=JSON.stringify({...defaultGraphicsSettings,exposureEV});assert.equal(readGraphicsSettings().exposureEV,expected);
    }
    raw=JSON.stringify({galaxyVolume:'fast',bloom:true,cloudDetail:false});
    assert.equal(graphicsQuality(readGraphicsSettings()),'custom');
    Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('blocked');}});
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    assert.doesNotThrow(()=>saveGraphicsSettings(defaultGraphicsSettings));
  } finally {
    if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);
    else delete globalThis.localStorage;
  }
});
