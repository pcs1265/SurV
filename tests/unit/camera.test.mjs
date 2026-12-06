import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sameSpaceCamera,snapshotSpaceCamera} from '../../src/space-camera-cache.ts';
import {approach,approachMap,approachOrbit,cameraBlend,cameraEasing,nearestAngle,smoothStep,smootherStep,orbitSensitivity} from '../../src/camera-motion.ts';
import {createGalaxyFrame,galaxyProjection,galaxyFocalLength,moveGalaxyCamera,fitGalaxyFrame,galaxyScale} from '../../src/galaxy-camera.ts';
import {mapMinZoom,mapMaxZoom,mapPoint,mapPinch,mapWheelFactor,arrowPan} from '../../src/map-motion.ts';

const close=(a,b,tolerance=1e-8)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);
test('camera snapshots own all inputs and compare every projection parameter',()=>{
  const pose={projection:'perspective',position:[1,2,3],target:[0,0,0],near:.01,far:100,verticalFov:48};
  const saved=snapshotSpaceCamera(pose);
  assert.ok(sameSpaceCamera(pose,saved));
  for(const change of [{position:[1,2,4]},{target:[0,1,0]},{near:.02},{far:101},{up:[1,0,0]},{center:[.6,.5]},{verticalFov:49}]){
    assert.equal(sameSpaceCamera(saved,{...pose,...change}),false);
  }
  pose.position[0]=9;assert.equal(saved.position[0],1);assert.equal(sameSpaceCamera(saved,pose),false);
  const ortho={...pose,projection:'orthographic',bounds:{left:-2,right:2,top:1,bottom:-1}};
  const copy=snapshotSpaceCamera(ortho);
  assert.ok(sameSpaceCamera(copy,ortho));assert.equal(sameSpaceCamera(copy,saved),false);
  for(const field of Object.keys(ortho.bounds))assert.equal(sameSpaceCamera(copy,{...ortho,bounds:{...ortho.bounds,[field]:3}}),false);
  ortho.bounds.left=-4;assert.equal(copy.bounds.left,-2);
});
test('camera animation settles without overshoot and wraps angles by the shortest path',()=>{
  assert.equal(cameraBlend(0),0);assert.equal(cameraBlend(1000),cameraBlend(65));
  assert.equal(approach(2,2.000001,.2),2.000001);
  assert.equal(approach(0,10,.5),5);
  close(nearestAngle(Math.PI-.1,-Math.PI+.1),Math.PI+.1);
  assert.deepEqual(approachOrbit({longitude:0,latitude:0},{longitude:1,latitude:-1},.5),{longitude:.5,latitude:-.5});
  for(const fn of [smoothStep,smootherStep]){assert.equal(fn(0),0);assert.equal(fn(1),1);close(fn(.5),.5);}
  const ease=cameraEasing(100);assert.ok(ease(30)<ease(30));assert.equal(ease(100),1);
  assert.equal(orbitSensitivity(0,200),3);
  const goal={longitude:.2,latitude:.3,pivot:[10,20,30],zoom:2};
  let state={longitude:0,latitude:0,pivot:[0,0,0],zoom:1};
  assert.equal(approachMap(state,goal,1,1000),goal);
  for(let i=0;i<200;i++)state=approachMap(state,goal,cameraBlend(16),1000);
  assert.equal(state,goal);
});
test('galaxy pointer-centred zoom preserves its depth-plane anchor and fitted projection',()=>{
  const controls={longitude:.24,latitude:.88,zoom:1,pivot:[120,-40,200]};
  const width=640,height=480,anchor={x:.21,y:-.18};
  const frame=createGalaxyFrame(controls,width,height),focal=galaxyFocalLength(height,frame.verticalFov);
  const d=Math.hypot(...controls.pivot.map((v,i)=>v-frame.position[i]));
  const [a,b,c]=frame.forward,[x,y,z]=frame.up,right=[b*z-c*y,c*x-a*z,a*y-b*x];
  const point=controls.pivot.map((v,i)=>v+right[i]*anchor.x*width*d/focal-frame.up[i]*anchor.y*height*d/focal);
  const next=moveGalaxyCamera(controls,width,height,1.8,anchor);
  const projected=galaxyProjection(createGalaxyFrame(next,width,height))(point);
  close(projected.x,(.5+anchor.x)*width);close(projected.y,(.5+anchor.y)*height);
  const original=galaxyProjection(frame)(point),fitted=galaxyProjection(fitGalaxyFrame(frame,900,700))(point);
  close(original.x,fitted.x);close(original.y,fitted.y);
  assert.equal(galaxyProjection(frame)(frame.position),undefined);
  assert.ok(galaxyScale(frame,point)>0);
  assert.equal(moveGalaxyCamera(controls,width,height,1e6).zoom,mapMaxZoom);
  assert.equal(moveGalaxyCamera(controls,width,height,1e-6).zoom,mapMinZoom);
});
test('pointer and wheel inputs normalize coordinates and units',()=>{
  const element={getBoundingClientRect:()=>({left:10,top:20,width:200,height:100})};
  assert.deepEqual(mapPoint(element,110,70),{x:0,y:0});
  assert.deepEqual(mapPinch(element,[{x:60,y:70},{x:160,y:70}]),{midpoint:{x:0,y:0},distance:100});
  close(mapWheelFactor({deltaMode:1,deltaY:1},100),mapWheelFactor({deltaMode:0,deltaY:16},100));
  close(mapWheelFactor({deltaMode:2,deltaY:1},100),mapWheelFactor({deltaMode:0,deltaY:100},100));
  close(mapWheelFactor({deltaMode:0,deltaY:-1e6},100),Math.exp(1.4));
  for(const key of ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'])assert.ok(arrowPan(key));
  assert.equal(arrowPan('Escape'),undefined);
});
