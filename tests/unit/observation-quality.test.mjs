import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atmosphereGrid } from '../../src/atmosphere-grid.ts';

test('atmospheric sampling follows rendered pixels up to each quality budget', () => {
  for (const [quality, maximum] of [[.55, 512], [.82, 1128], [1, 1536]]) {
    assert.deepEqual(atmosphereGrid(0, quality), { angular: 16, disk: 4, limb: 4 });
    const small = atmosphereGrid(60, quality);
    const large = atmosphereGrid(120, quality);
    assert.ok(Math.abs(large.angular - 2 * small.angular) <= 8);
    assert.ok(Math.abs(large.disk-1-2*(small.disk-1))<=2);
    assert.ok(2*(2*large.disk-1)<=large.angular);
    assert.ok(1.12*120/(large.disk-1) <= 2*Math.PI*120/large.angular);
    assert.equal(atmosphereGrid(4000, quality).angular, maximum);
  }
  assert.ok(2 * Math.PI * 100 / atmosphereGrid(100, .82).angular < 1.2);
});

test('packed half-disks fit with guard texels over the whole quality range', () => {
  for (const quality of [.55,.82,1]) for (let radius=0;radius<=700;radius++) {
    const {angular,disk,limb}=atmosphereGrid(radius,quality);
    assert.ok(2*(2*disk-1)<=angular);
    assert.ok(disk>=4 && limb>=4);
    assert.ok((disk-1)*2*Math.PI >= angular*1.12);
  }
});

test('paused zoom changes only weather reconstruction at a resolution boundary and honors texture limits', async () => {
  const {createAtmosphereUpdates}=await import('../../src/atmosphere-updates.ts');
  const previous=globalThis.Worker;
  const messages=[];
  let deliver;
  globalThis.Worker=class {
    addEventListener(name,fn){if(name==='message')deliver=fn;}
    postMessage(message){messages.push(message);}
    terminate(){}
  };
  try {
    const updates=createAtmosphereUpdates(()=>{},2048);
    const create=count=>updates.create({appearance:{physical:{body:{buried:false}}},
      layers:[...Array.from({length:count},()=>({kind:'cloud'})),{kind:'aurora'}]},()=>{});
    const small=create(1);
    const advance=(body,radius)=>{
      body.advance(0,false,radius);
      const last=messages.at(-1);
      deliver({data:{id:last.id,atlas:{}}});
      return last.resolution;
    };
    assert.equal(advance(small,70),512);
    assert.equal(messages[0].input.resolution,512);
    assert.equal(advance(small,150),1024);
    assert.equal(messages[1].input,undefined,'resize must not initialize a new physical simulation');
    assert.equal(messages[1].id,messages[0].id);
    advance(small,100);
    assert.equal(messages.length,2);
    assert.equal(advance(small,80),512);
    assert.equal(messages[2].input,undefined);
    assert.equal(messages[2].id,messages[0].id);
    const many=create(3);
    assert.equal(advance(many,250),512);
    small.dispose();
    many.dispose();
    assert.equal(messages.filter(m=>m.release).length,2);
    updates.dispose();
  } finally {
    if(previous===undefined)delete globalThis.Worker;
    else globalThis.Worker=previous;
  }
});
