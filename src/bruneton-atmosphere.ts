import { BufferGeometry, Float32BufferAttribute, HalfFloatType, LinearFilter, Mesh, OrthographicCamera, Scene,
  ShaderMaterial, type Texture, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget } from 'three';
import { solarOptics } from './solar-transmission';

// Bruneton/Neyret cumulative four-dimensional scattering coordinates.
// Packed 2D texture: x = solar zenith within scattering-angle tile,
// y = view zenith within radial tile. Independent RGB source planes.
export const maxScatteringShells = 32;

export function scatteringShellRadii(outer: number, scaleHeight: number, giant: boolean, boundaries: readonly number[]) {
  const inner = giant ? Math.max(.5, 1 - 5 * Math.max(1e-6, scaleHeight)) : 1;
  if (outer <= inner) return [];
  const cuts = [inner, outer, 1, ...boundaries];
  if (giant) cuts.push(1 - 2 * scaleHeight, 1 + scaleHeight, 1 + 4 * scaleHeight);
  const sorted = cuts.filter(r => r >= inner && r <= outer).sort((a, b) => a - b)
    .filter((r, i, all) => i === 0 || r - all[i - 1] > 1e-7);
  // Always retain exact endpoints, even for optically very thin atmospheres.
  if (sorted.length === 1) sorted.push(outer);
  sorted[sorted.length - 1] = outer;
  if (sorted.length > maxScatteringShells + 1) throw new Error('Too many optical shell boundaries');
  return sorted;
}


export function radiusFromUnit(bottom: number, top: number, u: number) {
  return Math.sqrt(bottom*bottom + (top*top-bottom*bottom)*u*u);
}
export function radiusUnit(bottom: number, top: number, r: number) {
  return Math.sqrt(Math.max(0, Math.min(1,(r*r-bottom*bottom)/(top*top-bottom*bottom))));
}
export function viewUnit(bottom:number,top:number,r:number,mu:number,ground:boolean) {
  const rho=Math.sqrt(Math.max(0,r*r-bottom*bottom)),H=Math.sqrt(top*top-bottom*bottom);
  const disc=r*r*(mu*mu-1)+(ground?bottom*bottom:top*top);
  const d=Math.max(0,-r*mu+(ground?-1:1)*Math.sqrt(Math.max(0,disc)));
  const min=ground?r-bottom:top-r,max=ground?rho:rho+H;
  return Math.max(0,Math.min(1,(d-min)/Math.max(1e-12,max-min)));
}
export function viewFromUnit(bottom:number,top:number,r:number,u:number,ground:boolean) {
  const rho=Math.sqrt(Math.max(0,r*r-bottom*bottom)),H=Math.sqrt(top*top-bottom*bottom);
  const min=ground?r-bottom:top-r,max=ground?rho:rho+H,d=min+(max-min)*u;
  if(d<1e-12)return ground?-1:1;
  return Math.max(-1,Math.min(1,((ground?bottom*bottom:top*top)-r*r-d*d)/(2*r*d)));
}

