import test from 'node:test';
import assert from 'node:assert/strict';
import {createParallelOpticalColumn} from '../../src/optical-pool.ts';
test('cancelled optical jobs never evaluate an invalid or expensive profile',async()=>{
 const controller=new AbortController();controller.abort();
 await assert.rejects(createParallelOpticalColumn('not a valid profile',controller.signal),{name:'AbortError'});
 const another=new AbortController();
 const pending=createParallelOpticalColumn('also invalid',another.signal);another.abort();
 await assert.rejects(pending,{name:'AbortError'});
});
