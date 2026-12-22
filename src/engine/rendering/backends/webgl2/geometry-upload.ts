import {Mesh,Scene,OrthographicCamera,ShaderMaterial,WebGLRenderTarget,type BufferGeometry,type WebGLRenderer} from 'three';

// Three exposes texture initialization, but geometry buffers are created
// on render. Use an isolated offscreen draw to trigger the normal backend
// upload path. Degenerate clip positions generate no visible fragments.
// This warms geometry buffers, not the production optical shader variants.
export function createGeometryUploader(renderer:WebGLRenderer){
  const scene=new Scene(),camera=new OrthographicCamera();
  let target:WebGLRenderTarget|undefined,material:ShaderMaterial|undefined;
  return {
    upload(geometry:BufferGeometry){
      if(!target)target=new WebGLRenderTarget(1,1,{depthBuffer:false,stencilBuffer:false});
      if(!material)material=new ShaderMaterial({
        depthTest:false,depthWrite:false,colorWrite:false,toneMapped:false,
        vertexShader:'void main(){gl_Position=vec4(0.0,0.0,0.0,1.0);}',
        fragmentShader:'void main(){gl_FragColor=vec4(0.0);}',
      });
      const mesh=new Mesh(geometry,material);mesh.frustumCulled=false;
      const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),mip=renderer.getActiveMipmapLevel();
      const autoClear=renderer.autoClear;
      scene.add(mesh);
      try{
        renderer.autoClear=false;
        renderer.setRenderTarget(target);
        renderer.render(scene,camera);
      }finally{
        scene.remove(mesh);
        renderer.autoClear=autoClear;
        renderer.setRenderTarget(previous,face,mip);
      }
    },
    dispose(){target?.dispose();material?.dispose();target=material=undefined;},
  };
}
