// Experimental physical-space single-scattering atlas. Not connected to the live renderer.
// One table is keyed by optical profile and finite stellar angular radius, not camera,
// resolution, surface texture, stellar color or stellar direction. Branch 0 ends at
// the opaque surface/deck; branch 1 traverses the entire unobstructed chord.
// RGB groups: molecular scattering, aerosol scattering, deck source weight, view
// transmission. Multiply the first two by their angular phase and stellar RGB
// at runtime. Dynamic cloud extinction, airglow, auroras and spatial deck color
// are deliberately not solved by this clear-medium prototype.

const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));

export function radiusBounds(profile) {
  const inner=profile.gasGiant?Math.max(.5,1-5*profile.scaleHeights[0]):1;
  if(!(profile.outerRadius>1)||!(inner<profile.outerRadius))throw Error('Invalid atmosphere radii');
  return {inner,outer:profile.outerRadius};
}

function density(profile,r) {
  const h=Math.max(0,r-1),hs=profile.scaleHeights;
  return [Math.exp(-h/hs[0])/hs[0],Math.exp(-h/hs[1])/hs[1],Math.exp(-h/hs[2])/hs[2],
    profile.gasGiant?Math.exp(clamp((1-r)/hs[0],-20,5))/hs[0]:0];
}

function extinction(profile,d,c) {
  return d[0]*profile.molecular[c]+d[1]*profile.aerosolExtinction[c]+d[2]*profile.absorption[c]+d[3];
}

function directSolar(profile,r,mu,steps=48) {
  const {inner,outer}=radiusBounds(profile);
  let z=r*clamp(mu,-1,1);
  if(profile.gasGiant&&z<0&&r*r-z*z<inner*inner)return [0,0,0];
  if(!profile.gasGiant)z=Math.max(z,-Math.sqrt(Math.max(0,r*r-1)));
  const b2=Math.max(0,r*r-z*z),end=Math.sqrt(Math.max(0,outer*outer-b2));
  const columns=[0,0,0,0];
  // Integrate both sides of a tangent with extra resolution near it.
  function segment(a,b) {
    for(let i=0;i<steps;i++){
      const u=(i+.5)/steps,depth=a+(b-a)*u*u,ds=Math.abs(b-a)*2*u/steps;
      const d=density(profile,Math.sqrt(b2+depth*depth));
      for(let k=0;k<4;k++)columns[k]+=ds*d[k];
    }
  }
  if(z<0){segment(0,z);segment(0,end);}
  else segment(z,end);
  return [0,1,2].map(c=>Math.exp(-extinction(profile,columns,c)));
}

export function createSolarLut(profile,width=256,height=96) {
  const {inner,outer}=radiusBounds(profile),data=new Float32Array(width*height*3);
  for(let y=0;y<height;y++){
    const r=inner+(outer-inner)*(y/(height-1))**2;
    for(let x=0;x<width;x++){
      const q=2*x/(width-1)-1;
      data.set(directSolar(profile,r,q*Math.abs(q)),3*(y*width+x));
    }
  }
  return (r,mu)=>{
    if(profile.gasGiant&&mu<0&&r*r*(1-mu*mu)<inner*inner)return [0,0,0];
    const x=(.5+.5*Math.sign(mu)*Math.sqrt(Math.abs(clamp(mu,-1,1))))*(width-1);
    const y=Math.sqrt(clamp((r-inner)/(outer-inner)))*(height-1);
    const x0=Math.floor(x),y0=Math.floor(y),x1=Math.min(x0+1,width-1),y1=Math.min(y0+1,height-1);
    const f=x-x0,g=y-y0;
    return [0,1,2].map(c=>(1-g)*((1-f)*data[3*(y0*width+x0)+c]+f*data[3*(y0*width+x1)+c])
      +g*((1-f)*data[3*(y1*width+x0)+c]+f*data[3*(y1*width+x1)+c]));
  };
}

export function impactRadius(profile,branch,u) {
  const {inner,outer}=radiusBounds(profile);
  u=clamp(u);
  return branch===0?inner*Math.sqrt(1-(1-u)**2):Math.sqrt(inner*inner+(outer*outer-inner*inner)*u*u);
}

export function impactCoordinate(profile,branch,b) {
  const {inner,outer}=radiusBounds(profile);
  return branch===0?1-Math.sqrt(clamp(1-b*b/(inner*inner))):Math.sqrt(clamp((b*b-inner*inner)/(outer*outer-inner*inner)));
}

