export interface DepthInterval {near:number;far:number;}

// Bounds are positive axial view distances, not Euclidean distances.
// This conservative partition is valid only if every local fragment is
// nearer than every potential celestial fragment. Otherwise share depth.
export function chooseLocalDepthRange(view:DepthInterval,local:DepthInterval,celestialNear:number,perspective:boolean):DepthInterval|undefined{
  if(!Number.isFinite(view.near)||!Number.isFinite(view.far)||view.far<=view.near||
     !Number.isFinite(local.near)||!Number.isFinite(local.far)||local.far<local.near||
     Number.isNaN(celestialNear))return;
  const near=Math.max(view.near,local.near>0?local.near*.5:view.near);
  const far=Math.min(view.far,local.far*1.25);
  if(!(far>near&&local.far<celestialNear&&far<celestialNear))return;
  // Avoid a second pass unless the tighter interval meaningfully improves
  // quantization. For perspective the near plane dominates precision.
  if(perspective?(near<=0||near<2*view.near):(far-near>(view.far-view.near)*.5))return;
  return {near,far};
}
