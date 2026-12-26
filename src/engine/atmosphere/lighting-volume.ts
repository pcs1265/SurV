import type { Vec3 } from '../../space-scene';
import { opticalAtlasAddress,sampleAtlasChannel,sampleNormalizedOpticalAtlas,
  type OpticalVolumeAtlas,type RadialAtlasGrid } from './optical-atlas';
import { phaseWeightedScattering } from './phase-functions';

export interface LightingVolume extends RadialAtlasGrid {
  // Cache is tied to the immutable optical snapshot and body-fixed light.
  optical:OpticalVolumeAtlas;
  sunDirection:Vec3;
  direct:Float32Array;
  // Second and optionally higher order source, per radius per unit incident
  // RGB stellar irradiance, assuming isotropic redistribution after order 1.
  diffuseSource:Float32Array;
  orders:number;
}
export interface LightingOptions {
  width?:number;height?:number;lightSteps?:number;scatterSteps?:number;
  // Total scattering order including direct single scattering (1..3).
  orders?:number;
}
const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export function normalizeLight(v:Vec3):Vec3{
  const n=Math.hypot(...v);
  if(!Number.isFinite(n)||n<=0)throw new RangeError('Invalid lighting direction');
  return [v[0]/n,v[1]/n,v[2]/n];
}
const point=(p:Vec3,d:Vec3,s:number):Vec3=>[p[0]+d[0]*s,p[1]+d[1]*s,p[2]+d[2]*s];
type RGB=[number,number,number];
const zeros=():RGB=>[0,0,0];
function exitDistance(p:Vec3,d:Vec3,top:number){
  const along=-dot(p,d),impact=Math.hypot(...point(p,d,along));
  const end=along+Math.sqrt(Math.max(0,(top-impact)*(top+impact)));
  const ground=along>0&&impact<1;
  return {end:Math.max(0,ground?Math.min(end,along-Math.sqrt((1-impact)*(1+impact))):end),ground,along};
}
function traverse(p:Vec3,d:Vec3,top:number,steps:number,visit:(q:Vec3,ds:number)=>boolean|void){
  const {end,along}=exitDistance(p,d,top);
  const split=Math.max(0,Math.min(end,along));
  for(const [a,b,nearEnd] of [[0,split,true],[split,end,false]] as const){
    if(b<=a)continue;
    const at=(u:number)=>nearEnd?b-(b-a)*(1-u)**2:a+(b-a)*u*u;
    for(let i=0;i<steps;i++){
      const l=at(i/steps),h=at((i+1)/steps);
      if(visit(point(p,d,(l+h)/2),h-l)===false)return;
    }
  }
}
function exactDirect(a:OpticalVolumeAtlas,p:Vec3,sun:Vec3,steps:number):RGB{
  const top=1+a.radii[a.depth-1],tau=zeros();
  if(exitDistance(p,sun,top).ground)return tau;
  traverse(p,sun,top,steps,(q,ds)=>{
    const b=opticalAtlasAddress(a,q);
    if(b){
      const detail=a.cloudDetail?sampleNormalizedOpticalAtlas(a,q).extinction:undefined;
      for(let c=0;c<3;c++)tau[c]+=(detail?.[c]??sampleAtlasChannel(a,a.extinction,b,c))*ds;
    }
    if(Math.min(...tau)>20)return false;
  });
  return tau.map(x=>Math.exp(-x)) as RGB;
}
function read(grid:RadialAtlasGrid,data:Float32Array,p:Vec3):RGB{
  const b=opticalAtlasAddress(grid,p);
  return b?[0,1,2].map(c=>sampleAtlasChannel(grid,data,b,c)) as RGB:zeros();
}
export function cachedDirectLight(cache:LightingVolume,p:Vec3):RGB{
  // Preserve exact geometric shadow; interpolation alone would leak light
  // through the solid sphere. Coarse interpolation can still darken dawn.
  if(exitDistance(p,cache.sunDirection,1+cache.radii[cache.depth-1]).ground)return zeros();
  return read(cache,cache.direct,p);
}
export function cachedDiffuseSource(cache:LightingVolume,p:Vec3):RGB{
  return read(cache,cache.diffuseSource,p);
}
export function validateLightingVolume(optical:OpticalVolumeAtlas,cache:LightingVolume){
  if(cache.optical!==optical||cache.depth!==optical.depth||cache.radii!==optical.radii||
    cache.direct.length!==cache.width*cache.height*cache.depth*4||
    cache.diffuseSource.length!==cache.direct.length)throw new RangeError('Lighting cache does not match optical snapshot');
}
export function validateLightingDirection(cache:LightingVolume,sun:Vec3){
  if(Math.hypot(...sun.map((x,i)=>x-cache.sunDirection[i]))>1e-6)
    throw new RangeError('Lighting cache requires rebuild for changed star direction');
}
// Twelve equal-weight icosahedral directions integrate the mean intensity.
// A finite angular quadrature, not a converged full multiple-scattering solve.
const phi=(1+Math.sqrt(5))/2;
const directions:Vec3[]=[];
for(const s of [-1,1])for(const t of [-1,1]){
  directions.push(normalizeLight([0,s,t*phi]),normalizeLight([s,t*phi,0]),normalizeLight([t*phi,0,s]));
}
function eachNode(grid:RadialAtlasGrid,fn:(p:Vec3,i:number)=>void){
  for(let k=0;k<grid.depth;k++){
    // Evaluate in the closed radial domain even at boundaries.
    const r=1+grid.radii[k];
    for(let y=0;y<grid.height;y++){
      const lat=(y/(grid.height-1)-.5)*Math.PI,cy=y===0||y===grid.height-1?0:Math.cos(lat);
      for(let x=0;x<grid.width;x++){
        const lon=x/grid.width*2*Math.PI;
        fn([r*cy*Math.cos(lon),r*Math.sin(lat),r*cy*Math.sin(lon)],((k*grid.height+y)*grid.width+x)*4);
      }
    }
  }
}
export function buildLightingVolume(optical:OpticalVolumeAtlas,light:Vec3,options:LightingOptions={}):LightingVolume{
  const width=options.width??24,height=options.height??13,depth=optical.depth;
  const lightSteps=options.lightSteps??24,scatterSteps=options.scatterSteps??12,orders=options.orders??2;
  if(!Number.isInteger(width)||width<4||width>128||!Number.isInteger(height)||height<3||height>65||
    !Number.isInteger(lightSteps)||lightSteps<1||lightSteps>128||!Number.isInteger(scatterSteps)||scatterSteps<1||scatterSteps>64||
    !Number.isInteger(orders)||orders<1||orders>3||width*height*depth>100000)
    throw new RangeError('Invalid lighting volume budget');
  const size=width*height*depth*4;
  const cache:LightingVolume={width,height,depth,radiusM:optical.radiusM,radii:optical.radii,optical,
    sunDirection:normalizeLight(light),direct:new Float32Array(size),diffuseSource:new Float32Array(size),orders};
  eachNode(cache,(p,i)=>cache.direct.set(exactDirect(optical,p,cache.sunDirection,lightSteps),i));
  if(orders===1)return cache;
  const top=1+cache.radii[depth-1];
  let previous:Float32Array|undefined;
  for(let order=2;order<=orders;order++){
    const source=new Float32Array(size);
    eachNode(cache,(p,i)=>{
      const local=sampleNormalizedOpticalAtlas(optical,p).scattering;
      if(Math.max(...local)===0)return;
      const mean=zeros();
      for(const d of directions){
        const tr:RGB=[1,1,1],L=zeros(),mu=dot(d,cache.sunDirection);
        traverse(p,d,top,scatterSteps,(q,ds)=>{
          const m=sampleNormalizedOpticalAtlas(optical,q);
          let j:Vec3;
          if(previous)j=read(cache,previous,q);
          else{
            const direct=cachedDirectLight(cache,q),phase=phaseWeightedScattering(m,mu);
            j=[direct[0]*phase[0],direct[1]*phase[1],direct[2]*phase[2]];
          }
          for(let c=0;c<3;c++){
            const beta=m.extinction[c],tau=beta*ds,weight=beta>0&&tau>0?-Math.expm1(-tau)/beta:ds;
            L[c]+=tr[c]*j[c]*weight;tr[c]*=Math.exp(-tau);
          }
          if(Math.max(...tr)<1e-5)return false;
        });
        for(let c=0;c<3;c++)mean[c]+=L[c]/directions.length;
      }
      for(let c=0;c<3;c++){
        source[i+c]=local[c]*mean[c];
        if(!Number.isFinite(source[i+c])||source[i+c]<0)throw new RangeError('Invalid diffuse source');
        cache.diffuseSource[i+c]+=source[i+c];
      }
    });
    previous=source;
  }
  return cache;
}
