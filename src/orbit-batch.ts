import { Color, CustomBlending, DynamicDrawUsage, Float32BufferAttribute, InstancedBufferAttribute,
  InstancedBufferGeometry, LineSegments, Matrix3, OneFactor, OneMinusSrcAlphaFactor,
  Scene, ShaderMaterial, SrcAlphaFactor, Vector3, ZeroFactor, type Camera, type WebGLRenderer } from 'three';
import type { SpaceScene, Vec3 } from './space-scene';
import { mapColors } from './ui-colors';

type Orbit = NonNullable<SpaceScene['orbits']>[number];

// Identical angular subdivision to orbitPath, including the two finely
// sampled segments around the current body. Store cos(d)-1 in double
// precision before conversion to float to avoid close-up cancellation.
export function orbitSegmentOffsets() {
  const step = 2 * Math.PI / 160, offsets = [0];
  for (let i=1;i<32;i++) offsets.push(i*step/32);
  for (let i=1;i<160;i++) offsets.push(i*step);
  for (let i=31;i>0;i--) offsets.push(2*Math.PI-i*step/32);
  const vertices = new Float32Array(offsets.length*6);
  for(let i=0;i<offsets.length;i++){
    const a=offsets[i], b=offsets[(i+1)%offsets.length];
    vertices.set([Math.cos(a)-1,Math.sin(a),0,Math.cos(b)-1,Math.sin(b),0],6*i);
  }
  return vertices;
}

export function createOrbitBatch() {
  const scene = new Scene();
  const vertices = orbitSegmentOffsets();
  const template = new Float32BufferAttribute(vertices,3);
  const rotation = new Matrix3();
  const temp = new Vector3();
  function batch(color: number|string, order: number) {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position',template);
    geometry.instanceCount=0;
    const material = new ShaderMaterial({
      uniforms:{ color:{value:new Color(color)},opacity:{value:0}},
      transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
      blending:CustomBlending,blendSrc:SrcAlphaFactor,blendDst:OneMinusSrcAlphaFactor,
      blendSrcAlpha:ZeroFactor,blendDstAlpha:OneFactor,
      vertexShader: /* glsl */ `
        attribute vec3 orbitCenter;
        attribute vec3 cosineBasis;
        attribute vec3 sineBasis;
        void main(){
          vec3 p=orbitCenter+position.x*cosineBasis+position.y*sineBasis;
          gl_Position=projectionMatrix*vec4(p,1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        uniform float opacity;
        void main(){
          gl_FragColor=vec4(color,opacity);
          #include <colorspace_fragment>
        }`,
    });
    const lines=new LineSegments(geometry,material);
    lines.frustumCulled=false;
    lines.renderOrder=order;
    scene.add(lines);
    let capacity=0;
    const attributes=['orbitCenter','cosineBasis','sineBasis'] as const;
    function reserve(count:number){
      if(count<=capacity)return;
      capacity=Math.max(count,capacity*2,1);
      // Dispose existing GPU attribute allocations before replacing them.
      geometry.dispose();
      for(const name of attributes) geometry.setAttribute(name,
        new InstancedBufferAttribute(new Float32Array(capacity*3),3).setUsage(DynamicDrawUsage));
    }
    function put(index:number, center:Vec3, basis:readonly [Vec3,Vec3], camera:Camera){
      temp.set(...center).sub(camera.position).applyMatrix3(rotation);
      geometry.getAttribute('orbitCenter').setXYZ(index,temp.x,temp.y,temp.z);
      temp.set(...basis[0]).applyMatrix3(rotation);
      geometry.getAttribute('cosineBasis').setXYZ(index,temp.x,temp.y,temp.z);
      temp.set(...basis[1]).applyMatrix3(rotation);
      geometry.getAttribute('sineBasis').setXYZ(index,temp.x,temp.y,temp.z);
    }
    function finish(count:number){
      geometry.instanceCount=count;
      lines.visible=count>0;
      if(count)for(const name of attributes){
        const a=geometry.getAttribute(name) as InstancedBufferAttribute;
        a.clearUpdateRanges();a.addUpdateRange(0,count*3);a.needsUpdate=true;
      }
    }
    return {geometry,material,reserve,put,finish,release(){geometry.dispose();material.dispose();}};
  }
  const normal=batch(mapColors.orbit,0), highlighted=batch(mapColors.selectedOrbit,1);
  let orbits: readonly Orbit[]=[];
  let selected: string|undefined, opacity=0, hours=NaN;
  let states: {id:string;selectedOnly?:boolean;center:Vec3;basis:readonly [Vec3,Vec3]}[]=[];
  let dirty=true;
  const lastCamera=new Float64Array(19).fill(NaN);
  return {
    get visible(){return opacity>0&&orbits.length>0;},
    get drawCalls(){return Number(normal.geometry.instanceCount>0)+Number(highlighted.geometry.instanceCount>0);},
    setOrbits(next:readonly Orbit[]){
      orbits=next;hours=NaN;states=[];opacity=0;dirty=true;
      normal.finish(0);highlighted.finish(0);
    },
    show(id:string|undefined,value:number){
      if(selected!==id)dirty=true;
      selected=id;opacity=value;
      normal.material.uniforms.opacity.value=.78*value;
      highlighted.material.uniforms.opacity.value=.95*value;
    },
    draw(renderer:WebGLRenderer,camera:Camera,elapsedHours:number){
      if(!this.visible)return;
      if(hours!==elapsedHours){
        states=orbits.map(o=>({id:o.bodyId,selectedOnly:o.selectedOnly,center:o.positionAt(elapsedHours),basis:o.basisAt(elapsedHours)}));
        hours=elapsedHours;dirty=true;
      }
      // View-relative translation is computed in double precision. No
      // subtraction of two large float32 world positions in the shader.
      const p=camera.position, m=camera.matrixWorldInverse.elements;
      if(dirty||p.x!==lastCamera[0]||p.y!==lastCamera[1]||p.z!==lastCamera[2]
        ||m.some((v,i)=>v!==lastCamera[i+3])){
        rotation.setFromMatrix4(camera.matrixWorldInverse);
        normal.reserve(states.length);highlighted.reserve(1);
        let n=0,h=0;
        for(const state of states){
          if(state.id===selected)highlighted.put(h++,state.center,state.basis,camera);
          else if(!state.selectedOnly)normal.put(n++,state.center,state.basis,camera);
        }
        normal.finish(n);highlighted.finish(h);
        lastCamera[0]=p.x;lastCamera[1]=p.y;lastCamera[2]=p.z;
        lastCamera.set(m,3);dirty=false;
      }
      renderer.render(scene,camera);
    },
    releaseGraphics(){normal.release();highlighted.release();dirty=true;},
    dispose(){normal.release();highlighted.release();scene.clear();},
  };
}
