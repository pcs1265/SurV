import { BufferGeometry, Float32BufferAttribute, HalfFloatType, LinearFilter, Mesh, OrthographicCamera, Scene,
  ShaderMaterial, type Texture, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget } from 'three';
import { solarOptics } from './solar-transmission';

// One immutable physical atlas per optical profile. No viewport-sized targets,
// history, reconstruction, or fallback ray marcher in the live planet shader.
export const maxScatteringShells = 32;
const impactCount = 24;
const slopeCount = 33;
const azimuthCount = 25;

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

// Cluster the angular samples around forward/back scattering without changing
// the number of lookups. Near backlight a linear cosine grid aliases the
// narrow illuminated tangent region of a thin atmosphere.
export function scatteringSlopeAt(u: number) {
  const q = 2 * Math.max(0, Math.min(1, u)) - 1;
  return Math.sign(q) * Math.abs(q) * (2 - Math.abs(q));
}
export function scatteringSlopeCoordinate(slope: number) {
  const s = Math.max(-1, Math.min(1, slope));
  return .5 + .5 * Math.sign(s) * (1 - Math.sqrt(1 - Math.abs(s)));
}

// Sample the normalized impact radius itself rather than its square.
// The former grid's first interval covered 29% of a solid disk radius,
// creating a broad interpolation cell around the azimuth singularity.
export function scatteringImpactAt(u: number) {
  const t = Math.max(0, Math.min(1, u));
  return t * (2 - t);
}
export function scatteringImpactCoordinate(radius: number) {
  return 1 - Math.sqrt(1 - Math.max(0, Math.min(1, radius)));
}

const scatteringSlopeMapping = /* glsl */ `
  float scatteringSlopeAt(float u) {
    float q = 2.0*clamp(u,0.0,1.0)-1.0;
    return sign(q)*abs(q)*(2.0-abs(q));
  }
  float scatteringSlopeCoordinate(float slope) {
    float s = clamp(slope,-1.0,1.0);
    return .5+.5*sign(s)*(1.0-sqrt(max(0.0,1.0-abs(s))));
  }
`;

export const scatteringAtlasLookup = /* glsl */ `
  ${scatteringSlopeMapping}
  uniform highp sampler2D scatteringAtlas;
  uniform vec4 scatteringGrid; // impact, slope, azimuth, shell count
  uniform bool scatteringEncoded;
  uniform int scatteringShellCount;
  uniform float scatteringRadii[${maxScatteringShells + 1}];

  float scatteringImpact(float low, float high, float b2, bool grazing) {
    return grazing ? sqrt(clamp((b2-low*low)/max(1e-12,high*high-low*low),0.0,1.0))
      : 1.0-sqrt(clamp(1.0-sqrt(max(0.0,b2))/low,0.0,1.0));
  }
  vec3 decodeScattering(vec3 value) {
    if (!scatteringEncoded) return value;
    vec3 squared = value * value;
    return squared / max(vec3(0.003), vec3(1.0)-squared);
  }
  vec3 sampleScattering(float slot, float impact, float slope, float azimuth, bool deck) {
    vec3 n = scatteringGrid.xyz;
    float p = impact * (n.x-1.0);
    float first = floor(p), second = min(first+1.0,n.x-1.0);
    float rows = scatteringGrid.w*4.0*n.y;
    vec2 size = vec2(n.x*n.z, rows*(gasGiant?2.0:1.0));
    vec2 xy = vec2((clamp(azimuth,-1.0,1.0)*.5+.5)*(n.z-1.0)+.5,
      slot*n.y+scatteringSlopeCoordinate(slope)*(n.y-1.0)+.5+(deck?rows:0.0));
    vec3 a = decodeScattering(textureLod(scatteringAtlas,(xy+vec2(first*n.z,0.0))/size,0.0).rgb);
    vec3 b = decodeScattering(textureLod(scatteringAtlas,(xy+vec2(second*n.z,0.0))/size,0.0).rgb);
    return mix(a,b,fract(p));
  }
  vec3 shellWeight(vec3 tau,vec3 through) {
    return mix(vec3(1.0)-tau*(.5-tau/6.0),
      (vec3(1.0)-through)/max(tau,vec3(1e-6)),step(vec3(.001),tau));
  }
`;

type OpticalProfile = {
  atmosphereRadius: { value: number }; gasGiant: { value: boolean };
  scaleHeights: { value: Vector3 }; molecularCoefficient: { value: Vector3 };
  aerosolExtinction: { value: Vector3 }; absorptionCoefficient: { value: Vector3 };
  aerosolScattering: { value: Vector3 }; aerosolAsymmetry: { value: Vector3 };
  solarTransmissionTable: { value: Texture | null };
};
type AtlasEntry = { target: WebGLRenderTarget; grid: Vector4; encoded: boolean; users: number };

