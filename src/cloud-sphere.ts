import { advectMixWasm } from './surface-wasm';
import { transportCloudFields } from './cloud-transport';
// Gnomonic cubed sphere. All finite-volume cells are bounded, including
// both poles. Coordinates match the existing south-positive texture atlas.
type V = readonly [number,number,number];
const dot = (a:V,b:V) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross = (a:V,b:V):V => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm = (a:V):V => {const l=Math.hypot(...a);return [a[0]/l,a[1]/l,a[2]/l];};
const clamp=(x:number,a:number,b:number)=>Math.min(b,Math.max(a,x));
function cube(face:number,u:number,v:number):V {
  switch(face){case 0:return [1,u,v];case 1:return [-1,u,v];case 2:return [u,1,v];case 3:return [u,-1,v];case 4:return [u,v,1];default:return [u,v,-1];}
}
function faceUv(p:V):[number,number,number] {
  const [x,y,z]=p,a=Math.abs(x),b=Math.abs(y),c=Math.abs(z);
  if(a>=b&&a>=c)return [x>=0?0:1,y/a,z/a];
  if(b>=c)return [y>=0?2:3,x/b,z/b];
  return [z>=0?4:5,x/c,y/c];
}
const cornerIntegral=(u:number,v:number)=>Math.atan2(u*v,Math.sqrt(1+u*u+v*v));
type Edge={i:number;j:number;length:number;normal:V};
export interface CloudSphere {
  n:number; count:number; points:V[]; east:V[]; south:V[]; area:Float64Array; edges:Edge[];
  neighbors:Int32Array; gx:Float64Array; gy:Float64Array;
}
const meshes=new Map<number,CloudSphere>();
export function cloudSphere(n:number):CloudSphere{
  if(!Number.isInteger(n)||n<4||n>128)throw new RangeError('Invalid cube resolution');
  const cached=meshes.get(n);if(cached)return cached;
  const count=6*n*n, points:V[]=[],east:V[]=[],south:V[]=[],area=new Float64Array(count);
  const edges:Edge[]=[],pending=new Map<string,{i:number;a:V;b:V}>();
  const adj:number[][]=Array.from({length:count},()=>[]);
  const key=(p:V)=>p.join(',');
  const corner=(face:number,i:number,j:number):V=>{
    const p=cube(face,-n+2*i,-n+2*j);
    return face<2?[p[0]*n,p[1],p[2]]:face<4?[p[0],p[1]*n,p[2]]:[p[0],p[1],p[2]*n];
  };
  for(let face=0;face<6;face++)for(let row=0;row<n;row++)for(let col=0;col<n;col++){
    const i=points.length,u=-1+2*col/n,v=-1+2*row/n,d=2/n;
    const p=norm(cube(face,u+d/2,v+d/2));points.push(p);
    const e=norm([-p[2],0,p[0]]);east.push(e);south.push(norm(cross(e,p)));
    area[i]=cornerIntegral(u+d,v+d)-cornerIntegral(u,v+d)-cornerIntegral(u+d,v)+cornerIntegral(u,v);
    const corners=[corner(face,col,row),corner(face,col+1,row),corner(face,col+1,row+1),corner(face,col,row+1)];
    for(let k=0;k<4;k++){
      const a=corners[k],b=corners[(k+1)%4],id=[key(a),key(b)].sort().join('|');
      const other=pending.get(id);
      if(!other){pending.set(id,{i,a,b});continue;}
      pending.delete(id);
      const A=norm(a),B=norm(b),j=other.i;
      let normal=norm(cross(A,B));
      if(dot(normal,p)<dot(normal,points[j]))normal=[-normal[0],-normal[1],-normal[2]];
      edges.push({i:j,j:i,length:Math.acos(clamp(dot(A,B),-1,1)),normal});
      adj[i].push(j);adj[j].push(i);
    }
  }
  if(pending.size||adj.some(a=>a.length!==4))throw new Error('Unclosed spherical mesh');
  // Least-squares tangent gradient from the four adjacent cell centers.
  const neighbors=new Int32Array(count*4),gx=new Float64Array(count*4),gy=new Float64Array(count*4);
  for(let i=0;i<count;i++){
    const dx=adj[i].map(j=>dot(points[j],east[i])),dy=adj[i].map(j=>dot(points[j],south[i]));
    let xx=0,xy=0,yy=0;
    for(let k=0;k<4;k++){xx+=dx[k]*dx[k];xy+=dx[k]*dy[k];yy+=dy[k]*dy[k];}
    const det=xx*yy-xy*xy;
    for(let k=0;k<4;k++){
      const at=4*i+k;neighbors[at]=adj[i][k];gx[at]=(yy*dx[k]-xy*dy[k])/det;gy[at]=(xx*dy[k]-xy*dx[k])/det;
    }
  }
  const mesh={n,count,points,east,south,area,edges,neighbors,gx,gy};
  if(meshes.size>=4)meshes.delete(meshes.keys().next().value!);
  meshes.set(n,mesh);return mesh;
}
export function sphereGradient(mesh:CloudSphere,field:ArrayLike<number>,i:number):[number,number]{
  let x=0,y=0;for(let k=0;k<4;k++){const a=4*i+k,d=field[mesh.neighbors[a]]-field[i];x+=d*mesh.gx[a];y+=d*mesh.gy[a];}return [x,y];
}
export interface SphereFlux {
  revision:number;
  area:Float64Array;donor:Int32Array;receiver:Int32Array;fraction:Float64Array;received:Float64Array;outgoing:Float64Array;
}
export function makeSphereFlux(mesh:CloudSphere):SphereFlux{
  const n=mesh.edges.length;return {revision:0,area:mesh.area,donor:new Int32Array(n),receiver:new Int32Array(n),fraction:new Float64Array(n),received:new Float64Array(mesh.count),outgoing:new Float64Array(mesh.count)};
}
export function updateSphereFlux(mesh:CloudSphere,t:SphereFlux,east:Float64Array,south:Float64Array,radius:number,dt:number){
  t.revision++;
  t.outgoing.fill(0);t.received.fill(1);
  for(let k=0;k<mesh.edges.length;k++){
    const {i,j,length,normal}=mesh.edges[k];
    const speed=.5*(east[i]*dot(mesh.east[i],normal)+south[i]*dot(mesh.south[i],normal)+east[j]*dot(mesh.east[j],normal)+south[j]*dot(mesh.south[j],normal));
    const a=speed>=0?i:j,b=speed>=0?j:i;
    t.donor[k]=a;t.receiver[k]=b;
    t.fraction[k]=Math.abs(speed)*dt*length/(radius*t.area[a]);t.outgoing[a]+=t.fraction[k];
  }
  for(let k=0;k<t.fraction.length;k++){
    const i=t.donor[k],j=t.receiver[k],f=t.fraction[k]*=Math.min(1,.72/Math.max(1e-15,t.outgoing[i]));
    t.received[i]-=f;t.received[j]+=f*t.area[i]/t.area[j];
  }
}
function cellAt(n:number,p:V){
  const [face,u,v]=faceUv(p);
  const col=clamp(Math.floor((u+1)*n/2),0,n-1),row=clamp(Math.floor((v+1)*n/2),0,n-1);
  return (face*n+row)*n+col;
}
// Bilinear reconstruction across cube-face edges using adjacent face samples.
// Lat/lon is only the output format for the legacy shader, not the fluid grid.
export function sphereSample(mesh:CloudSphere,p:V){
  const [face,u,v]=faceUv(p),n=mesh.n,a=(u+1)*n/2-.5,b=(v+1)*n/2-.5;
  const i=Math.floor(a),j=Math.floor(b),s=a-i,t=b-j;
  const at=(x:number,y:number)=>cellAt(n,cube(face,-1+2*(x+.5)/n,-1+2*(y+.5)/n));
  return {indices:[at(i,j),at(i+1,j),at(i,j+1),at(i+1,j+1)],weights:[(1-s)*(1-t),s*(1-t),(1-s)*t,s*t]};
}
const maps=new Map<string,{indices:Int32Array;weights:Float32Array}>();
export function sphereAtlasMap(mesh:CloudSphere,width:number,height:number){
  const key=[mesh.n,width,height].join(':'),cached=maps.get(key);if(cached)return cached;
  const indices=new Int32Array(width*height*4),weights=new Float32Array(indices.length);
  for(let row=0;row<height;row++){
    const lat=row/(height-1)*Math.PI-Math.PI/2,y=Math.sin(lat),r=row===0||row===height-1?0:Math.cos(lat);
    for(let col=0;col<width;col++){
      const angle=2*Math.PI*col/width,{indices:a,weights:b}=sphereSample(mesh,[r*Math.cos(angle),y,r*Math.sin(angle)]);
      indices.set(a,4*(row*width+col));weights.set(b,4*(row*width+col));
    }
  }
  const value={indices,weights};if(maps.size>=4)maps.delete(maps.keys().next().value!);maps.set(key,value);return value;
}


