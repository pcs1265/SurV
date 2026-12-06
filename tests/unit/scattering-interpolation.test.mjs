import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scatteringImpactAt,scatteringImpactCoordinate,scatteringSlopeAt,scatteringSlopeCoordinate,solarAnchorAt,solarAnchorCoordinate} from '../../src/scattering-atlas.ts';

// Synthetic thin atmosphere, analytic incident attenuation. Independent dense
// quadrature is the reference, not an old image or an old renderer.
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const lo=1,hi=1.004,h=.0013,g=.65;
const R=s=>.1875*(1+s*s),M=s=>.25*(1-g*g)/(1+g*g+2*g*s)**1.5;
function integrate(b,s,base,N){let b2=b*b,f=Math.sqrt(Math.max(0,hi*hi-b2)),d=Math.sqrt(Math.max(0,lo*lo-b2)),span=f-d,L=[0,0],T=1;for(let i=0;i<N;i++){let z0=d+span*(1-i/N)**2,z1=d+span*(1-(i+1)/N)**2,z=(z0+z1)/2,ds=z0-z1,r=Math.sqrt(b2+z*z),den=.1/h*Math.exp(-(r-1)/h),a=.025/(h*.3)*Math.exp(-(r-1)/(h*.3)),tau=(den+a)*ds,w=tau>1e-6?-Math.expm1(-tau)/tau:1,mu=clamp((base+z*s)/r,-1,1),dip=Math.sqrt(Math.max(0,1-1/(r*r))),v=clamp((mu+dip+.004)/.008),vis=v*v*(3-2*v),incident=vis*Math.exp(-.1/Math.max(.05,mu+.05));L[0]+=T*w*den*ds*incident;L[1]+=T*w*a*.9*ds*incident;T*=Math.exp(-tau);}return L;}
function sample(b,s,az){const grazing=b>=lo,rad=grazing?Math.sqrt(clamp((b*b-lo*lo)/(hi*hi-lo*lo))):scatteringImpactCoordinate(b/lo),r=Math.max(lo,b),z=Math.sqrt(Math.max(0,lo*lo-b*b)),base=b*Math.sqrt(Math.max(0,1-s*s))*az,dip=Math.sqrt(Math.max(0,1-1/(r*r))),mu=(base+z*s)/r,v=[rad*23,scatteringSlopeCoordinate(s)*32,solarAnchorCoordinate(mu,dip)*48],l=v.map(Math.floor),f=v.map((x,i)=>x-l[i]);let total=0;for(let bits=0;bits<8;bits++){const q=l.map((x,i)=>Math.min([23,32,48][i],x+((bits>>i)&1))),w=f.reduce((p,x,i)=>p*(((bits>>i)&1)?x:1-x),1),t=q[0]/23,bb=grazing?Math.sqrt(lo*lo+(hi*hi-lo*lo)*t*t):lo*scatteringImpactAt(t),ss=scatteringSlopeAt(q[1]/32),rr=Math.max(lo,bb),zz=Math.sqrt(Math.max(0,lo*lo-bb*bb)),dd=Math.sqrt(Math.max(0,1-1/(rr*rr))),base2=rr*solarAnchorAt(q[2]/48,dd)-zz*ss;const x=integrate(bb,ss,base2,40);total+=w*(x[0]*R(s)+x[1]*M(s));}return total;}
test('phase-separated source interpolation resolves thin terminator and backlit limb',()=>{
 for(const [bs,ss,meanLimit,peakLimit] of [
  [[.025,.08,.17,.32,.55,.8,.95,.99],[-.1,-.04,0,.04,.1],.00015,.002],
  [[.99,.999,1.0002,1.001,1.002,1.003],[-1,-.999,-.99,-.95,-.7,0,.7],.002,.04]
 ]){
  let sum=0,peak=0,n=0;
  for(const b of bs)for(const s of ss)for(const az of [-.8,-.4,0,.4,.8]){
   const base=b*Math.sqrt(Math.max(0,1-s*s))*az,ref=integrate(b,s,base,256);
   const actual=sample(b,s,az),expected=ref[0]*R(s)+ref[1]*M(s);
   assert.ok(Number.isFinite(actual)&&actual>=0);
   const error=Math.abs(actual-expected);sum+=error;peak=Math.max(peak,error);n++;
  }
  assert.ok(sum/n<meanLimit,'mean radiance error '+sum/n);
  assert.ok(peak<peakLimit,'peak radiance error '+peak);
 }
});
