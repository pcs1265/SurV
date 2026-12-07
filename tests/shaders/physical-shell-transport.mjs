// Prototype of shell-local source transport; no live renderer integration yet.
// Preserve source/attenuation ordering without subtracting cumulative radiance.
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));

export function shellKnots(profile,layerBounds=[]){
 const inner=profile.gasGiant?Math.max(.5,1-5*profile.scaleHeights[0]):1,outer=profile.outerRadius;
 if(!(outer>inner)||profile.scaleHeights.some(v=>!(v>0)))throw Error('Invalid optical profile');
 const cuts=[inner,outer,1,...layerBounds,...profile.scaleHeights.flatMap(h=>[1+h,1+4*h,1+10*h])];
 if(profile.gasGiant)cuts.push(1-2*profile.scaleHeights[0]);
 return cuts.filter(x=>Number.isFinite(x)&&x>=inner&&x<=outer).sort((a,b)=>a-b).filter((x,i,a)=>!i||x-a[i-1]>1e-9);
}

export function shellImpact(low,high,branch,u){
 if(!(high>low)||!(low>0)||!(branch===0||branch===1))throw Error('Invalid shell');
 u=clamp(u);
 return branch===0?low*Math.sqrt(u*(2-u)):Math.sqrt(low*low+(high*high-low*low)*u*u);
}

export function shellCoordinate(low,high,branch,b){
 return branch===0?1-Math.sqrt(clamp(1-b*b/(low*low))):Math.sqrt(clamp((b*b-low*low)/(high*high-low*low)));
}

export function shellChord(low,high,b,side){
 const outer=Math.sqrt(Math.max(0,high*high-b*b)),inner=Math.sqrt(Math.max(0,low*low-b*b));
 return side===0?[outer,inner]:[-inner,-outer];
}

export function opticalWeight(tau){
 return tau<1e-5?1-tau*.5+tau*tau/6:-Math.expm1(-tau)/tau;
}

export function emptyTransport(){
 return {radiance:[0,0,0],transmission:[1,1,1]};
}

export function appendTransport(near,far){
 return {radiance:near.radiance.map((v,c)=>v+near.transmission[c]*far.radiance[c]),transmission:near.transmission.map((v,c)=>v*far.transmission[c])};
}

export function mixedSegment(staticLight,staticTau,dynamicSource=[0,0,0],dynamicTau=[0,0,0]){
 // Static light already includes within-segment clear attenuation. Approximate
 // its source distribution as homogeneous in optical depth; do not divide
 // cumulative radiance by near-zero transmission.
 const tau=staticTau.map((v,c)=>v+dynamicTau[c]);
 return {radiance:tau.map((v,c)=>staticLight[c]*opticalWeight(v)/opticalWeight(staticTau[c])+dynamicSource[c]*opticalWeight(v)),
   transmission:tau.map(v=>Math.exp(-v))};
}

function densities(profile,r){
 const h=Math.max(0,r-1),hs=profile.scaleHeights;
 return [Math.exp(-h/hs[0])/hs[0],Math.exp(-h/hs[1])/hs[1],Math.exp(-h/hs[2])/hs[2],
  profile.gasGiant?Math.exp(clamp((1-r)/hs[0],-20,5))/hs[0]:0];
}

function coefficients(profile,d,c){
 return d[0]*profile.molecular[c]+d[1]*profile.aerosolExtinction[c]+d[2]*profile.absorption[c]+d[3];
}

function phaseFactors(profile,s,c){
 const cosine=-clamp(s,-1,1),g=profile.asymmetry[c];
 const denom=1+g*g-2*g*cosine;
 return [.1875*(1+cosine*cosine),.25*(1-g*g)/(denom*Math.sqrt(denom))];
}

export function integrateShell(profile,b,s,a,front,back,steps,solar,materialAt=()=>null){
 const tau=[0,0,0],gas=[0,0,0],deck=[0,0,0],total=emptyTransport();
 if(front<=back)return {tau,gas,deck,total};
 const sunBase=b*Math.sqrt(Math.max(0,1-s*s))*a;
 for(let i=0;i<steps;i++){
  // Dense material is usually closest to the tangent / inner radius.
  const nearSide=front>=0;
  const t0=i/steps,t1=(i+1)/steps;
  const z0=nearSide?back+(front-back)*(1-t0)**2:front+(back-front)*t0*t0;
  const z1=nearSide?back+(front-back)*(1-t1)**2:front+(back-front)*t1*t1;
  const z=(z0+z1)*.5,ds=z0-z1,r=Math.sqrt(b*b+z*z);
  const d=densities(profile,r),mu=clamp((sunBase+z*s)/r,-1,1);
  const dip=Math.sqrt(Math.max(0,1-1/(r*r))),v=clamp((mu+dip+profile.angularRadius)/(2*profile.angularRadius));
  const visibility=profile.gasGiant?1:v*v*(3-2*v);
  const incident=visibility>0?solar(r,mu).map(x=>x*visibility):[0,0,0];
  const material=materialAt(r,z,ds,incident);
  for(let c=0;c<3;c++){
   const dt=coefficients(profile,d,c)*ds;
   const [rayleigh,mie]=phaseFactors(profile,s,c);
   const source=(d[0]*profile.molecular[c]*rayleigh+d[1]*profile.aerosolScattering[c]*mie)*incident[c]*ds;
   const deckSource=d[3]*incident[c]*ds;
   gas[c]+=Math.exp(-tau[c])*source*opticalWeight(dt);
   deck[c]+=Math.exp(-tau[c])*deckSource*opticalWeight(dt);
   tau[c]+=dt;
   const dynamicTau=material?.tau[c]??0,dynamicSource=material?.source[c]??0,albedo=material?.deckColor[c]??0;
   total.radiance[c]+=total.transmission[c]*(source+deckSource*albedo+dynamicSource)*opticalWeight(dt+dynamicTau);
   total.transmission[c]*=Math.exp(-(dt+dynamicTau));
  }
 }
 return {tau,gas,deck,total};
}

