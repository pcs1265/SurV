import assert from 'node:assert/strict';
import {test} from 'node:test';
import {centralHref,readRoute,systemHref} from '../../src/navigation.ts';
import {orionSystem,systems} from '../../src/galaxy.ts';

test('catalog, planet, orbit and central-body deep links round-trip for every system',()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
  const location={hash:''};
  Object.defineProperty(globalThis,'window',{configurable:true,value:{location}});
  const route=hash=>{location.hash=hash;return readRoute();};
  try{
    assert.deepEqual(route(''),{page:'galaxy'});
    assert.deepEqual(route('#galaxy'),{page:'galaxy'});
    assert.deepEqual(route('#system/unknown-system'),{page:'galaxy'});
    assert.deepEqual(route('#catalog'),{page:'catalog',system:orionSystem});
    for(const system of systems){
      const central=route(centralHref(system));
      assert.equal(central.system,system);assert.equal(central.page,'central');
      assert.equal(route(centralHref(system,true)).page,'observe-central');
      if(system.blackHole)continue;
      assert.deepEqual(route(systemHref(system)),{page:'catalog',system});
      assert.deepEqual(route(systemHref(system,'orbits')),{page:'map',system});
      if(system.binary){
        const id=system.binary.companion.id;
        assert.deepEqual(route(centralHref(system,true,id)),{page:'observe-central',system,bodyId:id});
        assert.deepEqual(route(centralHref(system,false,id)),{page:'central',system,bodyId:id});
      }
      for(const planet of system.planets){
        assert.deepEqual(route(systemHref(system,'planet/'+planet.id)),{page:'observe',system,planet});
        assert.deepEqual(route(systemHref(system,'planet/'+planet.id+'/details')),{page:'details',system,planet});
      }
      assert.deepEqual(route(systemHref(system,'planet/unknown')),{page:'catalog',system});
    }
  }finally{
    if(descriptor)Object.defineProperty(globalThis,'window',descriptor);else delete globalThis.window;
  }
});
