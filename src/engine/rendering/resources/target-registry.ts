// Shared per graphics context. Track physical attachment identity, not
// logical pass names: ping-pong and non-overlapping logical aliases count
// once. Estimates deliberately exclude driver padding and other resources.
export interface PhysicalTarget {
  width:number;
  height:number;
  addEventListener(type:'dispose',listener:()=>void):void;
  removeEventListener(type:'dispose',listener:()=>void):void;
  dispose():void;
}
interface Entry {
  label:string;
  bytes:number;
  version:number;
  onDispose:()=>void;
}
export class TargetRegistry {
  private serial=0;
  private readonly entries=new Map<PhysicalTarget,Entry>();
  version(target:PhysicalTarget){return this.entries.get(target)?.version || undefined;}
  get bytes(){let bytes=0;for(const entry of this.entries.values())bytes+=entry.bytes;return bytes;}
  get count(){return this.entries.size;}
  snapshot(){return [...this.entries.values()].map(({label,bytes,version})=>({label,bytes,version}));}
  invalidate(target:PhysicalTarget){
    const entry=this.entries.get(target);
    if(entry){target.removeEventListener('dispose',entry.onDispose);this.entries.delete(target);}
  }
  publish(target:PhysicalTarget,label:string,bytesPerPixel:number){
    let entry=this.entries.get(target);
    if(!entry){
      const onDispose=()=>this.invalidate(target);
      entry={label,bytes:0,version:0,onDispose};
      this.entries.set(target,entry);target.addEventListener('dispose',onDispose);
    }
    entry.label=label;entry.bytes=target.width*target.height*bytesPerPixel;
    entry.version=++this.serial;
    return entry.version;
  }
  write(target:PhysicalTarget,label:string,bytesPerPixel:number,draw:()=>void,
    sampled:readonly PhysicalTarget[]=[]){
    if(sampled.includes(target))throw new Error('Physical render target feedback: '+label);
    // Keep disposal subscriptions stable on repeated writes; invalidate the
    // content before submitting, and drop the entry only on failure.
    const entry=this.entries.get(target);
    if(entry)entry.version=0;
    try{draw();}catch(error){this.invalidate(target);throw error;}
    return this.publish(target,label,bytesPerPixel);
  }
  release(target:PhysicalTarget){this.invalidate(target);target.dispose();}
}
const registries=new WeakMap<object,TargetRegistry>();
export function targetRegistryFor(renderer:object){
  let registry=registries.get(renderer);
  if(!registry){registry=new TargetRegistry();registries.set(renderer,registry);}
  return registry;
}