const coordinates=/* glsl */ `
  const float PI_ATM=3.141592653589793;
  float groundRadius(){return minimumLookupRadius();}
  float rhoAt(float r){float g=groundRadius();return sqrt(max(0.0,(r-g)*(r+g)));}
  float atmH(){return rhoAt(atmosphereRadius);}
  float radiusAt(float u){float g=groundRadius(),h=atmH()*u;return sqrt(g*g+h*h);}
  float radialU(float r){return clamp(rhoAt(r)/max(1e-8,atmH()),0.0,1.0);}
  bool groundRay(float r,float mu){
    float g=groundRadius();
    return mu<0.0 && r*r*(1.0-mu*mu)<g*g;
  }
  float boundaryDistance(float r,float mu,bool ground){
    float b=ground?groundRadius():atmosphereRadius;
    return max(0.0,-r*mu+(ground?-1.0:1.0)*sqrt(max(0.0,b*b-r*r*(1.0-mu*mu))));
  }
  float viewU(float r,float mu,bool ground){
    float lo=ground?r-groundRadius():atmosphereRadius-r;
    float hi=rhoAt(r)+(ground?0.0:atmH());
    return clamp((boundaryDistance(r,mu,ground)-lo)/max(1e-8,hi-lo),0.0,1.0);
  }
  float viewAt(float r,float u,bool ground){
    float lo=ground?r-groundRadius():atmosphereRadius-r;
    float hi=rhoAt(r)+(ground?0.0:atmH());
    float d=mix(lo,hi,u),b=ground?groundRadius():atmosphereRadius;
    if(d<1e-8)return ground?-1.0:1.0;
    return clamp(((b-r)*(b+r)-d*d)/(2.0*r*d),-1.0,1.0);
  }
  // Concentrate solar-zenith resolution around the geometric horizon.
  float solarU(float r,float mu){
    float dip=rhoAt(r)/r,x=clamp(mu,-1.0,1.0)+dip;
    float q=x/(x<0.0?max(1e-6,1.0-dip):1.0+dip);
    return .5+.5*sign(q)*sqrt(clamp(abs(q),0.0,1.0));
  }
  float solarAt(float r,float u){
    float dip=rhoAt(r)/r,q=2.0*u-1.0;
    return clamp(q*abs(q)*(q<0.0?1.0-dip:1.0+dip)-dip,-1.0,1.0);
  }
  float rayleighPhase(float nu){return .1875*(1.0+nu*nu);}
  vec3 miePhase(float nu,vec3 g){
    vec3 d=max(vec3(1e-5),1.0+g*g-2.0*g*nu);
    return .25*(1.0-g*g)/(d*sqrt(d));
  }
  vec3 sourceWeight(vec3 tau,vec3 through){
    return mix(vec3(1.0)-tau*(.5-tau/6.0),(1.0-through)/max(tau,vec3(1e-6)),step(vec3(.001),tau));
  }
  vec3 encodeRadiance(vec3 v,bool encoded){
    v=max(vec3(0.0),v);
    return encoded?sqrt(v/(1.0+v)):v;
  }
  vec3 decodeRadiance(vec3 v,bool encoded){
    if(!encoded)return v;
    v*=v;return v/max(vec3(.003),1.0-v);
  }
  // grid = solar zenith count, scattering angle count, view zenith count
  // (two independent ground/top halves), radial count.
  // Normalize the physical coordinates once, even when sampling multiple
  // planes or atlases with different grid sizes.
  vec4 scatteringCoordinates(float r,float mu,float ms,float nu,bool ground){
    return vec4(solarU(r,ms),viewU(r,mu,ground),radialU(r),clamp(nu*.5+.5,0.0,1.0));
  }
  struct ScatteringFootprint {
    vec2 base;
    vec2 angle;
    vec2 radial;
    vec2 weight;
  };
  ScatteringFootprint scatteringFootprint(vec4 grid,vec4 u,bool ground){
    float halfView=grid.z*.5;
    float y=u.y*(halfView-1.0)+(ground?0.0:halfView)+.5;
    float x=u.x*(grid.x-1.0)+.5;
    float z=u.z*(grid.w-1.0),a=u.w*(grid.y-1.0);
    float z0=floor(z),z1=min(z0+1.0,grid.w-1.0),a0=floor(a),a1=min(a0+1.0,grid.y-1.0);
    return ScatteringFootprint(vec2(x,y),vec2(a0,a1),vec2(z0,z1),vec2(fract(a),fract(z)));
  }
  vec3 lookup4DPlane(sampler2D tex,vec4 grid,bool encoded,int component,int planes,ScatteringFootprint f){
    float planeWidth=grid.x*grid.y;
    vec2 dim=vec2(planeWidth*float(planes),grid.z*grid.w);
    float x=f.base.x+float(component)*planeWidth,y=f.base.y;
    vec3 p00=decodeRadiance(textureLod(tex,vec2(x+f.angle.x*grid.x,y+f.radial.x*grid.z)/dim,0.0).rgb,encoded);
    vec3 p01=decodeRadiance(textureLod(tex,vec2(x+f.angle.y*grid.x,y+f.radial.x*grid.z)/dim,0.0).rgb,encoded);
    vec3 p10=decodeRadiance(textureLod(tex,vec2(x+f.angle.x*grid.x,y+f.radial.y*grid.z)/dim,0.0).rgb,encoded);
    vec3 p11=decodeRadiance(textureLod(tex,vec2(x+f.angle.y*grid.x,y+f.radial.y*grid.z)/dim,0.0).rgb,encoded);
    return mix(mix(p00,p01,f.weight.x),mix(p10,p11,f.weight.x),f.weight.y);
  }
  vec3 lookup4D(sampler2D tex,vec4 grid,bool encoded,int component,int planes,
      float r,float mu,float ms,float nu,bool ground){
    return lookup4DPlane(tex,grid,encoded,component,planes,
      scatteringFootprint(grid,scatteringCoordinates(r,mu,ms,nu,ground),ground));
  }
  void decode4D(vec4 grid,out int component,out float r,out float mu,out float ms,out float nu,out bool ground){
    ivec2 p=ivec2(gl_FragCoord.xy);
    int sx=int(grid.x),nx=int(grid.y),my=int(grid.z),halfView=my/2;
    component=p.x/(sx*nx);
    int x=p.x%(sx*nx),y=p.y%my;
    r=radiusAt(float(p.y/my)/(grid.w-1.0));
    ground=y<halfView;
    mu=viewAt(r,float(y%halfView)/float(halfView-1),ground);
    ms=solarAt(r,float(x%sx)/(grid.x-1.0));
    nu=2.0*float(x/sx)/(grid.y-1.0)-1.0;
    float range=sqrt(max(0.0,(1.0-mu*mu)*(1.0-ms*ms)));
    nu=clamp(nu,mu*ms-range,mu*ms+range);
  }
  vec3 lookupIrradiance(sampler2D tex,vec2 grid,bool encoded,float r,float ms){
    vec2 uv=(vec2(solarU(r,ms),radialU(r))*(grid-1.0)+.5)/grid;
    return decodeRadiance(textureLod(tex,uv,0.0).rgb,encoded);
  }
`;

