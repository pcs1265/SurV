import {BoxGeometry,BufferAttribute,BufferGeometry,Float32BufferAttribute,Frustum,Matrix3,Matrix4,Mesh,Quaternion,
  ShaderMaterial,Sphere,SphereGeometry,Vector3,Scene,PerspectiveCamera,OrthographicCamera,type Camera,type WebGLRenderer} from 'three';
import type {SceneLight,Vec3} from '../../../../space-scene';
import {metersPerSystemUnit} from '../../../coordinates/space-reference';
import {ownMeshPose,validateSceneMesh,type MeshGeometry,type ResidentMeshGeometry,type MeshPose,type SceneMesh} from '../../core/local-mesh';
import {relativeSystemPosition} from '../../core/view-space';
import {chooseLocalDepthRange} from '../../core/depth-partition';
import {stellarVisibility,type SphereCaster} from '../../core/light-transport';
import {localAtmosphereSegmentShader} from '../../../../planet-shaders';
import type {IUniform} from 'three';
import {planLocalResidency,planLocalPrefetch,residencyDistance,type ResidencyCandidate} from '../../../streaming/local-residency';
import {ResidencySpatialIndex} from '../../../streaming/spatial-index';
import {MeshAssetRequests,fetchMeshAsset,type MeshAsset} from '../../../streaming/mesh-assets';
import {createMeshWorkerClient} from '../../../streaming/mesh-worker-client';
import {meshGeometryBytes,StagingBudget} from '../../resources/mesh-budget';
import {SharedGeometry,geometryKey} from '../../resources/shared-geometry';
import type {GpuResourceTask} from '../../../../gpu-task-scheduler';

function geometryFor(g:ResidentMeshGeometry):BufferGeometry{
  if(g.kind==='box')return new BoxGeometry(...g.sizeMeters);
  if(g.kind==='sphere')return new SphereGeometry(g.radiusMeters,32,20);
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',g.positions instanceof Float32Array?new BufferAttribute(g.positions,3):new Float32BufferAttribute(g.positions,3));
  geometry.setIndex(g.indices instanceof Uint32Array?new BufferAttribute(g.indices,1):[...g.indices]);
  if('normals' in g&&g.normals)geometry.setAttribute('normal',new BufferAttribute(g.normals,3));
  else geometry.computeVertexNormals();
  return geometry;
}

function materialFor(instance:SceneMesh,radianceScale:{value:number},planetGain:{value:number}){
  const m=instance.material;
  return new ShaderMaterial({
    toneMapped:false,depthTest:true,depthWrite:true,transparent:false,
    uniforms:{
      radianceScale,planetGain,metersToScene:{value:1/metersPerSystemUnit},
      centerInView:{value:new Vector3()},localToView:{value:new Matrix3()},
      baseColor:{value:new Vector3(...m.baseColor)},emission:{value:new Vector3(...(m.emission??[0,0,0]))},
      roughness:{value:Math.max(.045,m.roughness)},metallic:{value:m.metallic},
      perspectiveView:{value:true},sunDirection:{value:[new Vector3(0,0,1),new Vector3(0,0,1)]},
      sunlight:{value:[new Vector3(),new Vector3()]},
    },
    vertexShader:`
      uniform float metersToScene;
      uniform vec3 centerInView;
      uniform mat3 localToView;
      varying vec3 viewPoint,viewNormal;
      void main(){
        viewPoint=centerInView+localToView*(position*metersToScene);
        viewNormal=localToView*normal;
        gl_Position=projectionMatrix*vec4(viewPoint,1.0);
      }`,
    fragmentShader:`
      uniform float radianceScale,planetGain,roughness,metallic;
      uniform vec3 baseColor,emission,sunDirection[2],sunlight[2];
      uniform bool perspectiveView;
      varying vec3 viewPoint,viewNormal;
      float visibility(float cosine,float alpha2){
        return 2.0*cosine/max(cosine+sqrt(alpha2+(1.0-alpha2)*cosine*cosine),1e-6);
      }
      void main(){
        vec3 n=normalize(viewNormal);
        vec3 v=perspectiveView?normalize(-viewPoint):vec3(0.0,0.0,1.0);
        float nv=max(dot(n,v),0.0);
        float alpha=roughness*roughness,alpha2=alpha*alpha;
        vec3 f0=mix(vec3(.04),baseColor,metallic);
        vec3 result=emission;
        for(int i=0;i<2;i++){
          vec3 l=sunDirection[i];
          float nl=max(dot(n,l),0.0);
          if(nl<=0.0||nv<=0.0)continue;
          vec3 h=normalize(l+v);
          float nh=max(dot(n,h),0.0),vh=clamp(dot(v,h),0.0,1.0);
          vec3 fresnel=f0+(1.0-f0)*pow(1.0-vh,5.0);
          float d=nh*nh*(alpha2-1.0)+1.0;
          float spec=alpha2/max(d*d,1e-10)*visibility(nl,alpha2)*visibility(nv,alpha2)/max(4.0*nl*nv,1e-6);
          // Radiance 1 is a white Lambertian surface at reference insolation.
          // The usual 1/pi BRDF factor is absorbed by that calibration.
          vec3 diffuse=(1.0-metallic)*(1.0-fresnel)*baseColor;
          result+=(diffuse+spec*fresnel)*nl*sunlight[i];
        }
        vec3 light=max(vec3(0.0),result*planetGain*radianceScale);
        light*=min(1.0,16000.0/max(1.0,max(light.r,max(light.g,light.b))));
        gl_FragColor=vec4(light,0.0);
      }`,
  });
}

