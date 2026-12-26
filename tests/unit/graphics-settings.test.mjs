import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultGraphicsSettings, graphicsPresets, readGraphicsSettings, saveGraphicsSettings } from '../../src/graphics-settings.ts';

test('stored settings migrate preset names, keep only resolution and validate values', () => {
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let raw=null;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem(key){assert.equal(key,'space-graphics-settings');return raw;},
    setItem(key,value){assert.equal(key,'space-graphics-settings');raw=value;}
  }});
  try {
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    raw=JSON.stringify({renderScale:100,atmosphere:'high',galaxyVolume:'full',antialias:'on',
      bloom:true,cloudDetail:true,exposureMode:'manual',exposureEV:-8,performanceOverlay:true});
    const expected={quality:graphicsPresets.medium,exposureMode:'manual',exposureEV:-8,performanceOverlay:true};
    assert.deepEqual(readGraphicsSettings(),expected);
    saveGraphicsSettings(readGraphicsSettings());
    assert.deepEqual(JSON.parse(raw),{...expected,quality:{renderScale:75}});
    assert.deepEqual(readGraphicsSettings(),expected);
    for(const [name,quality] of Object.entries(graphicsPresets)){
      raw=JSON.stringify({...expected,quality:name});
      assert.deepEqual(readGraphicsSettings(),{...expected,quality:{...graphicsPresets.medium,renderScale:quality.renderScale}});
    }
    raw=JSON.stringify({...expected,quality:{...graphicsPresets.high,renderScale:90,bloom:false}});
    assert.deepEqual(readGraphicsSettings().quality,{...graphicsPresets.medium,renderScale:90});
    raw=JSON.stringify({...expected,quality:{renderScale:91}});
    assert.deepEqual(readGraphicsSettings().quality,graphicsPresets.medium);
    for(const value of ['{','null','"text"','42']){
      raw=value;assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    }
    raw=JSON.stringify({quality:'auto',renderScale:12,atmosphere:'bad',galaxyVolume:'bad',antialias:'bad',exposureMode:'bad',exposureEV:'4',bloom:'false',cloudDetail:0,performanceOverlay:1});
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    for(const [exposureEV,expected] of [[-100,-24],[100,24],[2.5,2.5]]){
      raw=JSON.stringify({...defaultGraphicsSettings,exposureEV});assert.equal(readGraphicsSettings().exposureEV,expected);
    }
    Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('blocked');}});
    assert.deepEqual(readGraphicsSettings(),defaultGraphicsSettings);
    assert.doesNotThrow(()=>saveGraphicsSettings(defaultGraphicsSettings));
  } finally {
    if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);
    else delete globalThis.localStorage;
  }
});
