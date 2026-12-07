import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultGraphicsSettings, graphicsPresets, graphicsQuality, readGraphicsSettings, saveGraphicsSettings } from '../../src/graphics-settings.ts';

test('stored settings migrate preset names, preserve custom quality and validate values', () => {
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
    assert.deepEqual(JSON.parse(raw),expected);
    assert.deepEqual(readGraphicsSettings(),expected);
    for(const [name,quality] of Object.entries(graphicsPresets)){
      raw=JSON.stringify({...expected,quality:name});
      assert.deepEqual(readGraphicsSettings(),{...expected,quality});
      assert.equal(graphicsQuality(readGraphicsSettings().quality),name);
    }
    const custom={...graphicsPresets.medium,renderScale:90,atmosphere:'high',galaxyVolume:'low',
      multisample:true,bloom:false,cloudDetail:true};
    saveGraphicsSettings({...expected,quality:custom});
    assert.deepEqual(readGraphicsSettings(),{...expected,quality:custom});
    assert.equal(graphicsQuality(readGraphicsSettings().quality),'custom');
    raw=JSON.stringify({...expected,quality:{renderScale:90,atmosphere:'auto',galaxyVolume:'invalid',
      multisample:1,bloom:'false',cloudDetail:null}});
    assert.deepEqual(readGraphicsSettings().quality,{...graphicsPresets.medium,renderScale:90});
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
