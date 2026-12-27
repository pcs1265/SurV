import type { Vortex } from './atmospheric-vortices';

// Pairwise advection of finite cores on a sphere. The circulation proxy
// is angular velocity times equal-area core size. For a pair the weighted
// sum of the two position vectors is invariant, so both centers rotate
// about that vector by the same angle, even for opposite circulations.
function rotate(v:Vortex,x:number,y:number,z:number,sin:number,cos:number){
  const projection=(v.x*x+v.y*y+v.z*z)*(1-cos);
  const a=cos*v.x+sin*(y*v.z-z*v.y)+projection*x;
  const b=cos*v.y+sin*(z*v.x-x*v.z)+projection*y;
  const c=cos*v.z+sin*(x*v.y-y*v.x)+projection*z;
  const length=Math.hypot(a,b,c);
  v.x=a/length;v.y=b/length;v.z=c/length;
  const r=Math.hypot(v.x,v.z);
  const u=r?v.x/r:1,w=r?v.z/r:0;
  v.east=[-w,0,u];v.south=[-v.y*u,r,-v.y*w];
}

function interact(a:Vortex,b:Vortex,dt:number){
  const areaA=a.extent/a.aspect,areaB=b.extent/b.aspect;
  if(!(areaA>0&&areaB>0))return;
  const distance=Math.max(0,1-a.x*b.x-a.y*b.y-a.z*b.z);
  const size=areaA+areaB;
  // Compact screening limits the induced flow to neighboring jets.
  const edge=1-distance/(2*size);
  if(edge<=0)return;
  const ga=a.rate*areaA,gb=b.rate*areaB;
  const x=ga*a.x+gb*b.x,y=ga*a.y+gb*b.y,z=ga*a.z+gb*b.z;
  const length=Math.hypot(x,y,z);
  if(!length)return;
  // The local east/south basis has inward normal.
  const angle=-dt*length*edge*edge/(size+distance);
  const s=Math.sin(angle),c=Math.cos(angle);
  rotate(a,x/length,y/length,z/length,s,c);
  rotate(b,x/length,y/length,z/length,s,c);
}

// Symmetric splitting cancels first-order pair ordering bias. Only the
// freshly sampled tracks are changed, never the playback history.
export function interactVortices(field:Vortex[],seconds:number){
  if(!Number.isFinite(seconds))throw new RangeError('Invalid interaction time');
  if(!seconds)return;
  for(let step=0;step<2;step++){
    for(let i=0;i<field.length;i++)for(let j=i+1;j<field.length;j++)
      interact(field[i],field[j],seconds/4);
    for(let i=field.length-2;i>=0;i--)for(let j=field.length-1;j>i;j--)
      interact(field[i],field[j],seconds/4);
  }
}
