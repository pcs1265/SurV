import type { SpaceCamera, Vec3 } from './space-scene';
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v,i)=>v===b[i]);
const defaultUp: Vec3 = [0,1,0];
const defaultCenter = [.5,.5] as const;

export function sameSpaceCamera(a: SpaceCamera, b: SpaceCamera) {
  if (a.projection !== b.projection || a.near !== b.near || a.far !== b.far
    || !same(a.position,b.position) || !same(a.target,b.target)
    || !same(a.up ?? defaultUp,b.up ?? defaultUp)) return false;
  if (a.projection === 'perspective' && b.projection === 'perspective') {
    return a.verticalFov === b.verticalFov && same(a.center ?? defaultCenter,b.center ?? defaultCenter);
  }
  if (a.projection === 'orthographic' && b.projection === 'orthographic') {
    const x=a.bounds,y=b.bounds;
    return x.left===y.left&&x.right===y.right&&x.top===y.top&&x.bottom===y.bottom;
  }
  return false;
}

// Caller-owned camera objects may be reused or mutated. Keep an owned
// snapshot so later equality checks cannot accidentally compare aliases.
export function snapshotSpaceCamera(view: SpaceCamera): SpaceCamera {
  const pose={position:[...view.position] as Vec3,target:[...view.target] as Vec3,
    up:[...(view.up ?? defaultUp)] as Vec3,near:view.near,far:view.far};
  return view.projection==='perspective'
    ? {...pose,projection:'perspective',verticalFov:view.verticalFov,center:[...(view.center ?? defaultCenter)] as const}
    : {...pose,projection:'orthographic',bounds:{...view.bounds}};
}
