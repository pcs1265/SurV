import type { Vec3 } from '../../space-scene';
import type { OpticalVolumeAtlas } from './optical-atlas';
import { validateLightingVolume,validateLightingDirection,type LightingVolume } from './lighting-volume';

export const volumeVertexSource=`#version 300 es
void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  gl_Position=vec4(p*2.0-1.0,0.0,1.0);
}`;
export const volumeTransportGLSL=`
uniform highp sampler2DArray uExtinction,uScattering,uRayleigh,uParticleMoment,uDirectVolume,uDiffuseVolume;
uniform highp sampler2D uRadii;
uniform ivec3 uSize,uLightSize;
uniform bool uCachedLight;
uniform float uTop;
uniform vec3 uSun,uIrradiance;
uniform int uViewSteps,uLightSteps,uMode;
const float volumePI=3.141592653589793;
const int MAX_VIEW=128,MAX_LIGHT=48;

float altitude(int k){return texelFetch(uRadii,ivec2(k,0),0).r;}
struct Address {ivec2 lo;ivec2 hi;int k0;int k1;vec3 t;};
Address addressFor(vec3 p,ivec3 size){
  float r=length(p),h=clamp((dot(p,p)-1.0)/(r+1.0),0.0,uTop);
  float lon=dot(p.xz,p.xz)>0.0?atan(p.z,p.x):0.0;
  float x=fract(lon/(2.0*volumePI)+1.0)*float(size.x);
  float y=(asin(clamp(p.y/r,-1.0,1.0))/volumePI+0.5)*float(size.y-1);
  ivec2 lo=ivec2(min(int(floor(x)),size.x-1),clamp(int(floor(y)),0,size.y-1));
  ivec2 hi=ivec2((lo.x+1)%size.x,min(lo.y+1,size.y-1));
  int a=0,b=size.z-1;
  for(int j=0;j<10;j++){
    if(b-a<=1)break;
    int m=(a+b)/2;
    if(altitude(m)<=h)a=m;else b=m;
  }
  float t=clamp((h-altitude(a))/(altitude(b)-altitude(a)),0.0,1.0);
  return Address(lo,hi,a,b,vec3(fract(x),fract(y),t));
}
Address addressOf(vec3 p){return addressFor(p,uSize);}
vec4 angularSample4(sampler2DArray tex,Address a,int k){
  #ifdef SURV_VOLUME_LINEAR_OPTICAL
    vec2 uv=(vec2(a.lo)+a.t.xy+.5)/vec2(textureSize(tex,0).xy);
    return textureLod(tex,vec3(uv,float(k)),0.0);
  #else
  vec4 p=texelFetch(tex,ivec3(a.lo,k),0);
  vec4 q=texelFetch(tex,ivec3(a.hi.x,a.lo.y,k),0);
  vec4 r=texelFetch(tex,ivec3(a.lo.x,a.hi.y,k),0);
  vec4 s=texelFetch(tex,ivec3(a.hi,k),0);
  return mix(mix(p,q,a.t.x),mix(r,s,a.t.x),a.t.y);
  #endif
}
vec3 field(sampler2DArray tex,Address a){
  return mix(angularSample4(tex,a,a.k0),angularSample4(tex,a,a.k1),a.t.z).rgb;
}
#ifdef SURV_VOLUME_DENSITY_DETAIL
uniform highp sampler2D uSceneCloudDetail;
float cloudDensityFactor(Address a){
  vec2 angular=(vec2(a.lo)+a.t.xy)/vec2(float(uSize.x),float(uSize.y-1));
  ivec2 size=textureSize(uSceneCloudDetail,0);
  vec2 xy=angular*vec2(float(size.x),float(size.y-1));
  #ifdef SURV_VOLUME_LINEAR_OPTICAL
    return max(0.0,textureLod(uSceneCloudDetail,(xy+.5)/vec2(size),0.0).r);
  #else
    // R32F need not be filterable in WebGL2. Match the CPU sampler,
    // including the cyclic longitude and the duplicated pole endpoints.
    ivec2 lo=ivec2(floor(xy));
    lo.x%=size.x;
    ivec2 hi=ivec2((lo.x+1)%size.x,min(lo.y+1,size.y-1));
    vec2 f=fract(xy);
    float bottom=mix(texelFetch(uSceneCloudDetail,lo,0).r,texelFetch(uSceneCloudDetail,ivec2(hi.x,lo.y),0).r,f.x);
    float top=mix(texelFetch(uSceneCloudDetail,ivec2(lo.x,hi.y),0).r,texelFetch(uSceneCloudDetail,hi,0).r,f.x);
    return max(0.0,mix(bottom,top,f.y));
  #endif
}
#endif
#ifdef SURV_VOLUME_COLUMN_CLOSURE
uniform highp sampler2DArray uSceneColumns;
uniform float uSceneMeanCloudHeight;
const float cloudForwardFraction=.5625; // delta-Eddington f=g² for g=.75
vec4 verticalColumn(Address a){
  return mix(angularSample4(uSceneColumns,a,a.k0),angularSample4(uSceneColumns,a,a.k1),a.t.z);
}
float columnWeight(vec3 p,vec3 sun){
  return (1.0-smoothstep(.025,.06,uTop))*smoothstep(.12,.35,dot(normalize(p),sun));
}
vec3 columnDirect(vec3 p,vec3 sun,Address a){
  vec4 col=verticalColumn(a);
  float cloud=col.a*cloudDensityFactor(a)*(1.0-cloudForwardFraction);
  return exp(-(col.rgb+cloud)/max(.12,dot(normalize(p),sun)));
}
vec3 columnDiffuse(vec3 p,vec3 sun,Address a,float density,float total){
  vec4 col=verticalColumn(a);
  float T=max(0.0,total*(1.0-cloudForwardFraction));
  float t=clamp(col.a*density*(1.0-cloudForwardFraction),0.0,T);
  float mu=max(.12,dot(normalize(p),sun)),m=.57735026919,b=.5/m;
  float loss=1.0-exp(-T/mu),local=1.0-exp(-t/mu);
  float q=mu*(1.0-(.5-b*mu)*loss)/(1.0+b*T);
  float down=max(0.0,-b*q*t+(b*mu*mu+.5*mu)*local);
  float up=max(0.0,down-q+mu*exp(-t/mu));
  // Black-boundary conservative cloud solution; gas is treated as a
  // lossy overlying screen. No surface reflection or converged 3D claim.
  return vec3((down+up)/(4.0*volumePI*m))*exp(-col.rgb/max(.12,mu));
}
#endif
struct VolumeOptics {vec3 beta;vec3 scattering;vec3 molecular;vec3 moment;};
VolumeOptics volumeOptics(Address a){
  vec3 beta=field(uExtinction,a),scatter=field(uScattering,a);
  vec3 molecular=clamp(field(uRayleigh,a),vec3(0.0),scatter),moment=field(uParticleMoment,a);
  #ifdef SURV_VOLUME_DENSITY_DETAIL
    // The current condensate populations are conservative scatterers.
    // Keep gaseous absorption and Rayleigh scattering unchanged.
    vec3 particles=max(vec3(0.0),scatter-molecular);
    if(!any(greaterThan(particles,vec3(0.0))))return VolumeOptics(beta,scatter,molecular,moment);
    float factor=cloudDensityFactor(a);
    beta=max(vec3(0.0),beta+(factor-1.0)*particles);
    scatter=molecular+factor*particles;moment*=factor;
    #ifdef SURV_VOLUME_COLUMN_CLOSURE
      float removed=cloudForwardFraction;
      beta-=removed*factor*particles;
      scatter-=removed*factor*particles;
      moment-=removed*factor*particles;
    #endif
  #endif
  return VolumeOptics(beta,scatter,molecular,moment);
}
vec3 volumeExtinction(Address a){
  #ifdef SURV_VOLUME_DENSITY_DETAIL
    vec3 particles=max(vec3(0.0),field(uScattering,a)-field(uRayleigh,a));
    if(!any(greaterThan(particles,vec3(0.0))))return field(uExtinction,a);
    float factor=cloudDensityFactor(a);
    #ifdef SURV_VOLUME_COLUMN_CLOSURE
      factor*=1.0-cloudForwardFraction;
    #endif
    return max(vec3(0.0),field(uExtinction,a)+(factor-1.0)*particles);
  #else
    return field(uExtinction,a);
  #endif
}
// Intersections relative to the closest point, avoiding subtraction of
// large nearly equal quadratic roots. Distances use reference-radius units.
bool clipRay(vec3 origin,vec3 dir,out float start,out float end,out float closest,out bool ground){
  closest=-dot(origin,dir);
  vec3 perpendicular=origin+closest*dir;
  float b=length(perpendicular),outer=1.0+uTop;
  ground=false;
  if(b>=outer||length(origin)<1.0-2e-7)return false;
  float halfChord=sqrt(max(0.0,(outer-b)*(outer+b)));
  start=max(0.0,closest-halfChord);
  end=closest+halfChord;
  if(b<1.0){
    float hit=closest-sqrt(max(0.0,(1.0-b)*(1.0+b)));
    if(hit>=start-2e-7){end=min(end,max(start,hit));ground=true;}
  }
  return end>start||ground;
}
// Quadratic distance distribution clusters samples towards the ray's
// minimum radius, where hydrostatic density usually changes most rapidly.
float sampleBoundary(float a,float b,float pivot,float u){
  if(b<=pivot)return b-(b-a)*(1.0-u)*(1.0-u);
  return a+(b-a)*u*u;
}
vec3 lightInterval(vec3 origin,vec3 dir,float a,float b,float pivot){
  vec3 tau=vec3(0.0);
  if(b<=a)return tau;
  for(int i=0;i<MAX_LIGHT;i++){
    if(i>=uLightSteps)break;
    float l=sampleBoundary(a,b,pivot,float(i)/float(uLightSteps));
    float h=sampleBoundary(a,b,pivot,float(i+1)/float(uLightSteps));
    vec3 p=origin+dir*(0.5*(l+h));
    tau+=volumeExtinction(addressOf(p))*(h-l);
    if(min(tau.r,min(tau.g,tau.b))>14.0)break;
  }
  return tau;
}
vec3 directLightFor(vec3 p,vec3 sun,bool cached){
  float a,b,pivot;bool ground;
  if(!clipRay(p,sun,a,b,pivot,ground))return vec3(1.0);
  if(ground)return vec3(0.0);
  if(cached)return clamp(field(uDirectVolume,addressFor(p,uLightSize)),vec3(0.0),vec3(1.0));
  float split=clamp(pivot,a,b);
  return exp(-lightInterval(p,sun,a,split,pivot)-lightInterval(p,sun,split,b,pivot));
}
vec3 directLight(vec3 p){return directLightFor(p,uSun,uCachedLight);}
// Put the terminator on a complete row of both lighting grids. Signed
// quadratic spacing concentrates samples at twilight without increasing
// the number of angular rays. Optical data remains in body coordinates.
uniform mat3 uSolarFrame[2];
vec3 solarGridNormal(int x,int y,ivec3 size,int source){
  float t=2.0*float(y)/float(size.y-1)-1.0;
  float lat=t*abs(t)*(.5*volumePI);
  float lon=float(x)*(2.0*volumePI)/float(size.x);
  float c=(y==0||y==size.y-1)?0.0:cos(lat);
  return uSolarFrame[source]*vec3(c*cos(lon),sin(lat),c*sin(lon));
}
#ifdef SURV_VOLUME_SCENE_CACHE
uniform highp sampler2D uSceneDirect;
vec3 packedSceneLayer(sampler2D tex,ivec3 size,Address a,int layer,int source){
  int offset=(source*size.z+layer)*size.y;
  #ifdef SURV_VOLUME_LINEAR_PACKED
    vec2 uv=(vec2(a.lo)+a.t.xy+vec2(.5,float(offset)+.5))/vec2(textureSize(tex,0));
    return textureLod(tex,uv,0.0).rgb;
  #else
  vec3 p=texelFetch(tex,ivec2(a.lo.x,a.lo.y+offset),0).rgb;
  vec3 q=texelFetch(tex,ivec2(a.hi.x,a.lo.y+offset),0).rgb;
  vec3 r=texelFetch(tex,ivec2(a.lo.x,a.hi.y+offset),0).rgb;
  vec3 s=texelFetch(tex,ivec2(a.hi.x,a.hi.y+offset),0).rgb;
  return mix(mix(p,q,a.t.x),mix(r,s,a.t.x),a.t.y);
  #endif
}
vec2 solarCoordinates(vec3 p,int source){
  vec3 n=transpose(uSolarFrame[source])*normalize(p);
  float lon=dot(n.xz,n.xz)>0.0?atan(n.z,n.x):0.0;
  float t=asin(clamp(n.y,-1.0,1.0))*(2.0/volumePI);
  return vec2(fract(lon/(2.0*volumePI)+1.0),.5+.5*sign(t)*sqrt(abs(t)));
}
Address remapSceneAddress(Address a,ivec3 size,vec2 solar){
  vec2 xy=solar*vec2(float(size.x),float(size.y-1));
  xy.y=clamp(xy.y,0.0,float(size.y-1));
  ivec2 lo=ivec2(min(int(floor(xy.x)),size.x-1),int(floor(xy.y)));
  ivec2 hi=ivec2((lo.x+1)%size.x,min(lo.y+1,size.y-1));
  return Address(lo,hi,a.k0,a.k1,vec3(fract(xy),a.t.z));
}
vec3 packedSceneField(sampler2D tex,ivec3 size,Address opticalAddress,int source,vec2 solar){
  Address a=remapSceneAddress(opticalAddress,size,solar);
  return mix(packedSceneLayer(tex,size,a,a.k0,source),packedSceneLayer(tex,size,a,a.k1,source),a.t.z);
}
vec3 sceneDirectLightAddress(vec3 p,vec3 sun,int source,Address a,vec2 solar){
  float along=dot(p,sun);
  if(along<0.0&&dot(p,p)-along*along<1.0)return vec3(0.0);
  #ifdef SURV_VOLUME_COLUMN_CLOSURE
    float weight=columnWeight(p,sun);
    if(weight>=1.0)return columnDirect(p,sun,a);
  #endif
  vec3 direct=clamp(packedSceneField(uSceneDirect,uLightSize,a,source,solar),vec3(0.0),vec3(1.0));
  #ifdef SURV_VOLUME_COLUMN_CLOSURE
    if(weight>0.0)direct=mix(direct,columnDirect(p,sun,a),weight);
  #endif
  return direct;
}
vec3 sceneDirectLight(vec3 p,vec3 sun,int source){
  return sceneDirectLightAddress(p,sun,source,addressOf(p),solarCoordinates(p,source));
}
#endif
vec3 decodeVolumeMean(vec3 value){
  vec3 encoded=clamp(value,vec3(0.0),vec3(.9999));return encoded/(1.0-encoded);
}
#ifdef SURV_VOLUME_SCENE_DIFFUSE
uniform highp sampler2D uSceneDiffuse;
uniform ivec3 uSceneDiffuseSize;
vec3 sceneDiffuseMeanAddress(Address a,int source,vec2 solar){
  return decodeVolumeMean(packedSceneField(uSceneDiffuse,uSceneDiffuseSize,a,source,solar));
}
vec3 sceneDiffuseMean(vec3 p,int source){return sceneDiffuseMeanAddress(addressOf(p),source,solarCoordinates(p,source));}
#endif
vec3 directionalScatterFrom(VolumeOptics m,float mu){
  vec3 molecular=m.molecular;
  vec3 particles=max(vec3(0.0),m.scattering-molecular);
  vec3 g=clamp(m.moment/max(particles,vec3(1e-30)),vec3(-0.95),vec3(0.95));
  vec3 hg=(1.0-g*g)/(4.0*volumePI*pow(max(vec3(1e-6),1.0+g*g-2.0*g*mu),vec3(1.5)));
  return molecular*(3.0*(1.0+mu*mu)/(16.0*volumePI))+particles*hg;
}
vec3 directionalScatter(Address a,float mu){return directionalScatterFrom(volumeOptics(a),mu);}
#ifdef SURV_VOLUME_COLUMN_CLOSURE
// Native-resolution oblique column reconstruction. Integrate the same
// conservative delta-scaled cloud optical field in optical-depth space;
// use the full curved-ray atlas near the limb and the terminator.
void thinColumnTransport(vec3 p,vec3 viewOut,vec3 sun,out vec3 tr,out vec3 radiance){
  Address a=addressOf(p);a.k0=0;a.k1=0;a.t.z=0.0;
  vec4 col=verticalColumn(a);
  float mu=max(.12,dot(normalize(p),sun)),mv=max(.12,dot(normalize(p),viewOut));
  float cloud=col.a*cloudDensityFactor(a)*(1.0-cloudForwardFraction);
  vec3 beta=col.rgb+cloud;
  tr=exp(-beta/mv);
  float cosine=clamp(dot(-viewOut,sun),-1.0,1.0);
  float g=(.75-cloudForwardFraction)/(1.0-cloudForwardFraction);
  float phase=(1.0-g*g)/(4.0*volumePI*pow(max(1e-6,1.0+g*g-2.0*g*cosine),1.5));
  // Molecular scattering-to-extinction ratio from the actual local gas
  // profile. Gas and cloud are uniformly mixed only for this thin closure.
  vec3 gasScatter=field(uRayleigh,a);
  vec3 gasBeta=max(vec3(1e-9),field(uExtinction,a)-max(vec3(0.0),field(uScattering,a)-gasScatter));
  vec3 molecular=col.rgb*clamp(gasScatter/gasBeta,vec3(0.0),vec3(1.0));
  float rayleighPhase=3.0*(1.0+cosine*cosine)/(16.0*volumePI);
  vec3 source=molecular*rayleighPhase+cloud*phase;
  vec3 denom=beta*(1.0/mv+1.0/mu);
  radiance=source/mv*(1.0-exp(-denom))/max(denom,vec3(1e-8));
  // Integrate the diffuse slab mean at four equal optical-depth
  // transmission intervals. This is stable even for very thick clouds.
  float m=.57735026919,b=.5/m;
  float loss=1.0-exp(-cloud/mu),q=mu*(1.0-(.5-b*mu)*loss)/(1.0+b*cloud);
  vec3 diffuse=vec3(0.0);
  for(int i=0;i<4;i++){
    // Integrate in exp(-tau/mu_view), not geometrical height.
    float t=(float(i)+.5)*.25;
    vec3 e=mix(vec3(1.0),tr,t);
    vec3 fraction=clamp(-log(max(e,vec3(1e-20)))*mv/max(beta,vec3(1e-8)),vec3(0.0),vec3(1.0));
    vec3 depth=cloud*fraction;
    vec3 down=max(vec3(0.0),-b*q*depth+(b*mu*mu+.5*mu)*(1.0-exp(-depth/mu)));
    vec3 up=max(vec3(0.0),down-q+mu*exp(-depth/mu));
    vec3 mean=(down+up)/(4.0*volumePI*m)*exp(-col.rgb*fraction/mu);
    diffuse+=mean*.25;
  }
  radiance+=diffuse*(1.0-tr)*(molecular+cloud)/max(beta,vec3(1e-8));
}
#endif

void viewIntervalFor(vec3 origin,vec3 dir,float a,float b,float pivot,vec3 sun,vec3 irradiance,bool cached,int sourceIndex,inout vec3 tr,inout vec3 L){
  if(b<=a)return;
  for(int i=0;i<MAX_VIEW;i++){
    if(i>=uViewSteps)break;
    float l=sampleBoundary(a,b,pivot,float(i)/float(uViewSteps));
    float h=sampleBoundary(a,b,pivot,float(i+1)/float(uViewSteps));
    float ds=h-l;
    vec3 p=origin+dir*(0.5*(l+h));
    Address addr=addressOf(p);
    VolumeOptics m=volumeOptics(addr);
    if(!any(greaterThan(m.beta,vec3(0.0))))continue;
    vec3 tau=m.beta*ds;
    vec3 through=exp(-tau);
    // Stable thin-segment evaluation of (1-exp(-tau))/tau.
    vec3 w=mix((1.0-through)/max(tau,vec3(1e-20)),1.0-0.5*tau,lessThan(tau,vec3(1e-3)));
    if(uMode!=1){
      vec3 localScatter=m.scattering;
      vec3 scatter=directionalScatterFrom(m,clamp(dot(dir,sun),-1.0,1.0));
      vec3 source=vec3(0.0);
      if(max(scatter.r,max(scatter.g,scatter.b))>0.0){
        #ifdef SURV_VOLUME_SCENE_CACHE
          vec2 solar=solarCoordinates(p,sourceIndex);
          source=scatter*sceneDirectLightAddress(p,sun,sourceIndex,addr,solar);
          #ifdef SURV_VOLUME_SCENE_DIFFUSE
            vec3 mean=sceneDiffuseMeanAddress(addr,sourceIndex,solar);
            #ifdef SURV_VOLUME_COLUMN_CLOSURE
              float weight=columnWeight(p,sun);
              if(weight>0.0){
                float density=cloudDensityFactor(addr);
                float total=angularSample4(uSceneColumns,addr,0).a*density;
                if(total>.2)mean=mix(mean,columnDiffuse(p,sun,addr,density,total),weight*smoothstep(.2,2.0,total));
              }
            #endif
            source+=localScatter*mean;
          #endif
        #else
          source=scatter*directLightFor(p,sun,cached);
        #endif
        if(cached)source+=field(uDiffuseVolume,addressFor(p,uLightSize));
      }
      L+=tr*source*irradiance*w*ds;
    }
    tr*=through;
    if(max(tr.r,max(tr.g,tr.b))<1e-5)break;
  }
}
void viewInterval(vec3 origin,vec3 dir,float a,float b,float pivot,inout vec3 tr,inout vec3 L){
  viewIntervalFor(origin,dir,a,b,pivot,uSun,uIrradiance,uCachedLight,0,tr,L);
}
`;
// Bake stellar transmission once per volume texel, not per view sample.
// Rows pack latitude, radial layer, and the independent stellar source.
export const volumeSceneLightBakeGLSL=`
${volumeTransportGLSL}
uniform vec3 uSceneSun[2];
uniform int uSceneSunCount;
out vec4 volumeLightOut;
void main(){
  int x=int(gl_FragCoord.x),row=int(gl_FragCoord.y);
  int source=row/(uLightSize.y*uLightSize.z);
  int k=(row/uLightSize.y)%uLightSize.z,y=row%uLightSize.y;
  if(source>=uSceneSunCount){volumeLightOut=vec4(0.0);return;}
  vec3 p=(1.0+altitude(k))*solarGridNormal(x,y,uLightSize,source);
  volumeLightOut=vec4(directLightFor(p,uSceneSun[source],false),1.0);
}
`;
// One additional scattering order. Integrate first-order radiance over
// eight equal-weight cube-corner directions; mean intensity is then used
// as the isotropic second-order source. Not a converged cloud solution.
export const volumeSceneDiffuseBakeGLSL=`
#define SURV_VOLUME_SCENE_CACHE 1
${volumeTransportGLSL}
uniform vec3 uSceneSun[2];
uniform int uSceneSunCount;
uniform ivec3 uSceneDiffuseSize;
uniform highp sampler2D uSceneDiffuseBase,uSceneDiffusePrevious;
uniform bool uSceneDiffuseHigherOrder;
out vec4 volumeDiffuseOut;
void diffuseInterval(vec3 origin,vec3 dir,vec3 sun,int source,float a,float b,float pivot,inout vec3 tr,inout vec3 L){
  if(b<=a)return;
  for(int i=0;i<4;i++){
    float l=sampleBoundary(a,b,pivot,float(i)*.25),h=sampleBoundary(a,b,pivot,float(i+1)*.25);
    float ds=h-l;
    vec3 p=origin+dir*(.5*(l+h));
    Address addr=addressOf(p);
    VolumeOptics m=volumeOptics(addr);
    if(!any(greaterThan(m.beta,vec3(0.0))))continue;
    vec3 tau=m.beta*ds,through=exp(-tau);
    vec3 w=mix((1.0-through)/max(tau,vec3(1e-20)),1.0-.5*tau,lessThan(tau,vec3(1e-3)));
    vec3 sourceRadiance;
    if(uSceneDiffuseHigherOrder){
      sourceRadiance=m.scattering*decodeVolumeMean(packedSceneField(uSceneDiffusePrevious,uSceneDiffuseSize,addr,source,solarCoordinates(p,source)));
    }else{
      sourceRadiance=directionalScatterFrom(m,clamp(dot(dir,sun),-1.0,1.0))*sceneDirectLightAddress(p,sun,source,addr,solarCoordinates(p,source));
    }
    L+=tr*sourceRadiance*w*ds;tr*=through;
    if(max(tr.r,max(tr.g,tr.b))<1e-5)break;
  }
}
void main(){
  int x=int(gl_FragCoord.x),row=int(gl_FragCoord.y);
  int source=row/(uSceneDiffuseSize.y*uSceneDiffuseSize.z);
  int k=(row/uSceneDiffuseSize.y)%uSceneDiffuseSize.z,y=row%uSceneDiffuseSize.y;
  if(source>=uSceneSunCount){volumeDiffuseOut=vec4(0.0);return;}
  vec3 n=solarGridNormal(x,y,uSceneDiffuseSize,source);
  // Small positive offset at the solid boundary prevents a numerical
  // self-hit, while downward rays still terminate at the lower boundary.
  float h=clamp(altitude(k),min(uTop*.001,2e-7),uTop);
  vec3 p=(1.0+h)*n,sun=uSceneSun[source],mean=vec3(0.0);
  for(int i=0;i<8;i++){
    vec3 dir=vec3((i&1)==0?-1.0:1.0,(i&2)==0?-1.0:1.0,(i&4)==0?-1.0:1.0)*.57735026919;
    float a,b,pivot;bool ground;
    if(!clipRay(p,dir,a,b,pivot,ground))continue;
    float split=clamp(pivot,a,b);
    vec3 tr=vec3(1.0),L=vec3(0.0);
    diffuseInterval(p,dir,sun,source,a,split,pivot,tr,L);
    diffuseInterval(p,dir,sun,source,split,b,pivot,tr,L);
    mean+=L*.125;
  }
  // Fixed-point iteration J = J_direct + K[J_previous]. Each additional
  // pass adds one scattering order; no direct-light integration is repeated.
  if(uSceneDiffuseHigherOrder)mean+=decodeVolumeMean(texelFetch(uSceneDiffuseBase,ivec2(x,row),0).rgb);
  // Bounded rational encoding also works in RGBA8 fallback targets.
  volumeDiffuseOut=vec4(mean/(1.0+mean),1.0);
}
`;
export const volumeFragmentSource=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
precision highp sampler2D;
${volumeTransportGLSL}
uniform float uFov,uAspect;
uniform vec2 uViewport;
uniform vec3 uOrigin,uForward,uRight,uUp,uSurfaceAlbedo;
#ifdef SURV_VOLUME_HDR
uniform float uRadianceScale;
#endif
#ifdef SURV_VOLUME_TERRAIN
uniform samplerCube uSurfaceCube;
vec3 decodeAlbedo(vec3 x){return mix(pow((x+0.055)/1.055,vec3(2.4)),x/12.92,lessThanEqual(x,vec3(0.04045)));}
#endif
out vec4 fragColor;
void main(){
  vec2 uv=gl_FragCoord.xy/uViewport*2.0-1.0;
  vec3 dir=normalize(uForward+uFov*(uv.x*uAspect*uRight+uv.y*uUp));
  float a,b,pivot;bool ground;
  vec3 tr=vec3(1.0),L=vec3(0.0);
  if(clipRay(uOrigin,dir,a,b,pivot,ground)){
    float split=clamp(pivot,a,b);
    viewInterval(uOrigin,dir,a,split,pivot,tr,L);
    viewInterval(uOrigin,dir,split,b,pivot,tr,L);
    if(ground&&uMode==0){
      vec3 n=normalize(uOrigin+dir*b);
      float cosine=max(0.0,dot(n,uSun));
      vec3 albedo=uSurfaceAlbedo;
      #ifdef SURV_VOLUME_TERRAIN
      albedo=decodeAlbedo(textureLod(uSurfaceCube,vec3(n.z,-n.y,n.x),0.0).rgb);
      #endif
      if(cosine>0.0)L+=tr*albedo*uIrradiance*cosine*directLight(n*(1.0+min(uTop*.01,2e-6)))/volumePI;
    }
  }
  if(uMode==1)fragColor=vec4(tr,1.0);
  else if(uMode==2)fragColor=vec4(L,1.0);
  #ifdef SURV_VOLUME_HDR
  else fragColor=vec4(L*uRadianceScale,1.0);
  #else
  else fragColor=vec4(pow(1.0-exp(-max(L,vec3(0.0))),vec3(1.0/2.2)),1.0);
  #endif
}
`;
export interface VolumeView {
  // All distances in units of the atlas reference radius, body-fixed.
  origin:Vec3;
  target:Vec3;
  up?:Vec3;
  verticalFovDegrees:number;
  sunDirection:Vec3;
  irradiance?:Vec3;
  surfaceAlbedo?:Vec3;
  viewSteps?:number;
  lightSteps?:number;
  mode?:'display'|'transmission'|'radiance';
}
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function unit(v:Vec3):Vec3{
  const l=Math.hypot(...v);
  if(!Number.isFinite(l)||l<=0)throw new RangeError('Invalid camera/light vector');
  return [v[0]/l,v[1]/l,v[2]/l];
}
export function createVolumeRenderer(gl:WebGL2RenderingContext,atlas:OpticalVolumeAtlas,lighting?:LightingVolume){
  if(lighting)validateLightingVolume(atlas,lighting);
  const top=atlas.radii[atlas.depth-1];
  if(!(top>=2e-6)||!Number.isFinite(top))throw new RangeError('Atmosphere outside review GPU precision');
  if(atlas.depth>gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)||
    Math.max(atlas.width,atlas.height,atlas.depth,lighting?.width??0,lighting?.height??0)>gl.getParameter(gl.MAX_TEXTURE_SIZE))
    throw new RangeError('Optical atlas exceeds WebGL2 limits');
  const program=gl.createProgram();
  if(!program)throw new Error('Cannot allocate volume program');
  const shaders:WebGLShader[]=[],textures:WebGLTexture[]=[];
  let vao:WebGLVertexArrayObject|null=null,disposed=false;
  function dispose(){
    if(disposed)return;
    disposed=true;
    for(const t of textures)gl.deleteTexture(t);
    for(const s of shaders)gl.deleteShader(s);
    if(vao)gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
  }
  try{
    const fragment=atlas.cloudDetail?volumeFragmentSource.replace('#version 300 es','#version 300 es\n#define SURV_VOLUME_DENSITY_DETAIL 1'):volumeFragmentSource;
    for(const [type,source] of [[gl.VERTEX_SHADER,volumeVertexSource],[gl.FRAGMENT_SHADER,fragment]] as const){
      const shader=gl.createShader(type);
      if(!shader)throw new Error('Cannot allocate volume shader');
      shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader)??'Volume shader compile failed');
      gl.attachShader(program,shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program)??'Volume program link failed');
    vao=gl.createVertexArray();
    if(!vao)throw new Error('Cannot allocate volume VAO');
    const loc=(name:string)=>gl.getUniformLocation(program,name);
    function texture(unitIndex:number,target:number){
      const t=gl.createTexture();if(!t)throw new Error('Cannot allocate optical texture');
      textures.push(t);gl.activeTexture(gl.TEXTURE0+unitIndex);gl.bindTexture(target,t);
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texParameteri(target,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(target,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      if(target===gl.TEXTURE_2D_ARRAY)gl.texParameteri(target,gl.TEXTURE_WRAP_R,gl.CLAMP_TO_EDGE);
      return t;
    }
    for(const [i,data] of [atlas.extinction,atlas.scattering,atlas.rayleighScattering,atlas.particleMoment].entries()){
      texture(i,gl.TEXTURE_2D_ARRAY);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA32F,atlas.width,atlas.height,atlas.depth,0,gl.RGBA,gl.FLOAT,data);
    }
    texture(4,gl.TEXTURE_2D);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,atlas.depth,1,0,gl.RED,gl.FLOAT,atlas.radii);
    if(lighting)for(const [i,data] of [lighting.direct,lighting.diffuseSource].entries()){
      texture(5+i,gl.TEXTURE_2D_ARRAY);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA32F,lighting.width,lighting.height,lighting.depth,0,gl.RGBA,gl.FLOAT,data);
    }
    const detailUnit=atlas.cloudDetail?(lighting?7:5):-1;
    if(atlas.cloudDetail){
      texture(detailUnit,gl.TEXTURE_2D);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,atlas.cloudDetail.width,atlas.cloudDetail.height,0,gl.RED,gl.FLOAT,atlas.cloudDetail.data);
    }
    const error=gl.getError();if(error!==gl.NO_ERROR)throw new Error('Optical texture upload error '+error);
    gl.useProgram(program);
    gl.uniform1i(loc('uExtinction'),0);gl.uniform1i(loc('uScattering'),1);gl.uniform1i(loc('uRayleigh'),2);gl.uniform1i(loc('uParticleMoment'),3);gl.uniform1i(loc('uRadii'),4);
    gl.uniform1i(loc('uDirectVolume'),lighting?5:0);gl.uniform1i(loc('uDiffuseVolume'),lighting?6:0);
    gl.uniform1i(loc('uCachedLight'),lighting?1:0);
    if(detailUnit>=0)gl.uniform1i(loc('uSceneCloudDetail'),detailUnit);
    gl.uniform3i(loc('uLightSize'),lighting?.width??atlas.width,lighting?.height??atlas.height,atlas.depth);
    gl.uniform3i(loc('uSize'),atlas.width,atlas.height,atlas.depth);gl.uniform1f(loc('uTop'),top);
    const vector=(name:string,v:Vec3)=>gl.uniform3f(loc(name),v[0],v[1],v[2]);
    const stepCount=(v:number,max:number)=>{
      if(!Number.isInteger(v)||v<1||v>max)throw new RangeError('Invalid volume sample count');return v;
    };
    return {
      // Experimental standalone context; not a Three.js state-cache client.
      render(view:VolumeView){
        if(disposed)throw new Error('Volume renderer disposed');
        if(!view.origin.every(Number.isFinite)||Math.hypot(...view.origin)<1||
          !Number.isFinite(view.verticalFovDegrees)||view.verticalFovDegrees<=0||view.verticalFovDegrees>=179)
          throw new RangeError('Invalid volume camera');
        const forward=unit([view.target[0]-view.origin[0],view.target[1]-view.origin[1],view.target[2]-view.origin[2]]);
        const right=unit(cross(forward,view.up??[0,1,0])),up=unit(cross(right,forward));
        const sun=unit(view.sunDirection),irradiance=view.irradiance??[1,1,1],albedo=view.surfaceAlbedo??[.2,.2,.2];
        if(!irradiance.every(x=>Number.isFinite(x)&&x>=0)||!albedo.every(x=>Number.isFinite(x)&&x>=0&&x<=1))
          throw new RangeError('Invalid illumination');
        if(lighting)validateLightingDirection(lighting,sun);
        const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
        gl.viewport(0,0,w,h);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);gl.disable(gl.SCISSOR_TEST);
        gl.useProgram(program);gl.bindVertexArray(vao);
        for(let i=0;i<textures.length;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(i===4||i===detailUnit?gl.TEXTURE_2D:gl.TEXTURE_2D_ARRAY,textures[i]);}
        gl.uniform2f(loc('uViewport'),w,h);gl.uniform1f(loc('uAspect'),w/h);
        gl.uniform1f(loc('uFov'),Math.tan(view.verticalFovDegrees*Math.PI/360));
        vector('uOrigin',view.origin);vector('uForward',forward);vector('uRight',right);vector('uUp',up);
        vector('uSun',sun);vector('uIrradiance',irradiance);vector('uSurfaceAlbedo',albedo);
        gl.uniform1i(loc('uViewSteps'),stepCount(view.viewSteps??64,128));
        gl.uniform1i(loc('uLightSteps'),stepCount(view.lightSteps??16,48));
        gl.uniform1i(loc('uMode'),view.mode==='transmission'?1:view.mode==='radiance'?2:0);
        gl.drawArrays(gl.TRIANGLES,0,3);
        const e=gl.getError();if(e!==gl.NO_ERROR)throw new Error('Volume draw error '+e);
      },dispose
    };
  }catch(error){dispose();throw error;}
}
