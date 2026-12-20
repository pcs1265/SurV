import test from 'node:test';
import assert from 'node:assert/strict';
import { surfaceGrid, surfaceNeighborhood } from '../../src/surface-grid.ts';

test('indexed impact neighborhoods exactly match ordered full scans',()=>{
  for(const level of [0,3,5,6]){
    const g=surfaceGrid(level);
    const cases=[[0,1,0],[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[.1,.2,.3]];
    for(let i=0;i<32;i++){
      const y=(i+.5)/16-1,r=Math.sqrt(1-y*y),a=i*2.3999632297;
      cases.push([r*Math.cos(a),y,r*Math.sin(a)]);
    }
    for(const [x,y,z] of cases)for(const radius of [0,.0001,.02,.1,.215,.688,2.1]){
      const expected=[];
      for(let i=0;i<g.n;i++){
        const d2=(g.x[i]-x)**2+(g.y[i]-y)**2+(g.z[i]-z)**2;
        if(d2<radius*radius)expected.push(i);
      }
      assert.deepEqual(surfaceNeighborhood(g,x,y,z,radius),expected);
    }
  }
});
