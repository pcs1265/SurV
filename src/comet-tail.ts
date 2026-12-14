import { BufferAttribute, BufferGeometry, Color, CustomBlending, DoubleSide, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, SrcAlphaFactor, Vector3, ZeroFactor } from 'three';
import type { SceneLight, Vec3 } from './space-scene';
import { mapColors } from './ui-colors';

export const cometTailSegments = 16;

// One static, camera-facing tapered ribbon. Its width is expressed in scene
// units, so zoom increases the continuous shape, not gaps between sprites.
// This is an orbit-map guide, not an optically calibrated dust simulation.
export function createCometTail() {
  const positions = new Float32Array((cometTailSegments+1)*6);
  const indices: number[] = [];
  for (let i=0;i<=cometTailSegments;i++) {
    const t=i/cometTailSegments;
    positions.set([t,-1,0,t,1,0],i*6);
    if(i<cometTailSegments) {
      const v=i*2;
      indices.push(v,v+1,v+2,v+1,v+3,v+2);
    }
  }
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(positions,3));
  geometry.setIndex(indices);
  const direction=new Vector3(), ray=new Vector3(), radial=new Vector3();
  const material=new ShaderMaterial({
    transparent:true, depthTest:false, depthWrite:false, toneMapped:false,
    side:DoubleSide, forceSinglePass:true,
    blending:CustomBlending, blendSrc:SrcAlphaFactor, blendDst:OneMinusSrcAlphaFactor,
    blendSrcAlpha:ZeroFactor, blendDstAlpha:OneFactor,
    uniforms:{color:{value:new Color(mapColors.orbit)},direction:{value:direction},
      tailLength:{value:0},activity:{value:0},opacity:{value:1}},
    vertexShader: /* glsl */ `
      uniform vec3 direction;
      uniform float tailLength;
      varying vec2 ribbon;
      varying float viewing;
      void main(){
        float t=position.x, side=position.y;
        vec3 head=(modelViewMatrix*vec4(0.,0.,0.,1.)).xyz;
        vec3 axis=normalize(mat3(modelViewMatrix)*direction);
        bool perspective=projectionMatrix[3][3]==0.;
        // The projected derivative of the axis, without dividing by depth.
        // This remains finite across the near plane and off-axis cameras.
        vec2 screenAxis=perspective ? axis.xy*(-head.z)+head.xy*axis.z : axis.xy;
        float projected=length(screenAxis);
        vec2 right=projected>1.e-8 ? vec2(-screenAxis.y,screenAxis.x)/projected : vec2(1.,0.);
        vec3 eye=perspective ? -head/max(length(head),1.e-8) : vec3(0.,0.,1.);
        viewing=smoothstep(.015,.12,length(cross(axis,eye)));
        float width=tailLength*(.012+.055*pow(t,.8));
        vec3 point=head+axis*(tailLength*t)+vec3(right*side*width,0.);
        ribbon=vec2(t,side);
        gl_Position=projectionMatrix*vec4(point,1.);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform float opacity;
      uniform float activity;
      varying vec2 ribbon;
      varying float viewing;
      void main(){
        float t=clamp(ribbon.x,0.,1.), s=abs(ribbon.y);
        float lateral=exp(-3.5*s*s)*(1.-smoothstep(.65,1.,s));
        float longitudinal=pow(1.-t,1.65)*smoothstep(0.,.025,t+.008);
        gl_FragColor=vec4(color,opacity*activity*viewing*.65*lateral*longitudinal);
        #include <colorspace_fragment>
      }`,
  });
  const mesh=new Mesh(geometry,material);
  mesh.name='comet-tail-guide';
  mesh.frustumCulled=false;
  mesh.visible=false;
  mesh.renderOrder=1;
  return {
    mesh,
    update(head:Vec3, center:Vector3, referenceAxis:number, opacity:number, lights:readonly SceneLight[]=[]) {
      mesh.position.set(...head);
      radial.copy(mesh.position).sub(center);
      const distance=radial.length();
      if(!(distance>1e-9&&referenceAxis>0&&opacity>0)) {
        mesh.visible=false;
        return;
      }
      const activity=Math.min(1,(referenceAxis/distance)**2);
      // Sum illumination-weighted anti-stellar directions. In a binary this
      // follows the actual sources, not an invented star at the barycenter.
      // A near cancellation falls back to the host radial direction.
      direction.setScalar(0);
      let total=0;
      for(const light of lights) {
        ray.set(head[0]-light.position[0],head[1]-light.position[1],head[2]-light.position[2]);
        const squared=ray.lengthSq();
        if(!(squared>1e-18&&light.irradiance>0)) continue;
        const flux=light.irradiance/squared;
        direction.addScaledVector(ray,flux/Math.sqrt(squared));
        total+=flux;
      }
      if(!(total>0)||direction.length()<total*1e-6) direction.copy(radial);
      direction.normalize();
      material.uniforms.tailLength.value=.68*activity*referenceAxis;
      material.uniforms.activity.value=activity;
      material.uniforms.opacity.value=opacity;
      mesh.visible=true;
    },
    dispose(){geometry.dispose();material.dispose();},
  };
}
