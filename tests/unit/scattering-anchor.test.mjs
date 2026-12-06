import assert from 'node:assert/strict';
import {test} from 'node:test';
import {solarAnchorCoordinate,solarAnchorAt} from '../../src/scattering-atlas.ts';
test('horizon-anchored solar coordinates preserve endpoints and invert continuously',()=>{
 for(const dip of [0,.001,.02,.2,.5,.9]){
  assert.ok(Math.abs(solarAnchorAt(.5,dip)+dip)<1e-12);
  assert.ok(Math.abs(solarAnchorAt(0,dip)+1)<1e-12);
  assert.ok(Math.abs(solarAnchorAt(1,dip)-1)<1e-12);
  for(let i=0;i<=1000;i++){
   const u=i/1000,mu=solarAnchorAt(u,dip);
   assert.ok(Math.abs(solarAnchorCoordinate(mu,dip)-u)<1e-9);
   if(i)assert.ok(mu>=solarAnchorAt((i-1)/1000,dip));
  }
 }
});
test('shell anchor recovers exact sun projection including central and tangent rays',()=>{
 for(const b of [0,1e-8,.3,.999,1.001,1.03])for(const slope of [-1,-.99,-.3,0,.5,1])for(const az of [-1,0,1])for(const sign of [-1,1]){
  const low=1,ground=1,r=Math.max(low,b),z=sign*Math.sqrt(Math.max(0,low*low-b*b));
  const base=b*Math.sqrt(Math.max(0,1-slope*slope))*az,dip=Math.sqrt(Math.max(0,1-ground*ground/(r*r)));
  const mu=(base+z*slope)/r,u=solarAnchorCoordinate(mu,dip);
  const recovered=r*solarAnchorAt(u,dip)-z*slope;
  assert.ok(Math.abs(recovered-base)<1e-12);
 }
});
