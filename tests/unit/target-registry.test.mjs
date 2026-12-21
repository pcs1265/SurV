import test from 'node:test';
import assert from 'node:assert/strict';
import {TargetRegistry,targetRegistryFor} from '../../src/engine/rendering/resources/target-registry.ts';
class Target {
 width=16;height=8;listeners=new Set();
 addEventListener(_,fn){this.listeners.add(fn)}
 removeEventListener(_,fn){this.listeners.delete(fn)}
 dispose(){for(const fn of [...this.listeners])fn()}
}
test('physical aliases count once, writes and reallocations change content version',()=>{
 const r=new TargetRegistry(),a=new Target(),b=new Target();
 const first=r.write(a,'extract',8,()=>{});
 r.write(b,'horizontal',8,()=>{},[a]);
 const last=r.write(a,'glow',8,()=>{},[b]);
 assert.ok(last>first);assert.equal(r.count,2);assert.equal(r.bytes,2048);
 assert.equal(r.snapshot().find(x=>x.label==='glow').version,last);
 a.dispose();a.width=32;assert.equal(r.version(a),undefined);assert.equal(r.bytes,1024);
 r.publish(a,'glow',8);assert.equal(r.bytes,3072);
 r.release(a);r.release(b);assert.equal(r.count,0);assert.equal(a.listeners.size,0);
});
test('feedback and failed writes cannot publish stale contents',()=>{
 const r=new TargetRegistry(),a=new Target();r.publish(a,'a',4);
 assert.throws(()=>r.write(a,'a',4,()=>{},[a]),/feedback/);
 assert.throws(()=>r.write(a,'a',4,()=>{throw Error('draw failed')}),/draw failed/);
 assert.equal(r.version(a),undefined);assert.equal(r.bytes,0);
});
test('registry is scoped to renderer identity',()=>{
 const a={},b={};assert.equal(targetRegistryFor(a),targetRegistryFor(a));assert.notEqual(targetRegistryFor(a),targetRegistryFor(b));
});
