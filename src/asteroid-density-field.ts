import { BufferAttribute, BufferGeometry, Color, CustomBlending, DataTexture, DoubleSide,
  LinearFilter, Mesh, OneFactor, OneMinusSrcAlphaFactor, RedFormat, ShaderMaterial,
  SrcAlphaFactor, UnsignedByteType, ZeroFactor } from 'three';
import type { Vec3 } from './space-scene';
import { auInSceneUnits } from './stellar-system';
import { mapColors } from './ui-colors';

interface DensityProfile {
  inner: number;
  step: number;
  cdf: Float64Array;
}
interface Annulus {
  axis: number;
  width: number;
  profile: DensityProfile;
}
const segments = 64;
const verticesPerAnnulus = (segments + 1) * 2;

// CDF bins integrate numbers over annular area. Divide by area before
// converting to optical guide alpha: equal radial counts are not equal
// surface density. This is a display transfer function, not optical depth.
function binDensity(profile: DensityProfile, i: number) {
  const inner = profile.inner + i * profile.step;
  const outer = inner + profile.step;
  const area = Math.PI * (outer-inner) * (outer+inner);
  return area > 0 ? Math.max(0,(profile.cdf[i+1]-profile.cdf[i])/area) : 0;
}
function peakDensity(profile: DensityProfile) {
  let peak=0;
  for(let i=0;i<profile.cdf.length-1;i++) peak=Math.max(peak,binDensity(profile,i));
  return peak;
}
export function densityGuideRow(profile: DensityProfile, reference = peakDensity(profile)): Uint8Array {
  const row=new Uint8Array(profile.cdf.length-1);
  // A shared reference preserves density contrast between dense annuli;
  // the offset keeps genuinely sparse belts faint.
  for(let i=0;i<row.length;i++)
    row[i]=Math.round(255*Math.min(1,binDensity(profile,i)/(reference+100000)));
  return row;
}

// One indexed strip mesh and one small radial texture per visible host.
// The field represents orbit-averaged semimajor-axis number density in the
// mean plane; it does not simulate actual dust emission or vertical structure.
export function createAsteroidDensityField(annuli: readonly Annulus[], basis: readonly [Vec3,Vec3]) {
  const bins = annuli[0].profile.cdf.length - 1;
  const rows = annuli.length;
  const texels = new Uint8Array(rows * bins);
  const count = rows * verticesPerAnnulus;
  const positions = new Float32Array(count * 3);
  const coords = new Float32Array(count * 4);
  const blend = new Float32Array(count);
  const indices: number[] = [];
  const [a,b] = basis;
  const unitA = Math.hypot(...a), unitB = Math.hypot(...b);
  const reference=annuli.reduce((max,annulus)=>Math.max(max,peakDensity(annulus.profile)),0);
  for (let j=0;j<rows;j++) {
    const {axis,width,profile} = annuli[j];
    texels.set(densityGuideRow(profile,reference), j*bins);
    const inner = (axis-width)*auInSceneUnits, outer = (axis+width)*auInSceneUnits;
    // Expand polygonal outer edge so the fragment shader can clip to a circle.
    const expanded = outer / Math.cos(Math.PI/segments);
    const start = j*verticesPerAnnulus;
    for (let k=0;k<=segments;k++) {
      const t = k/segments*2*Math.PI, c=Math.cos(t), s=Math.sin(t);
      for(let side=0;side<2;side++) {
        const r = side ? expanded : inner;
        const v = start+k*2+side;
        for(let axis=0;axis<3;axis++) positions[v*3+axis] = r*(a[axis]/unitA*c+b[axis]/unitB*s);
        coords.set([r/outer*c,r/outer*s,inner/outer,(j+.5)/rows],v*4);
      }
      if(k<segments) {
        const v=start+k*2;
        indices.push(v,v+1,v+2,v+1,v+3,v+2);
      }
    }
  }
  const texture = new DataTexture(texels,bins,rows,RedFormat,UnsignedByteType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(positions,3));
  geometry.setAttribute('radial',new BufferAttribute(coords,4));
  const weight = new BufferAttribute(blend,1);
  geometry.setAttribute('weight',weight);
  geometry.setIndex(indices);
  const material = new ShaderMaterial({
    transparent:true, depthTest:false, depthWrite:false, toneMapped:false, side:DoubleSide,
    forceSinglePass:true, blending:CustomBlending, blendSrc:SrcAlphaFactor, blendDst:OneMinusSrcAlphaFactor,
    blendSrcAlpha:ZeroFactor, blendDstAlpha:OneFactor,
    uniforms:{color:{value:new Color(mapColors.orbit)}, opacity:{value:1}, profile:{value:texture}},
    vertexShader:`
      attribute vec4 radial;
      attribute float weight;
      varying vec4 polar;
      varying float fade;
      void main() {
        polar=radial; fade=weight;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform vec3 color;
      uniform float opacity;
      uniform sampler2D profile;
      varying vec4 polar;
      varying float fade;
      void main(){
        float radius=length(polar.xy);
        float u=(radius-polar.z)/max(1.e-6,1.-polar.z);
        float edge=max(fwidth(u),.22);
        float coverage=smoothstep(0.,edge,u)*(1.-smoothstep(1.-edge,1.,u));
        if(coverage<=0. || fade<=0.) discard;
        float density=texture2D(profile,vec2(clamp(u,0.,1.),polar.w)).r;
        gl_FragColor=vec4(color,opacity*fade*coverage*density*.12);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geometry,material);
  mesh.visible=false;
  mesh.frustumCulled=false;
  mesh.renderOrder=-1;
  const previous = new Float32Array(rows);
  return {
    mesh,
    setWeight(index:number, value:number) {
      const f=Math.fround(value);
      if(previous[index]===f) return;
      previous[index]=f;
      blend.fill(f,index*verticesPerAnnulus,(index+1)*verticesPerAnnulus);
      weight.needsUpdate=true;
    },
    dispose(){ geometry.dispose(); texture.dispose(); material.dispose(); },
  };
}