export function bakeShellAtlas(profile,knots,solar,{impact=32,slope=17,azimuth=17,steps=48}={}){
 if([impact,slope,azimuth,steps].some(n=>!Number.isInteger(n)||n<2))throw Error('Invalid atlas dimensions');
 if(knots.length<2||knots.some((r,i)=>i&&r<=knots[i-1]))throw Error('Invalid shell knots');
 const shells=knots.length-1,width=impact*azimuth,height=shells*4*slope;
 // RGBA rows and columns are texture coordinates, not display-space pixels.
 // Each impact tile contains a slope × azimuth plane. Tau has its own
 // angle-independent texture, reducing radiance storage and runtime reads.
 const gas=new Float32Array(width*height*4),deck=profile.gasGiant?new Float32Array(gas.length):null,tau=new Float32Array(impact*shells*2*4);
 for(let shell=0;shell<shells;shell++)for(let branch=0;branch<2;branch++)for(let i=0;i<impact;i++){
  const b=shellImpact(knots[shell],knots[shell+1],branch,i/(impact-1));
  for(let side=0;side<2;side++){
   const [front,back]=shellChord(knots[shell],knots[shell+1],b,side),slot=4*shell+2*branch+side;
   for(let j=0;j<slope;j++)for(let k=0;k<azimuth;k++){
    const q=integrateShell(profile,b,2*j/(slope-1)-1,2*k/(azimuth-1)-1,front,back,steps,solar);
    const offset=4*((slot*slope+j)*width+i*azimuth+k);
    gas.set(q.gas,offset);
    if(deck)deck.set(q.deck,offset);
    // Extinction is independent of star angle and direction of traversal.
    if(side===0&&j===0&&k===0)tau.set(q.tau,4*((2*shell+branch)*impact+i));
   }
  }
 }
 return {knots,impact,slope,azimuth,width,height,gas,deck,tau};
}

export function sampleShellAtlas(atlas,shell,side,b,s,a){
 const {knots,impact,slope,azimuth,width,gas,deck,tau}=atlas;
 if(b>=knots[shell+1])return {gas:[0,0,0],deck:[0,0,0],tau:[0,0,0]};
 const branch=Number(b>=knots[shell]);
 const x=shellCoordinate(knots[shell],knots[shell+1],branch,b)*(impact-1);
 const y=(.5+.5*clamp(s,-1,1))*(slope-1),z=(.5+.5*clamp(a,-1,1))*(azimuth-1);
 const lo=[x,y,z].map(Math.floor),hi=lo.map((n,i)=>Math.min(n+1,[impact-1,slope-1,azimuth-1][i])),f=[x,y,z].map((n,i)=>n-lo[i]);
 const result={gas:[0,0,0],deck:[0,0,0],tau:[0,0,0]};
 const slot=4*shell+2*branch+side;
 for(let bit=0;bit<8;bit++){
  const [i,j,k]=lo.map((n,l)=>bit&(1<<l)?hi[l]:n);
  const w=f.reduce((p,n,l)=>p*(bit&(1<<l)?n:1-n),1);
  const offset=4*((slot*slope+j)*width+i*azimuth+k);
  for(let c=0;c<3;c++){
   result.gas[c]+=gas[offset+c]*w;
   if(deck)result.deck[c]+=deck[offset+c]*w;
  }
 }
 for(let c=0;c<3;c++)result.tau[c]=(1-f[0])*tau[4*((2*shell+branch)*impact+lo[0])+c]+f[0]*tau[4*((2*shell+branch)*impact+hi[0])+c];
 return result;
}

export function traceShellAtlas(atlas,b,stars,materialAt=()=>null){
 let result=emptyTransport();
 const knots=atlas.knots;
 if(b>=knots.at(-1))return result;
 function visit(shell,side){
  if(b>=knots[shell+1])return;
  const [front,back]=shellChord(knots[shell],knots[shell+1],b,side);
  const material=materialAt(shell,side,front,back);
  const light=[0,0,0];
  const clear=sampleShellAtlas(atlas,shell,side,b,0,0);
  for(const star of stars){
   const s=sampleShellAtlas(atlas,shell,side,b,star.s,star.a);
   for(let c=0;c<3;c++)light[c]+=star.rgb[c]*(s.gas[c]+s.deck[c]*(material?.deckColor[c]??0));
  }
  result=appendTransport(result,mixedSegment(light,clear.tau,material?.source,material?.tau));
 }
 for(let shell=knots.length-2;shell>=0;shell--)visit(shell,0);
 if(b>=knots[0])for(let shell=0;shell<knots.length-1;shell++)visit(shell,1);
 return result;
}
