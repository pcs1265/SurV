import {BufferAttribute,BufferGeometry,Matrix3,Mesh,ShaderMaterial,Vector3,type Group,type IUniform} from 'three';
import type {Vec3} from '../../../../space-scene';
import {metersPerSystemUnit} from '../../../coordinates/space-reference';
import type {TerrainPatchMesh} from '../../../streaming/terrain-mesh';
import {terrainPatchContact,type TerrainContact} from '../../../streaming/terrain-contact';
import {sweepTerrainPatches,type TerrainSweep} from '../../../streaming/terrain-sweep';
import type {TerrainTileId} from '../../../streaming/terrain-tiles';
import {surfaceAtlasShader} from '../../../../planet-shaders';

export interface ResidentTerrainPatch{
  readonly id:TerrainTileId;
  readonly anchorMeters:Vec3;
  readonly geometry:BufferGeometry;
  readonly segments:number;
}
export const terrainPatchVertexShader=`
  uniform vec3 patchAnchor,patchCenterInView;
  uniform mat3 viewToBody;
  uniform float bodyRadius,metersToScene;
  varying vec3 viewPoint,localPoint;
  void main(){
    localPoint=patchAnchor+position*(metersToScene/bodyRadius);
    viewPoint=patchCenterInView+transpose(viewToBody)*(position*metersToScene);
    gl_Position=projectionMatrix*vec4(viewPoint,1.0);
  }
`;
export function terrainPatchGeometry(payload:TerrainPatchMesh){
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(payload.positions,3));
  geometry.setIndex(new BufferAttribute(payload.indices,1));
  return geometry;
}
export function terrainPatchCenter(anchorMeters:Vec3,centerInView:Vector3,viewToBody:Matrix3,target=new Vector3()){
  // Rotate and add using CPU doubles before converting to a GPU uniform.
  return target.set(...anchorMeters).applyMatrix3(viewToBody.clone().transpose()).multiplyScalar(1/metersPerSystemUnit).add(centerInView);
}
export function createTerrainPatchLayer(group:Group,optics:Record<string,IUniform>,baseMaterial:ShaderMaterial){
  const active=new Map<ResidentTerrainPatch,Mesh<BufferGeometry,ShaderMaterial>>();
  function remove(patch:ResidentTerrainPatch){
    const mesh=active.get(patch);if(!mesh)return;
    mesh.removeFromParent();mesh.material.dispose();active.delete(patch);
  }
  function clear(){for(const patch of active.keys())remove(patch);}
  return {
    get count(){return active.size;},
    sweep(from:Vec3,to:Vec3):TerrainSweep{
      if(!group.visible)return {status:'unavailable'};
      return sweepTerrainPatches([...active.keys()].map(patch=>({id:patch.id,segments:patch.segments,mesh:{
        anchorMeters:patch.anchorMeters,positions:patch.geometry.getAttribute('position').array as Float32Array,
        indices:patch.geometry.index!.array as Uint32Array}})),from,to);
    },
    contact(bodyPoint:Vec3):TerrainContact|undefined{
      if(!group.visible)return;
      let best:TerrainContact|undefined;
      for(const patch of active.keys()){
        const hit=terrainPatchContact(patch.id,{anchorMeters:patch.anchorMeters,
          positions:patch.geometry.getAttribute('position').array as Float32Array,
          indices:patch.geometry.index!.array as Uint32Array},patch.segments,bodyPoint);
        if(hit&&(!best||hit.radiusMeters>best.radiusMeters))best=hit;
      }
      return best;
    },
    set(patches:readonly ResidentTerrainPatch[]){
      const wanted=new Set(patches);
      for(const patch of active.keys())if(!wanted.has(patch))remove(patch);
      for(const patch of wanted){
        let mesh=active.get(patch);
        if(!mesh){
          const material=new ShaderMaterial({uniforms:{...optics,
            patchAnchor:{value:new Vector3()},patchCenterInView:{value:new Vector3()},
            metersToScene:{value:1/metersPerSystemUnit}},
            defines:{...baseMaterial.defines,TERRAIN_PATCH:1},vertexShader:terrainPatchVertexShader,
            fragmentShader:surfaceAtlasShader,toneMapped:false,depthWrite:true,depthTest:true});
          mesh=new Mesh(patch.geometry,material);mesh.frustumCulled=false;mesh.renderOrder=1;
          group.add(mesh);active.set(patch,mesh);
        }
        const uniforms=mesh.material.uniforms;
        (uniforms.patchAnchor.value as Vector3).set(...patch.anchorMeters).multiplyScalar(1/(metersPerSystemUnit*optics.bodyRadius.value));
        terrainPatchCenter(patch.anchorMeters,optics.centerInView.value,optics.viewToBody.value,uniforms.patchCenterInView.value);
      }
    },
    clear,
  };
}
