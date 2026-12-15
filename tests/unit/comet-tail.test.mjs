import { FrameProjection } from '../../src/render-frame.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Scene,OrthographicCamera,Vector3} from 'three';
import {createCometTail,cometTailSegments} from '../../src/comet-tail.ts';
import {createMinorLayer} from '../../src/minor-layer.ts';

test('tail uses static indexed geometry and anti-stellar illumination',()=>{
  const tail=createCometTail();
  const {geometry,material}=tail.mesh;
  assert.equal(geometry.attributes.position.count,2*(cometTailSegments+1));
  assert.equal(geometry.index.count,6*cometTailSegments);
  const version=geometry.attributes.position.version;
  tail.update([100,0,0],new Vector3(),100,1);
  assert.deepEqual(material.uniforms.direction.value.toArray(),[1,0,0]);
  assert.equal(material.uniforms.tailLength.value,68);
  tail.update([200,0,0],new Vector3(),100,.5);
  assert.equal(material.uniforms.activity.value,.25);
  assert.equal(material.uniforms.tailLength.value,17);
  assert.equal(material.uniforms.opacity.value,.5);
  tail.update([100,0,0],new Vector3(),100,1,[{position:[100,100,0],irradiance:1}]);
  assert.ok(material.uniforms.direction.value.distanceTo(new Vector3(0,-1,0)) < 1e-12);
  assert.equal(geometry.attributes.position.version,version);
  tail.update([0,0,0],new Vector3(),100,1);
  assert.equal(tail.mesh.visible,false);
  let disposed=0;
  geometry.addEventListener('dispose',()=>disposed++);
  material.addEventListener('dispose',()=>disposed++);
  tail.dispose();
  assert.equal(disposed,2);
});

test('comet-only guide renders a ribbon without asteroid point buffers',()=>{
  const layer=createMinorLayer(new Scene(),{value:1},{value:1});
  const camera=new OrthographicCamera(-100,100,100,-100,.1,1000);
  camera.position.z=200; camera.updateMatrixWorld(true);
  let visible=[];
  const renderer={getDrawingBufferSize(v){return v.set(400,400)},getPixelRatio(){return 1},
    render(scene){visible=scene.children.filter(child=>child.visible)}};
  const group={host:'barycenter',annuli:[],centerAt:()=>[0,0,0],
    comet:{positionAt:h=>[100+h,0,0]},tailAxis:100};
  layer.set({targets:[],groups:[group]});
  const projection = new FrameProjection();
  projection.prepare(camera);
  projection.resize(camera, 400, 400);
  assert.equal(layer.draw(renderer,camera,0,1,projection,0),false);
  assert.equal(visible.length,1);
  assert.equal(visible[0].name,'comet-tail-guide');
  assert.equal(visible[0].isMesh,true);
  layer.draw(renderer,camera,10,1,projection,16);
  assert.equal(visible[0].position.x,110);
  layer.clear();
  assert.equal(visible[0].visible,false);
});