export function integrateClearRay(profile,branch,b,s,a,steps=96,solar=(r,mu)=>directSolar(profile,r,mu)) {
  const {inner,outer}=radiusBounds(profile);
  if(branch!==0&&branch!==1)throw Error('Invalid chord branch');
  if(b<0||b>outer+1e-12||(branch===0?b>inner+1e-12:b<inner-1e-12))throw Error('Impact outside chord branch');
  s=clamp(s,-1,1);a=clamp(a,-1,1);
  const front=Math.sqrt(Math.max(0,outer*outer-b*b));
  const back=branch===0?Math.sqrt(Math.max(0,inner*inner-b*b)):-front;
  const sunBase=b*Math.sqrt(Math.max(0,1-s*s))*a;
  const result=new Float64Array(12);
  result.fill(1,9);
  function interval(z,ds) {
    if(ds<=0)return;
    const r=Math.sqrt(b*b+z*z),d=density(profile,r),mu=clamp((sunBase+z*s)/r,-1,1);
    const dip=Math.sqrt(Math.max(0,1-1/(r*r)));
    const v=clamp((mu+dip+profile.angularRadius)/(2*profile.angularRadius));
    const visibility=profile.gasGiant?1:v*v*(3-2*v);
    const light=visibility>0?solar(r,mu):[0,0,0];
    for(let c=0;c<3;c++){
      const tau=extinction(profile,d,c)*ds,t=Math.exp(-tau);
      const weight=tau>1e-8?-Math.expm1(-tau)/tau:1-tau/2;
      const incident=result[9+c]*weight*visibility*light[c]*ds;
      result[c]+=incident*d[0]*profile.molecular[c];
      result[3+c]+=incident*d[1]*profile.aerosolScattering[c];
      result[6+c]+=incident*d[3];
      result[9+c]*=t;
    }
  }
  // The nearest point is the surface/deck or the tangent. Cluster samples
  // there; preserve the near/far ordering for attenuation of the far side.
  const near=Math.max(0,back);
  for(let i=steps;i>0;i--){
    const z0=near+(front-near)*((i-1)/steps)**2,z1=near+(front-near)*(i/steps)**2;
    interval((z0+z1)/2,z1-z0);
  }
  if(branch===1)for(let i=0;i<steps;i++){
    const z0=front*(i/steps)**2,z1=front*((i+1)/steps)**2;
    interval(-(z0+z1)/2,z1-z0);
  }
  return result;
}

export function bakeScatteringLut(profile,{impact=48,slope=33,azimuth=33,steps=64}={}) {
  if([impact,slope,azimuth,steps].some(n=>!Number.isInteger(n)||n<2))throw Error('Invalid LUT grid');
  const solar=createSolarLut(profile),data=new Float32Array(2*impact*slope*azimuth*12);
  const index=(branch,i,j,k)=>12*(((branch*impact+i)*slope+j)*azimuth+k);
  for(let branch=0;branch<2;branch++)for(let i=0;i<impact;i++){
    const b=impactRadius(profile,branch,i/(impact-1));
    for(let j=0;j<slope;j++)for(let k=0;k<azimuth;k++){
      data.set(integrateClearRay(profile,branch,b,2*j/(slope-1)-1,2*k/(azimuth-1)-1,steps,solar),index(branch,i,j,k));
    }
  }
  return {profile,impact,slope,azimuth,data};
}

export function sampleScatteringLut(lut,branch,b,s,a) {
  const {profile,impact,slope,azimuth,data}=lut;
  const coords=[impactCoordinate(profile,branch,b)*(impact-1),(.5+.5*clamp(s,-1,1))*(slope-1),(.5+.5*clamp(a,-1,1))*(azimuth-1)];
  const max=[impact-1,slope-1,azimuth-1],lo=coords.map(Math.floor),hi=lo.map((v,i)=>Math.min(v+1,max[i])),f=coords.map((v,i)=>v-lo[i]);
  const out=new Float64Array(12);
  for(let bit=0;bit<8;bit++){
    const ijk=lo.map((v,i)=>bit&(1<<i)?hi[i]:v),w=f.reduce((w,v,i)=>w*(bit&(1<<i)?v:1-v),1);
    const offset=12*(((branch*impact+ijk[0])*slope+ijk[1])*azimuth+ijk[2]);
    for(let c=0;c<12;c++)out[c]+=w*data[offset+c];
  }
  return out;
}