export const brunetonLookup=/* glsl */ `
  ${coordinates}
  uniform highp sampler2D scatteringAtlas;
  uniform highp sampler2D multipleScatteringAtlas;
  uniform highp sampler2D irradianceAtlas;
  uniform vec4 scatteringGrid;
  uniform vec4 multipleScatteringGrid;
  uniform vec2 irradianceGrid;
  uniform bool scatteringEncoded;
  uniform int scatteringShellCount;
  uniform float scatteringRadii[${maxScatteringShells+1}];
  struct CumulativeRadiance {vec3 gas;vec3 deck;};
  CumulativeRadiance cumulativeScattering(float r,float mu,float ms,float nu,bool ground,vec3 phaseM,float phaseR){
    #ifdef LOCAL_SOLID_TRANSPORT
      const int planes=2;
    #else
      int planes=gasGiant?3:2;
    #endif
    vec4 u=scatteringCoordinates(r,mu,ms,nu,ground);
    ScatteringFootprint single=scatteringFootprint(scatteringGrid,u,ground);
    ScatteringFootprint multiple=scatteringFootprint(multipleScatteringGrid,u,ground);
    vec3 gas=lookup4DPlane(scatteringAtlas,scatteringGrid,scatteringEncoded,0,planes,single)*phaseR
      +lookup4DPlane(scatteringAtlas,scatteringGrid,scatteringEncoded,1,planes,single)*phaseM
      +lookup4DPlane(multipleScatteringAtlas,multipleScatteringGrid,scatteringEncoded,0,1,multiple);
    #ifdef LOCAL_SOLID_TRANSPORT
      vec3 deck=vec3(0.0);
    #else
      vec3 deck=gasGiant?lookup4DPlane(scatteringAtlas,scatteringGrid,scatteringEncoded,2,planes,single):vec3(0.0);
    #endif
    return CumulativeRadiance(gas,deck);
  }
  vec3 diffuseIrradiance(float r,float ms){
    if(scatteringShellCount<=0)return vec3(0.0);
    return lookupIrradiance(irradianceAtlas,irradianceGrid,scatteringEncoded,r,ms);
  }
`;

type OpticalProfile = {
  atmosphereRadius: { value: number }; gasGiant: { value: boolean };
  scaleHeights: { value: Vector3 }; molecularCoefficient: { value: Vector3 };
  aerosolExtinction: { value: Vector3 }; absorptionCoefficient: { value: Vector3 };
  aerosolScattering: { value: Vector3 }; aerosolAsymmetry: { value: Vector3 };
  solarTransmissionTable: { value: Texture | null };
};
type Entry={single:WebGLRenderTarget;multiple:WebGLRenderTarget;irradiance:WebGLRenderTarget;
  grid:Vector4;multiGrid:Vector4;encoded:boolean;users:number};