// Symmetric exchange of extensive column tracers on each shared edge.
// Non-negative coefficients and a per-cell bound make the diffusion step
// a convex combination, preserving both constants and global mass.
export function sphereMixing(mesh: CloudSphere, strength: number) {
  const sum = new Float64Array(mesh.count), weights = new Float64Array(mesh.edges.length);
  for (let k = 0; k < mesh.edges.length; k++) {
    const {i,j,length} = mesh.edges[k];
    const separation = Math.acos(clamp(dot(mesh.points[i],mesh.points[j]),-1,1));
    const w = length / Math.max(1e-12,separation);
    weights[k]=w; sum[i]+=w/mesh.area[i];sum[j]+=w/mesh.area[j];
  }
  for(let k=0;k<mesh.edges.length;k++){
    const {i,j}=mesh.edges[k];
    weights[k]*=clamp(strength,0,.45)/Math.max(sum[i],sum[j],1e-12);
  }
  return weights;
}
export function mixSphereColumns(mesh:CloudSphere,weights:Float64Array,fields:Float64Array[],scratch:Float64Array[]){
  for(let k=0;k<fields.length;k++)scratch[k].set(fields[k]);
  for(let e=0;e<mesh.edges.length;e++){
    const {i,j}=mesh.edges[e],w=weights[e],a=w/mesh.area[i],b=w/mesh.area[j];
    for(let k=0;k<fields.length;k++){
      const d=fields[k][j]-fields[k][i];
      scratch[k][i]+=a*d;scratch[k][j]-=b*d;
    }
  }
  for(let k=0;k<fields.length;k++)fields[k].set(scratch[k]);
}


// One conservative transport + mixing operation for carrier, deck and
// chemical tracers. The reference path uses the same frozen edge order.
export function advectMixColumns(mesh:CloudSphere,weights:Float64Array,t:SphereFlux,
  fields:Float64Array[],outputs:Float64Array[],scratch:Float64Array[]){
  if(advectMixWasm(mesh,weights,t,fields,outputs))return;
  if(fields.length===3){
    transportCloudFields(t,fields[0],fields[1],fields[2],outputs[0],outputs[1],outputs[2]);
    mixSphereColumns(mesh,weights,outputs,scratch);
    return;
  }
  for(let k=0;k<fields.length;k++)outputs[k].set(fields[k]);
  for(let e=0;e<t.fraction.length;e++){
    const i=t.donor[e],j=t.receiver[e],f=t.fraction[e],ratio=mesh.area[i]/mesh.area[j];
    for(let k=0;k<fields.length;k++){
      const v=fields[k][i]*f;
      outputs[k][i]-=v;outputs[k][j]+=v*ratio;
    }
  }
  mixSphereColumns(mesh,weights,outputs,scratch);
}
