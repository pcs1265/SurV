import { BufferGeometry, Float32BufferAttribute, DataArrayTexture, DataTexture,
  FloatType, RGBAFormat, RedFormat, NearestFilter, LinearFilter, RepeatWrapping, RawShaderMaterial, GLSL3,
  Mesh, Scene, OrthographicCamera, Vector2, Vector3, NoBlending,
  type CubeTexture, type WebGLRenderer } from 'three';
import type { Vec3 } from '../../space-scene';
import type { OpticalVolumeAtlas } from './optical-atlas';
import { validateLightingVolume,validateLightingDirection,type LightingVolume } from './lighting-volume';
import { volumeFragmentSource, volumeVertexSource, type VolumeView } from './gpu-renderer';

const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function unit(v:Vec3):Vec3{
  const l=Math.hypot(...v);
  if(!Number.isFinite(l)||l<=0)throw new RangeError('Invalid camera/light vector');
  return [v[0]/l,v[1]/l,v[2]/l];
}
function arrayTexture(a:Pick<OpticalVolumeAtlas,'width'|'height'|'depth'>,data:Float32Array){
  const t=new DataArrayTexture(data,a.width,a.height,a.depth);
  t.type=FloatType;t.format=RGBAFormat;t.minFilter=t.magFilter=NearestFilter;
  t.generateMipmaps=false;t.needsUpdate=true;
  return t;
}
const withoutVersion=(s:string)=>s.replace(/^#version 300 es\s*/,'');
const count=(n:number,max:number)=>{
  if(!Number.isInteger(n)||n<1||n>max)throw new RangeError('Invalid volume sample count');
  return n;
};
// Explicit single-body HDR review pass. The caller supplies an already
// bound full-size linear capture target. It owns the target and surface
// texture; this pass owns only its geometry, material and optical textures.
// Do not insert this over a populated scene: depth/overlap and background
// transmittance composition are not implemented by this fullscreen path.
export function createThreeVolumePass(renderer:WebGLRenderer,atlas:OpticalVolumeAtlas,surface?:CubeTexture,lighting?:LightingVolume){
  if(lighting)validateLightingVolume(atlas,lighting);
  const top=atlas.radii[atlas.depth-1],gl=renderer.getContext() as WebGL2RenderingContext;
  if(!Number.isFinite(top)||top<2e-6)throw new RangeError('Atmosphere outside GPU precision');
  if(atlas.depth>gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)||
    Math.max(atlas.width,atlas.height,atlas.depth,lighting?.width??0,lighting?.height??0)>renderer.capabilities.maxTextureSize)
    throw new RangeError('Optical atlas exceeds GPU limits');
  const extinction=arrayTexture(atlas,atlas.extinction),scattering=arrayTexture(atlas,atlas.scattering);
  const rayleigh=arrayTexture(atlas,atlas.rayleighScattering),moment=arrayTexture(atlas,atlas.particleMoment);
  const direct=lighting?arrayTexture(lighting,lighting.direct):extinction;
  const diffuse=lighting?arrayTexture(lighting,lighting.diffuseSource):extinction;
  const radii=new DataTexture(atlas.radii,atlas.depth,1,RedFormat,FloatType);
  radii.minFilter=radii.magFilter=NearestFilter;radii.generateMipmaps=false;radii.needsUpdate=true;
  const detail=atlas.cloudDetail?new DataTexture(atlas.cloudDetail.data,atlas.cloudDetail.width,atlas.cloudDetail.height,RedFormat,FloatType):null;
  if(detail){detail.minFilter=detail.magFilter=renderer.extensions.has('OES_texture_float_linear')?LinearFilter:NearestFilter;detail.wrapS=RepeatWrapping;detail.needsUpdate=true;}
  const uniforms={
    uSceneCloudDetail:{value:detail},
    uExtinction:{value:extinction},uScattering:{value:scattering},uRayleigh:{value:rayleigh},
    uParticleMoment:{value:moment},uRadii:{value:radii},uSize:{value:new Int32Array([atlas.width,atlas.height,atlas.depth])},
    uCachedLight:{value:!!lighting},uDirectVolume:{value:direct},uDiffuseVolume:{value:diffuse},
    uLightSize:{value:new Int32Array([lighting?.width??atlas.width,lighting?.height??atlas.height,atlas.depth])},
    uTop:{value:top},uFov:{value:1},uAspect:{value:1},uViewport:{value:new Vector2()},
    uOrigin:{value:new Vector3()},uForward:{value:new Vector3()},uRight:{value:new Vector3()},
    uUp:{value:new Vector3()},uSun:{value:new Vector3()},uIrradiance:{value:new Vector3()},
    uSurfaceAlbedo:{value:new Vector3()},uViewSteps:{value:64},uLightSteps:{value:16},
    uMode:{value:0},uRadianceScale:{value:1},uSurfaceCube:{value:surface??null}
  };
  const geometry=new BufferGeometry();
  // gl_VertexID drives the full-screen triangle, but Three needs a vertex count.
  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const material=new RawShaderMaterial({glslVersion:GLSL3,uniforms,
    vertexShader:withoutVersion(volumeVertexSource),
    fragmentShader:'#define SURV_VOLUME_HDR\n'+(detail?'#define SURV_VOLUME_DENSITY_DETAIL 1\n':'')+(surface?'#define SURV_VOLUME_TERRAIN\n':'')+withoutVersion(volumeFragmentSource),
    depthTest:false,depthWrite:false,toneMapped:false,blending:NoBlending});
  const scene=new Scene(),camera=new OrthographicCamera();
  const quad=new Mesh(geometry,material);quad.frustumCulled=false;scene.add(quad);
  const size=new Vector2();
  let disposed=false;
  return {
    render(view:VolumeView,radianceScale=1){
      if(disposed)throw new Error('Volume pass disposed');
      if(!view.origin.every(Number.isFinite)||Math.hypot(...view.origin)<1||
        !Number.isFinite(view.verticalFovDegrees)||view.verticalFovDegrees<=0||view.verticalFovDegrees>=179||
        !Number.isFinite(radianceScale)||radianceScale<=0)throw new RangeError('Invalid volume camera or radiance scale');
      const forward=unit([view.target[0]-view.origin[0],view.target[1]-view.origin[1],view.target[2]-view.origin[2]]);
      const right=unit(cross(forward,view.up??[0,1,0])),up=unit(cross(right,forward));
      const sun=unit(view.sunDirection),irradiance=view.irradiance??[1,1,1],albedo=view.surfaceAlbedo??[.2,.2,.2];
      if(!irradiance.every(x=>Number.isFinite(x)&&x>=0)||!albedo.every(x=>Number.isFinite(x)&&x>=0&&x<=1))
        throw new RangeError('Invalid illumination');
      if(lighting)validateLightingDirection(lighting,sun);
      const target=renderer.getRenderTarget();
      if(target)size.set(target.width,target.height);else renderer.getDrawingBufferSize(size);
      if(size.x<=0||size.y<=0)throw new RangeError('Empty render target');
      uniforms.uViewport.value.copy(size);uniforms.uAspect.value=size.x/size.y;
      uniforms.uFov.value=Math.tan(view.verticalFovDegrees*Math.PI/360);
      uniforms.uOrigin.value.set(...view.origin);uniforms.uForward.value.set(...forward);
      uniforms.uRight.value.set(...right);uniforms.uUp.value.set(...up);uniforms.uSun.value.set(...sun);
      uniforms.uIrradiance.value.set(...irradiance);uniforms.uSurfaceAlbedo.value.set(...albedo);
      uniforms.uViewSteps.value=count(view.viewSteps??64,128);
      uniforms.uLightSteps.value=count(view.lightSteps??16,48);
      uniforms.uMode.value=view.mode==='transmission'?1:view.mode==='radiance'?2:0;
      uniforms.uRadianceScale.value=radianceScale;
      // Preserve renderer ownership and state; the caller owns target binding.
      const autoClear=renderer.autoClear;renderer.autoClear=false;
      try{renderer.render(scene,camera);}finally{renderer.autoClear=autoClear;}
    },
    dispose(){
      if(disposed)return;disposed=true;
      scene.clear();geometry.dispose();material.dispose();
      for(const t of new Set([extinction,scattering,rayleigh,moment,radii,direct,diffuse]))t.dispose();
      detail?.dispose();
    }
  };
}