const multiOrder=4;

// Full resolution is the production default. The isolated visual-review
// harness may use a coarser grid with identical transport equations/orders.
export type OpticalTableResolution = 'full' | 'review';
export function createBrunetonBaker(renderer:WebGLRenderer,resolution:OpticalTableResolution='full'){
  const review=resolution==='review',irradianceSize=review?12:32;
  const uniforms={
    atmosphereRadius:{value:1.01},gasGiant:{value:false},scaleHeights:{value:new Vector3(1,1,1)},
    molecularCoefficient:{value:new Vector3()},aerosolExtinction:{value:new Vector3()},absorptionCoefficient:{value:new Vector3()},
    aerosolScattering:{value:new Vector3()},aerosolAsymmetry:{value:new Vector3()},
    solarTransmissionTable:{value:null as Texture|null},singleMap:{value:null as Texture|null},
    previousMap:{value:null as Texture|null},densityMap:{value:null as Texture|null},
    previousIrradiance:{value:null as Texture|null},accumulatedMap:{value:null as Texture|null},
    deltaMap:{value:null as Texture|null},singleGrid:{value:new Vector4()},multiGrid:{value:new Vector4()},
    bakeGrid:{value:new Vector4()},encoded:{value:false},pass:{value:0},order:{value:2},
  };
  const camera=new OrthographicCamera(),scene=new Scene(),geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const material=new ShaderMaterial({
    uniforms,precision:'highp',depthTest:false,depthWrite:false,toneMapped:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader:/* glsl */ `
      ${solarOptics}
      ${coordinates}
      uniform vec3 aerosolScattering,aerosolAsymmetry;
      uniform highp sampler2D solarTransmissionTable,singleMap,previousMap,densityMap,previousIrradiance,accumulatedMap,deltaMap;
      uniform vec4 singleGrid,multiGrid,bakeGrid;
      uniform bool encoded;
      uniform int pass,order;
      const vec2 eSize=vec2(${irradianceSize}.0);
      float meanAlbedo(){return gasGiant?.5:.2;}
      vec3 sunAt(float r,float ms){
        if(blockedByDeck(r*r,r*ms))return vec3(0.0);
        float u=.5+.5*sign(ms)*sqrt(abs(ms));
        float v=sqrt(clamp((r-groundRadius())/max(1e-8,atmosphereRadius-groundRadius()),0.0,1.0));
        float visible=gasGiant?1.0:smoothstep(-.004,.004,ms+rhoAt(r)/r);
        return textureLod(solarTransmissionTable,(vec2(u,v)*(solarTableSize-1.0)+.5)/solarTableSize,0.0).rgb*visible;
      }
      vec3 extinctionAt(float r){return extinction(densities(r))+vec3(gasGiant?deckDensity(r):0.0);}
      vec3 intervalTransmission(float r,float mu,float d){
        vec3 tau=vec3(0.0);
        for(int i=0;i<12;i++){
          float t=(float(i)+.5)*d/12.0;
          tau+=extinctionAt(sqrt(max(1e-12,r*r+2.0*r*mu*t+t*t)));
        }
        return exp(-tau*(d/12.0));
      }
      vec3 priorRadiance(float r,float mu,float ms,float nu,bool ground,bool single){
        if(single){
          int planes=gasGiant?3:2;
          ScatteringFootprint footprint=scatteringFootprint(singleGrid,scatteringCoordinates(r,mu,ms,nu,ground),ground);
          vec3 v=lookup4DPlane(singleMap,singleGrid,encoded,0,planes,footprint)*rayleighPhase(nu)
             +lookup4DPlane(singleMap,singleGrid,encoded,1,planes,footprint)*miePhase(nu,aerosolAsymmetry);
          if(gasGiant)v+=meanAlbedo()*lookup4DPlane(singleMap,singleGrid,encoded,2,planes,footprint);
          return v;
        }
        return lookup4D(previousMap,multiGrid,encoded,0,1,r,mu,ms,nu,ground);
      }
      vec3 integrateRay(float r,float mu,float ms,float nu,bool ground,int component,bool higher){
        float distance=boundaryDistance(r,mu,ground);
        if(distance<=0.0)return vec3(0.0);
        // Split at the tangent, with quadratic nodes toward closest radius.
        float tangent=clamp(-r*mu,0.0,distance);
        vec3 L=vec3(0.0),T=vec3(1.0);
        int n=higher?16:32;
        for(int side=0;side<2;side++){
          float span=side==0?tangent:distance-tangent;
          if(span<=0.0)continue;
          // The order chooses 16 or 32 nodes; no fixed-ceiling expansion.
          for(int i=0;i<n;i++){
            float a=float(i)/float(n),b=float(i+1)/float(n);
            float t0=side==0?tangent-span*(1.0-a)*(1.0-a):tangent+span*a*a;
            float t1=side==0?tangent-span*(1.0-b)*(1.0-b):tangent+span*b*b;
            float t=.5*(t0+t1),ds=t1-t0;
            float rr=clamp(sqrt(max(1e-12,r*r+2.0*r*mu*t+t*t)),groundRadius(),atmosphereRadius);
            float mm=clamp((r*mu+t)/rr,-1.0,1.0),ss=clamp((r*ms+t*nu)/rr,-1.0,1.0);
            vec3 density=densities(rr),tau=extinctionAt(rr)*ds,through=exp(-tau),source;
            if(higher)source=lookup4D(densityMap,multiGrid,encoded,0,1,rr,mm,ss,nu,ground);
            else {
              vec3 beta=component==0?molecularCoefficient*density.x:(component==1?aerosolScattering*density.y:vec3(.25*deckDensity(rr)));
              source=beta*sunAt(rr,ss);
            }
            L+=T*source*ds*sourceWeight(tau,through);T*=through;
          }
        }
        return L;
      }
      // Bruneton order-n scattering density: integrate order-(n-1)
      // incident radiance over solid angle with the two phase functions.
      vec3 scatteringDensity(float r,float mu,float ms,float nu){
        float sx=sqrt(max(0.0,1.0-ms*ms)),vx=sx>1e-5?clamp((nu-mu*ms)/sx,-sqrt(max(0.0,1.0-mu*mu)),sqrt(max(0.0,1.0-mu*mu))):sqrt(max(0.0,1.0-mu*mu));
        vec3 s=vec3(sx,0.0,ms),v=vec3(vx,sqrt(max(0.0,1.0-mu*mu-vx*vx)),mu);
        vec3 density=densities(r),R=molecularCoefficient*density.x,M=aerosolScattering*density.y;
        float deck=gasGiant?meanAlbedo()*deckDensity(r)*.25:0.0;
        vec3 sum=vec3(0.0);
        // Midpoint solid-angle quadrature, normalized by pi because the
        // project's sunlight unit is white-Lambert reference radiance.
        for(int j=0;j<4;j++){
          float z=-1.0+2.0*(float(j)+.5)/4.0,a=sqrt(max(0.0,1.0-z*z));
          bool ground=groundRay(r,z);
          float d=ground?boundaryDistance(r,z,true):0.0;
          vec3 trans=ground?intervalTransmission(r,z,d):vec3(0.0);
          for(int k=0;k<8;k++){
            float phi=2.0*PI_ATM*(float(k)+.5+.5*float(j%2))/8.0;
            vec3 w=vec3(a*cos(phi),a*sin(phi),z);
            float sn=dot(s,w),vn=dot(v,w);
            vec3 incoming=priorRadiance(r,z,ms,sn,ground,order==2);
            if(ground){
              float gs=clamp((r*ms+d*sn)/groundRadius(),-1.0,1.0);
              vec3 E=order==2?max(0.0,gs)*sunAt(groundRadius(),gs):lookupIrradiance(previousIrradiance,eSize,encoded,groundRadius(),gs);
              incoming+=trans*meanAlbedo()*E;
            }
            sum+=incoming*(R*rayleighPhase(vn)+M*miePhase(vn,aerosolAsymmetry)+vec3(deck));
          }
        }
        return sum*(4.0/32.0);
      }
      vec3 irradiance(float r,float ms,bool single){
        vec3 sum=vec3(0.0);float sx=sqrt(max(0.0,1.0-ms*ms));
        for(int j=0;j<4;j++){
          float mu=(float(j)+.5)/4.0,a=sqrt(max(0.0,1.0-mu*mu));
          for(int k=0;k<8;k++){
            float nu=mu*ms+a*sx*cos(2.0*PI_ATM*(float(k)+.5)/8.0);
            sum+=priorRadiance(r,mu,ms,nu,false,single)*mu;
          }
        }
        return sum*(2.0/32.0);
      }
      void main(){
        vec3 value=vec3(0.0);
        if(pass==6){
          value=decodeRadiance(textureLod(deltaMap,gl_FragCoord.xy/vec2(multiGrid.x*multiGrid.y,multiGrid.z*multiGrid.w),0.0).rgb,encoded);
        }else if(pass==3){
          vec2 u=(gl_FragCoord.xy-.5)/(eSize-1.0);float r=radiusAt(u.y);
          value=irradiance(r,solarAt(r,u.x),order==1);
        }else if(pass==4||pass==5){
          vec2 dim=pass==4?vec2(multiGrid.x*multiGrid.y,multiGrid.z*multiGrid.w):eSize;
          vec2 uv=gl_FragCoord.xy/dim;
          value=decodeRadiance(textureLod(accumulatedMap,uv,0.0).rgb,encoded)+decodeRadiance(textureLod(deltaMap,uv,0.0).rgb,encoded);
        }else{
          int component;float r,mu,ms,nu;bool ground;
          decode4D(bakeGrid,component,r,mu,ms,nu,ground);
          if(pass==1)value=scatteringDensity(r,mu,ms,nu);
          else {
            // A single call site avoids duplicating the expensive integrator
            // when the driver inlines it for both scattering orders.
            bool higher=pass!=0;
            value=integrateRay(r,mu,ms,nu,ground,higher?0:component,higher);
          }
        }
        gl_FragColor=vec4(encodeRadiance(value,encoded),1.0);
      }
    `,
  });
  const mesh=new Mesh(geometry,material);mesh.frustumCulled=false;scene.add(mesh);
  const entries=new Map<string,Entry>();let idleLimit=1;
  function key(optics:OpticalProfile,_radii:readonly number[]){
    return JSON.stringify([optics.atmosphereRadius.value,optics.gasGiant.value,optics.scaleHeights.value.toArray(),
      optics.molecularCoefficient.value.toArray(),optics.aerosolExtinction.value.toArray(),optics.absorptionCoefficient.value.toArray(),
      optics.aerosolScattering.value.toArray(),optics.aerosolAsymmetry.value.toArray()]);
  }
  function disposeEntry(e:Entry){e.single.dispose();e.multiple.dispose();e.irradiance.dispose();}
  function trim(){
    const idle=[...entries].filter(([,e])=>e.users===0);
    while(idle.length>idleLimit){const [id,e]=idle.shift()!;disposeEntry(e);entries.delete(id);}
  }
  function bake(optics:OpticalProfile):Entry{
    const max=renderer.capabilities.maxTextureSize,planes=optics.gasGiant.value?3:2;
    const encoded=!(renderer.extensions.has('EXT_color_buffer_float')||renderer.extensions.has('EXT_color_buffer_half_float'));
    // Lower resolution for the smooth higher orders, not for the displayed framebuffer.
    const angle=review?4:12,view=review?16:48;
    const grid=new Vector4(Math.min(review?8:32,Math.floor(max/(angle*planes))),angle,view,Math.min(review?6:24,Math.floor(max/view)));
    const multiGrid=review?new Vector4(8,4,12,6):new Vector4(20,8,24,12);
    if(grid.x<2||grid.w<2)throw new Error('Insufficient atmosphere texture size');
    const targets:WebGLRenderTarget[]=[];
    const target=(w:number,h:number)=>{
      const t=new WebGLRenderTarget(w,h,{depthBuffer:false,stencilBuffer:false,minFilter:LinearFilter,magFilter:LinearFilter,
        generateMipmaps:false,...(encoded?{}:{type:HalfFloatType})});targets.push(t);return t;
    };
    const atlas=(g:Vector4,p=1)=>target(g.x*g.y*p,g.z*g.w);
    const eTarget=()=>target(irradianceSize,irradianceSize);
    const single=atlas(grid,planes),density=atlas(multiGrid),delta=[atlas(multiGrid),atlas(multiGrid)],
      sum=[atlas(multiGrid),atlas(multiGrid)],E=[eTarget(),eTarget()],esum=[eTarget(),eTarget()];
    const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
    function draw(t:WebGLRenderTarget,pass:number){
      uniforms.pass.value=pass;
      // WebGL feedback-loop validation applies even to a sampler in a
      // dynamically untaken branch. Unbind stale aliases before each draw.
      for(const name of ['solarTransmissionTable','singleMap','previousMap','densityMap','previousIrradiance','accumulatedMap','deltaMap'] as const)
        if(uniforms[name].value===t.texture)uniforms[name].value=null;
      renderer.setRenderTarget(t);renderer.render(scene,camera);
    }
    try{
      uniforms.atmosphereRadius.value=optics.atmosphereRadius.value;uniforms.gasGiant.value=optics.gasGiant.value;
      for(const name of ['scaleHeights','molecularCoefficient','aerosolExtinction','absorptionCoefficient','aerosolScattering','aerosolAsymmetry'] as const)
        uniforms[name].value.copy(optics[name].value);
      uniforms.solarTransmissionTable.value=optics.solarTransmissionTable.value;uniforms.encoded.value=encoded;
      uniforms.singleGrid.value.copy(grid);uniforms.multiGrid.value.copy(multiGrid);uniforms.bakeGrid.value.copy(grid);
      draw(single,0);uniforms.singleMap.value=single.texture;
      uniforms.order.value=1;draw(E[0],3);draw(esum[0],3);
      let ep=0,dp=0,sp=0,ei=0;
      uniforms.bakeGrid.value.copy(multiGrid);
      for(let order=2;order<=multiOrder;order++){
        uniforms.order.value=order;
        // E for order n-2 supplies the diffuse ground bounce for order n.
        uniforms.previousIrradiance.value=E[ep].texture;
        if(order>2)uniforms.previousMap.value=delta[dp].texture;
        draw(density,1);uniforms.densityMap.value=density.texture;
        const next=order===2?0:1-dp;
        draw(delta[next],2);dp=next;
        uniforms.accumulatedMap.value=order===2?delta[dp].texture:sum[sp].texture;uniforms.deltaMap.value=delta[dp].texture;
        draw(sum[1-sp],order===2?6:4);sp=1-sp;
        // Keep E_(n-1) for the next ground bounce, E_n for the
        // subsequent one. Never sample from the texture being written.
        if(order>2)ep=1-ep;
        uniforms.previousMap.value=delta[dp].texture;
        draw(E[1-ep],3);
        uniforms.accumulatedMap.value=esum[ei].texture;uniforms.deltaMap.value=E[1-ep].texture;
        draw(esum[1-ei],5);ei=1-ei;
      }
      const entry={single,multiple:sum[sp],irradiance:esum[ei],grid,multiGrid,encoded,users:0};
      for(const t of targets)if(t!==entry.single&&t!==entry.multiple&&t!==entry.irradiance)t.dispose();
      return entry;
    }catch(error){for(const t of targets)t.dispose();throw error;}
    finally{
      renderer.setRenderTarget(previous,face,level);
      for(const name of ['solarTransmissionTable','singleMap','previousMap','densityMap','previousIrradiance','accumulatedMap','deltaMap'] as const)uniforms[name].value=null;
    }
  }
  return {key,prepareShaders(){return renderer.compileAsync(scene,camera);},trimIdle(limit:number){idleLimit=Math.max(0,limit);trim();},
    acquire(optics:OpticalProfile,radii:readonly number[]){
      const id=key(optics,radii);let e=entries.get(id);if(!e){e=bake(optics);entries.set(id,e);}
      const acquired=e;acquired.users++;let released=false;
      return {texture:e.single.texture,multiple:e.multiple.texture,irradiance:e.irradiance.texture,grid:e.grid,multiGrid:e.multiGrid,
        irradianceSize,encoded:e.encoded,release(){if(released)return;released=true;if(entries.get(id)!==acquired)return;
          if(--acquired.users===0){entries.delete(id);entries.set(id,acquired);trim();}}};
    },
    dispose(){for(const e of entries.values())disposeEntry(e);entries.clear();geometry.dispose();material.dispose();}
  };
}