export function createScatteringAtlasBaker(renderer: WebGLRenderer) {
  const uniforms = {
    atmosphereRadius: { value: 1 }, gasGiant: { value: false }, scaleHeights: { value: new Vector3() },
    molecularCoefficient: { value: new Vector3() }, aerosolExtinction: { value: new Vector3() },
    absorptionCoefficient: { value: new Vector3() }, aerosolScattering: { value: new Vector3() },
    aerosolAsymmetry: { value: new Vector3() }, solarTransmissionTable: { value: null as Texture | null },
    scatteringGrid: { value: new Vector4() }, scatteringEncoded: { value: false },
    scatteringRadii: { value: Array<number>(maxScatteringShells + 1).fill(1) },
  };
  const camera = new OrthographicCamera(), scene = new Scene(), geometry = new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const material = new ShaderMaterial({
    uniforms, precision: 'highp', depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: 'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader: /* glsl */ `
      ${solarOptics}
      ${scatteringSlopeMapping}
      uniform vec3 aerosolScattering;
      uniform vec3 aerosolAsymmetry;
      uniform highp sampler2D solarTransmissionTable;
      uniform vec4 scatteringGrid;
      uniform bool scatteringEncoded;
      uniform float scatteringRadii[${maxScatteringShells + 1}];
      vec3 solarLookup(float r2,float along,float r) {
        if(blockedByDeck(r2,along))return vec3(0.0);
        float mu=clamp(along/r,-1.0,1.0);
        float u=.5+.5*sign(mu)*sqrt(abs(mu));
        float v=sqrt(clamp((r-minimumLookupRadius())/max(1e-8,atmosphereRadius-minimumLookupRadius()),0.0,1.0));
        return textureLod(solarTransmissionTable,(vec2(u,v)*(solarTableSize-1.0)+.5)/solarTableSize,0.0).rgb;
      }
      void main() {
        ivec2 pixel=ivec2(gl_FragCoord.xy);
        int na=int(scatteringGrid.z),ns=int(scatteringGrid.y);
        int rowCount=int(scatteringGrid.w)*4*ns;
        bool deck=pixel.y>=rowCount;
        int y=pixel.y%rowCount;
        int slot=y/ns, shell=slot/4;
        bool grazing=(slot%4)>=2, farSide=(slot%2)==1;
        float u=float(pixel.x/na)/(scatteringGrid.x-1.0);
        float slope=scatteringSlopeAt(float(y%ns)/(scatteringGrid.y-1.0));
        float azimuth=2.0*float(pixel.x%na)/(scatteringGrid.z-1.0)-1.0;
        float low=scatteringRadii[shell], high=scatteringRadii[shell+1];
        float radial=low*u*(2.0-u);
        float b2=grazing?mix(low*low,high*high,u*u):radial*radial;
        float nearDepth=sqrt(max(0.0,high*high-b2)),farDepth=sqrt(max(0.0,low*low-b2));
        float span=nearDepth-farDepth;
        float sunBase=sqrt(max(0.0,b2*(1.0-slope*slope)))*azimuth;
        float cosine=-slope;
        vec3 g2=aerosolAsymmetry*aerosolAsymmetry;
        vec3 denom=max(vec3(1e-5),1.0+g2-2.0*aerosolAsymmetry*cosine);
        vec3 rayleigh=.1875*(1.0+cosine*cosine)*molecularCoefficient;
        vec3 mie=.25*(1.0-g2)*aerosolScattering/(denom*sqrt(denom));
        vec3 light=vec3(0.0), transmission=vec3(1.0);
        // Static source integration is done once in physical coordinates, not
        // once per displayed pixel. Cluster toward the inner shell/tangent.
        for(int i=0;i<24;i++){
          float a=float(i)/24.0,b=float(i+1)/24.0;
          float z0=farSide?-(farDepth+span*a*a):farDepth+span*(1.0-a)*(1.0-a);
          float z1=farSide?-(farDepth+span*b*b):farDepth+span*(1.0-b)*(1.0-b);
          float ds=max(0.0,z0-z1),z=.5*(z0+z1);
          float r2=b2+z*z,r=sqrt(max(1e-12,r2));
          vec3 density=densities(r);
          float deckDepth=gasGiant?deckDensity(r):0.0;
          vec3 tau=(extinction(density)+vec3(deckDepth))*ds;
          vec3 through=exp(-tau);
          vec3 weight=mix(vec3(1.0)-tau*(.5-tau/6.0),(1.0-through)/max(tau,vec3(1e-6)),step(vec3(.001),tau));
          float along=sunBase+z*slope;
          float dip=sqrt(max(0.0,1.0-1.0/max(1.0,r2)));
          // A representative finite disk smooths the static terminator.
          // Exact variable stellar radii remain in surface/cloud lighting.
          float visible=gasGiant?1.0:smoothstep(-.004,.004,along/max(1.0,r)+dip);
          if(visible>0.0){
            vec3 incident=solarLookup(r2,along,r)*visible;
            vec3 source=deck?vec3(deckDepth):rayleigh*density.x+mie*density.y;
            light+=transmission*weight*source*incident*ds;
          }
          transmission*=through;
        }
        if(scatteringEncoded)light=sqrt(light/(1.0+light));
        gl_FragColor=vec4(light,1.0);
      }
    `,
  });
  const mesh = new Mesh(geometry,material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const entries = new Map<string,AtlasEntry>();
  let idleLimit = 2;
  function key(optics: OpticalProfile,radii: readonly number[]) {
    return JSON.stringify([radii,optics.gasGiant.value,optics.scaleHeights.value.toArray(),
      optics.molecularCoefficient.value.toArray(),optics.aerosolExtinction.value.toArray(),
      optics.absorptionCoefficient.value.toArray(),optics.aerosolScattering.value.toArray(),optics.aerosolAsymmetry.value.toArray()]);
  }
  function trim() {
    const idle=[...entries].filter(([,entry])=>entry.users===0);
    while(idle.length>idleLimit){
      const [id,entry]=idle.shift()!;
      entry.target.dispose(); entries.delete(id);
    }
  }
  return {
    key,
    prepareShaders(){return renderer.compileAsync(scene,camera);},
    trimIdle(limit:number){idleLimit=Math.max(0,limit);trim();},
    acquire(optics:OpticalProfile,radii:readonly number[]){
      const id=key(optics,radii);
      let entry=entries.get(id);
      if(!entry){
        const shells=radii.length-1,planes=optics.gasGiant.value?2:1,max=renderer.capabilities.maxTextureSize;
        const slopes=Math.min(slopeCount,Math.floor(max/(4*shells*planes)));
        const impacts=Math.min(impactCount,Math.floor(max/azimuthCount));
        if(slopes<2||impacts<2)throw new Error('Scattering atlas exceeds device texture limit');
        const encoded=!(renderer.extensions.has('EXT_color_buffer_float')||renderer.extensions.has('EXT_color_buffer_half_float'));
        const grid=new Vector4(impacts,slopes,azimuthCount,shells);
        const target=new WebGLRenderTarget(impacts*azimuthCount,shells*4*slopes*planes,{
          depthBuffer:false,stencilBuffer:false,minFilter:LinearFilter,magFilter:LinearFilter,
          generateMipmaps:false,...(encoded?{}:{type:HalfFloatType}),
        });
        uniforms.atmosphereRadius.value=optics.atmosphereRadius.value;
        uniforms.gasGiant.value=optics.gasGiant.value;
        for(const name of ['scaleHeights','molecularCoefficient','aerosolExtinction','absorptionCoefficient','aerosolScattering','aerosolAsymmetry'] as const)
          uniforms[name].value.copy(optics[name].value);
        uniforms.solarTransmissionTable.value=optics.solarTransmissionTable.value;
        uniforms.scatteringGrid.value.copy(grid);
        uniforms.scatteringEncoded.value=encoded;
        uniforms.scatteringRadii.value.fill(radii[radii.length-1]);
        radii.forEach((r,i)=>uniforms.scatteringRadii.value[i]=r);
        const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
        try{renderer.setRenderTarget(target);renderer.render(scene,camera);}
        catch(error){target.dispose();throw error;}
        finally{renderer.setRenderTarget(previous,face,level);uniforms.solarTransmissionTable.value=null;}
        entry={target,grid,encoded,users:0};entries.set(id,entry);
      }
      const acquired=entry;acquired.users++;
      let released=false;
      return {texture:acquired.target.texture,grid:acquired.grid,encoded:acquired.encoded,release(){
        if(released)return;released=true;
        if(entries.get(id)!==acquired)return;
        if(--acquired.users===0){entries.delete(id);entries.set(id,acquired);trim();}
      }};
    },
    dispose(){
      for(const entry of entries.values())entry.target.dispose();
      entries.clear();geometry.dispose();material.dispose();
    }
  };
}
