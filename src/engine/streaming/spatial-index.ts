import type {Vec3} from '../../space-scene';
import {metersPerSystemUnit} from '../coordinates/space-reference';
import type {ResidencyCandidate} from './local-residency';

type Bounds={min:number[];max:number[]};
type Entry={id:string;bounds:Bounds};
type Node={bounds:Bounds;entries?:Entry[];left?:Node;right?:Node};

function boundsFor(c:ResidencyCandidate):Bounds{
  // Keep offsets out of the absolute anchor: expand around the anchor by
  // their absolute value. A few ULPs of outward padding protect boundary
  // queries even when metre offsets are smaller than a system-unit ULP.
  const radius=c.radiusMeters+Math.max(c.range.enterMeters,c.range.prefetchMeters??0);
  const min:number[]=[],max:number[]=[];
  for(let i=0;i<3;i++){
    const x=c.position[i],extent=(radius+Math.abs(c.offsetMeters?.[i]??0))/metersPerSystemUnit;
    const pad=8*Number.EPSILON*Math.max(1,Math.abs(x),extent);
    min.push(x-extent-pad);max.push(x+extent+pad);
  }
  return {min,max};
}
function contains(b:Bounds,p:Vec3){
  return p.every((x,i)=>x>=b.min[i]&&x<=b.max[i]);
}
function build(entries:Entry[]):Node|undefined{
  if(!entries.length)return;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const {bounds:b} of entries)for(let i=0;i<3;i++){
    min[i]=Math.min(min[i],b.min[i]);max[i]=Math.max(max[i],b.max[i]);
  }
  const bounds={min,max};
  if(entries.length<=8)return {bounds,entries};
  let axis=0;
  for(let i=1;i<3;i++)if(max[i]-min[i]>max[axis]-min[axis])axis=i;
  entries.sort((a,b)=>(a.bounds.min[axis]/2+a.bounds.max[axis]/2)-(b.bounds.min[axis]/2+b.bounds.max[axis]/2));
  const mid=entries.length>>1;
  return {bounds,left:build(entries.slice(0,mid)),right:build(entries.slice(mid))};
}

// Static BVH with a small mutable overlay. A moving ship does not force
// reconstruction of the static catalogue each frame. Dirty entries replace
// their old tree positions, never supplement them with stale results.
export class ResidencySpatialIndex{
  private entries=new Map<string,Entry>();
  private changed=new Set<string>();
  private root:Node|undefined;
  reset(candidates:Iterable<ResidencyCandidate>){
    this.entries.clear();this.changed.clear();
    for(const c of candidates)this.entries.set(c.id,{id:c.id,bounds:boundsFor(c)});
    this.rebuild();
  }
  update(c:ResidencyCandidate){
    this.entries.set(c.id,{id:c.id,bounds:boundsFor(c)});
    this.changed.add(c.id);
  }
  private rebuild(){this.root=build([...this.entries.values()]);this.changed.clear();}
  *query(observer:Vec3):Iterable<string>{
    if(this.changed.size>Math.max(32,this.entries.size/4))this.rebuild();
    const changed=this.changed;
    function* walk(node:Node|undefined):Iterable<string>{
      if(!node||!contains(node.bounds,observer))return;
      if(node.entries){
        for(const entry of node.entries)if(!changed.has(entry.id)&&contains(entry.bounds,observer))yield entry.id;
      }else{yield* walk(node.left);yield* walk(node.right);}
    }
    yield* walk(this.root);
    for(const id of changed){const entry=this.entries.get(id)!;if(contains(entry.bounds,observer))yield id;}
  }
}