export interface LocalAtmosphere {
  readonly uniforms:Record<string,IUniform>;
  readonly defines:ShaderMaterial['defines'];
}
interface Instance {
  mesh:Mesh<BufferGeometry,ShaderMaterial>;
  pose:MeshPose;
  geometryKey:ReturnType<typeof geometryKey>;
  segment?:{uniforms:LocalAtmosphere['uniforms'];signature:string;material:ShaderMaterial};
}

function segmentMaterial(instance:Instance,medium:LocalAtmosphere,signature:string){
  const previous=instance.segment;
  if(previous?.uniforms===medium.uniforms&&previous.signature===signature)return previous.material;
  previous?.material.dispose();
  const base=instance.mesh.material,u=base.uniforms;
  // Avoid collisions between object shading and the shared body optics.
  // The original vacuum material and its uniform contract remain unchanged.
  const names:Record<string,string>={centerInView:'meshCenterInView',sunDirection:'meshSunDirection',sunlight:'meshSunlight',emission:'meshEmission'};
  const rename=(shader:string)=>shader.replace(/\b(centerInView|sunDirection|sunlight|emission)\b/g,name=>names[name]);
  const uniforms={...u,...medium.uniforms,meshCenterInView:u.centerInView,meshSunDirection:u.sunDirection,meshSunlight:u.sunlight,meshEmission:u.emission};
  const fragment=rename(base.fragmentShader)
    .replace('uniform float radianceScale,planetGain,roughness,metallic;','uniform float roughness,metallic;')
    .replace('varying vec3 viewPoint,viewNormal;','varying vec3 viewNormal;')
    .replace('vec3 light=max(vec3(0.0),result*planetGain*radianceScale);',
      'AtmosphereSample medium=traceLocalAtmosphere(viewPoint);\n        result=medium.light+medium.transmission*result;\n        vec3 light=max(vec3(0.0),result*planetGain*radianceScale);');
  const material=new ShaderMaterial({toneMapped:false,depthTest:true,depthWrite:true,transparent:false,
    uniforms,defines:{...medium.defines},vertexShader:rename(base.vertexShader),fragmentShader:localAtmosphereSegmentShader+fragment});
  instance.segment={uniforms:medium.uniforms,signature,material};
  return material;
}
export function createLocalMeshLayer(scene:Scene,radianceScale:{value:number},planetGain:{value:number},stagingBytes=8*1024*1024,assetChanged:()=>void=()=>{},loadAsset?:typeof fetchMeshAsset,uploadGeometry?:(geometry:BufferGeometry)=>void){
  const instances=new Map<string,Instance>();
  const geometries=new SharedGeometry<BufferGeometry>();
  const descriptors=new Map<string,{descriptor:SceneMesh;pose:MeshPose;radiusMeters:number}>();
  const streamed=new Set<string>();
  const spatial=new ResidencySpatialIndex();
  const staged=new Set<string>();
  let prefetchId:string|undefined,prefetchObserver:Vec3|undefined;
  let prefetchEpoch=0;
  const staging=new StagingBudget(stagingBytes,8);
  const workerClient=loadAsset?undefined:createMeshWorkerClient();
  const assets=new MeshAssetRequests(loadAsset??workerClient!.load,assetChanged);
  function canActivate(id:string){
    const g=descriptors.get(id)!.descriptor.geometry;
    return instances.has(id)||g.kind!=='asset'||geometries.has(geometryKey(g))||assets.has(id);
  }
  function unstage(id:string){staged.delete(id);staging.release(id);}
  function canStage(id:string){return canActivate(id)&&staging.allows(meshGeometryBytes(descriptors.get(id)!.descriptor.geometry));}
  function radiusOf(g:MeshGeometry){
    if(g.kind==='box')return Math.hypot(...g.sizeMeters)*.5;
    if(g.kind==='sphere'||g.kind==='asset')return g.radiusMeters;
    let radius=0;
    for(let i=0;i<g.positions.length;i+=3)radius=Math.max(radius,Math.hypot(g.positions[i],g.positions[i+1],g.positions[i+2]));
    return radius;
  }
  function activate(id:string){
    if(instances.has(id)){unstage(id);return;}
    const {descriptor:item,pose}=descriptors.get(id)!;
    const key=geometryKey(item.geometry);
    const geometry=geometries.acquire(key,()=>{
      const source=item.geometry.kind==='asset'?assets.take(id):item.geometry;
      if(!source)throw new Error('Mesh asset not ready: '+id);
      const result=geometryFor(source);
      result.computeBoundingSphere();return result;
    });
    // A duplicate download may already have finished while another
    // instance acquired the same geometry. Release its queue slot.
    if(item.geometry.kind==='asset'&&assets.has(id))assets.take(id);
    try{
      const mesh=new Mesh(geometry,materialFor(item,radianceScale,planetGain));
      mesh.name=id;mesh.frustumCulled=false;mesh.visible=false;
      instances.set(id,{mesh,pose,geometryKey:key});scene.add(mesh);
    }catch(error){geometries.release(key);throw error;}
  }
  function evict(id:string){
    const instance=instances.get(id);if(!instance)return;
    const {mesh,segment}=instance;
    mesh.removeFromParent();geometries.release(instance.geometryKey);mesh.material.dispose();segment?.material.dispose();
    instances.delete(id);unstage(id);
  }
  function candidate(id:string):ResidencyCandidate{
    const {descriptor,pose,radiusMeters}=descriptors.get(id)!;
    return {id,position:pose.position,offsetMeters:pose.offsetMeters,radiusMeters,range:descriptor.streaming!,resident:instances.has(id)&&!staged.has(id)};
  }
  function* candidates(observer?:Vec3):Iterable<ResidencyCandidate>{
    if(!observer){for(const id of streamed)yield candidate(id);return;}
    // Always revisit resident and staged entries to apply exit hysteresis
    // even after they have left the spatial query. No duplicate candidates.
    for(const id of instances.keys())if(streamed.has(id))yield candidate(id);
    for(const id of spatial.query(observer))if(!instances.has(id))yield candidate(id);
  }
  const worldToView=new Matrix3(),rotation=new Matrix3(),rotation4=new Matrix4(),q=new Quaternion();
  const bounds=new Sphere(),frustum=new Frustum(),delta=new Vector3();
  const nearScene=new Scene(),nearPerspective=new PerspectiveCamera(),nearOrthographic=new OrthographicCamera();
  let nearest=Infinity,farthest=-Infinity;
  const visible:Mesh<BufferGeometry,ShaderMaterial>[]=[];
  function dispose(){
    assets.clear();workerClient?.reset();
    for(const id of instances.keys())evict(id);
    descriptors.clear();streamed.clear();staged.clear();staging.clear();spatial.reset([]);prefetchId=prefetchObserver=undefined;prefetchEpoch++;visible.length=0;nearest=Infinity;farthest=-Infinity;
  }
  return {
    set(meshes:readonly SceneMesh[]=[]){
      const ids=new Set<string>();
      for(const item of meshes){
        validateSceneMesh(item);
        if(ids.has(item.id))throw Error('Duplicate mesh: '+item.id);
        ids.add(item.id);
      }
      dispose();
      for(const item of meshes){
        descriptors.set(item.id,{descriptor:item,pose:ownMeshPose(item),radiusMeters:item.streaming?radiusOf(item.geometry):0});
        if(item.streaming)streamed.add(item.id);
        else activate(item.id);
      }
      spatial.reset(candidates());
    },
    setPose(id:string,pose:MeshPose){
      const descriptor=descriptors.get(id);if(!descriptor)return;
      descriptor.pose=ownMeshPose(pose);
      if(streamed.has(id))spatial.update(candidate(id));
      // Any changed pose can alter nearest-first ordering.
      prefetchId=prefetchObserver=undefined;prefetchEpoch++;
      const item=instances.get(id);if(item)item.pose=descriptor.pose;
    },
    cancelAssetRequests(){assets.clear();workerClient?.reset();},
    get hasMeshes(){return descriptors.size>0;},
    get stagedGeometryBytes(){return staging.bytes;},
    get residentGeometryCount(){return geometries.count;},
    streamingTask():GpuResourceTask|undefined{
      const id=prefetchId;if(id===undefined)return;
      const owner=descriptors.get(id),epoch=prefetchEpoch;
      return {key:'local-prefetch:'+id,priority:4,run(){
        if(prefetchEpoch!==epoch||prefetchId!==id||descriptors.get(id)!==owner||instances.has(id))return;
        if(!staging.reserve(id,meshGeometryBytes(owner!.descriptor.geometry)))return;
        try{
          activate(id);
          if(uploadGeometry)geometries.upload(instances.get(id)!.geometryKey,uploadGeometry);
          staged.add(id);
        }catch(error){evict(id);staging.release(id);throw error;}
        prefetchEpoch++;
        // Resource-only wakeups can drain the queue while the HDR capture
        // stays valid; never manufacture a scene invalidation to prefetch.
        prefetchId=prefetchObserver
          ?planLocalPrefetch(candidates(prefetchObserver),prefetchObserver,staged,canStage).next:undefined;
      }};
    },
    prepare(camera:Camera,lights:readonly SceneLight[],casters:readonly SphereCaster[]=[]){
      visible.length=0;nearest=Infinity;farthest=-Infinity;prefetchId=prefetchObserver=undefined;prefetchEpoch++;
      if(!descriptors.size)return false;
      const observer:Vec3=[camera.position.x,camera.position.y,camera.position.z];
      let pending=false;
      if(streamed.size){
        const nearby=[...candidates(observer)];
        const demand:{id:string;asset:MeshAsset;distance:number;required:boolean}[]=[];
        for(const c of nearby){
          if(instances.has(c.id))continue;
          const asset=descriptors.get(c.id)!.descriptor.geometry;
          if(asset.kind!=='asset'||geometries.has(geometryKey(asset)))continue;
          const distance=residencyDistance(c,observer),required=distance<=c.range.enterMeters;
          if(required||(distance<=(c.range.prefetchMeters??0)&&staging.allows(meshGeometryBytes(asset))))
            demand.push({id:c.id,asset,distance,required});
        }
        demand.sort((a,b)=>Number(b.required)-Number(a.required)||a.distance-b.distance||a.id.localeCompare(b.id));
        // Only the first two wanted payloads occupy slots. Required demand
        // can supersede speculative requests and abort abandoned downloads.
        assets.reconcile(new Map(demand.map(d=>[d.id,d.asset])));
        const plan=planLocalResidency(nearby.filter(c=>canActivate(c.id)),observer);
        for(const id of plan.evict)evict(id);
        for(const id of plan.activate)activate(id);
        pending=plan.pending;
        const prefetch=planLocalPrefetch(candidates(observer),observer,staged,canStage);
        for(const id of prefetch.evict)evict(id);
        if(!pending){prefetchObserver=observer;prefetchId=prefetch.evict.length
          ?planLocalPrefetch(candidates(observer),observer,staged,canStage).next:prefetch.next;}
      }
      if(!instances.size)return pending;
      worldToView.setFromMatrix4(camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(camera.projectionMatrix);
      for(const [id,{mesh,pose}] of instances){
        if(staged.has(id)){mesh.visible=false;continue;}
        const u=mesh.material.uniforms,offset=pose.offsetMeters!;
        const center=u.centerInView.value as Vector3;
        const localToView=u.localToView.value as Matrix3;
        center.set(...relativeSystemPosition(pose.position,observer,offset)).applyMatrix3(worldToView);
        q.set(...pose.rotation!);
        rotation.setFromMatrix4(rotation4.makeRotationFromQuaternion(q));
        localToView.multiplyMatrices(worldToView,rotation);
        const sphere=mesh.geometry.boundingSphere!;
        bounds.center.copy(sphere.center).applyMatrix3(localToView).multiplyScalar(1/metersPerSystemUnit).add(center);
        bounds.radius=sphere.radius/metersPerSystemUnit;
        mesh.visible=frustum.intersectsSphere(bounds);
        if(!mesh.visible)continue;
        visible.push(mesh);
        nearest=Math.min(nearest,-bounds.center.z-bounds.radius);
        farthest=Math.max(farthest,-bounds.center.z+bounds.radius);
        u.perspectiveView.value=camera.projectionMatrix.elements[15]===0;
        mesh.position.set(...pose.position);
        for(let i=0;i<2;i++){
          const light=lights[i],direction=u.sunDirection.value[i] as Vector3,flux=u.sunlight.value[i] as Vector3;
          if(!light||light.irradiance<=0){flux.setScalar(0);direction.set(0,0,1);continue;}
          delta.set(light.position[0]-pose.position[0]-offset[0]/metersPerSystemUnit,
            light.position[1]-pose.position[1]-offset[1]/metersPerSystemUnit,
            light.position[2]-pose.position[2]-offset[2]/metersPerSystemUnit);
          const distance=delta.length();
          if(distance===0){flux.setScalar(0);direction.set(0,0,1);continue;}
          direction.copy(delta).applyMatrix3(worldToView).normalize();
          const visible=casters.length?stellarVisibility(pose.position,[offset[0]/metersPerSystemUnit,offset[1]/metersPerSystemUnit,offset[2]/metersPerSystemUnit],light,casters):1;
          flux.set(...light.color).multiplyScalar(visible*light.irradiance/Math.max(distance*distance,1e-8));
        }
      }
      return pending;
    },
    renderGeometry(renderer:WebGLRenderer,camera:PerspectiveCamera|OrthographicCamera,celestialNear:number,
      medium?:LocalAtmosphere,stellarNear=-Infinity){
      const range=chooseLocalDepthRange(camera,{near:nearest,far:farthest},celestialNear,camera instanceof PerspectiveCamera);
      if(!range){
        if(!medium||!visible.length||farthest>=stellarNear){renderer.render(scene,camera);return false;}
        // Draw opaque local objects after the legacy atmospheric shell. The
        // object's own shader evaluates just its camera-to-surface segment.
        // Preserve opaque celestial depth; do not clear it or sample HDR.
        const autoClear=renderer.autoClear,signature=JSON.stringify(medium.defines);
        const prepared: {mesh:Mesh<BufferGeometry,ShaderMaterial>;base:ShaderMaterial;segment:ShaderMaterial}[]=[];
        for(const mesh of visible){const instance=instances.get(mesh.name)!;prepared.push({mesh,base:mesh.material,segment:segmentMaterial(instance,medium,signature)});}
        try{
          for(const item of prepared)nearScene.add(item.mesh);
          renderer.render(scene,camera);
          renderer.autoClear=false;
          for(const item of prepared)item.mesh.material=item.segment;
          renderer.render(nearScene,camera);
        }finally{
          renderer.autoClear=autoClear;
          for(const item of prepared){item.mesh.material=item.base;scene.add(item.mesh);}
        }
        return false;
      }
      // Move only visible local meshes. The far scene keeps its established
      // projection and optical composition. No depth readback or color clear.
      const nearCamera=camera instanceof PerspectiveCamera?nearPerspective:nearOrthographic;
      if(camera instanceof PerspectiveCamera)nearPerspective.copy(camera);
      else nearOrthographic.copy(camera);
      nearCamera.near=range.near;nearCamera.far=range.far;nearCamera.updateProjectionMatrix();
      const autoClear=renderer.autoClear;
      try{
        for(const mesh of visible)nearScene.add(mesh);
        renderer.render(scene,camera);
        renderer.autoClear=false;
        renderer.clearDepth();
        renderer.render(nearScene,nearCamera);
      }finally{
        renderer.autoClear=autoClear;
        for(const mesh of visible)scene.add(mesh);
      }
      return true;
    },
    dispose,
  };
}
