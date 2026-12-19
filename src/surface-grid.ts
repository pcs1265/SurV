// Unit sphere geometry shared across bodies. Scale area by R² and arc by R.
export function surfaceGrid(level = 5) {
  if (!Number.isInteger(level) || level < 0 || level > 6) throw new RangeError('Invalid subdivision');
  const n = 10 * 4**level + 2;
  const field = () => new Float64Array(n);
  const x = field(), y = field(), z = field(), area = field();
  let size = 0;
  function vertex(a: number, b: number, c: number) {
    const r = Math.hypot(a,b,c);
    x[size] = a/r; y[size] = b/r; z[size] = c/r;
    return size++;
  }
  const phi = (1+Math.sqrt(5))/2;
  for (const a of [-1,1]) for (const b of [-phi,phi]) {
    vertex(0,a,b); vertex(a,b,0); vertex(b,0,a);
  }
  const dot = (i:number,j:number) => x[i]*x[j]+y[i]*y[j]+z[i]*z[j];
  const det = (i:number,j:number,a:number,b:number,c:number) =>
    a*(y[i]*z[j]-z[i]*y[j])+b*(z[i]*x[j]-x[i]*z[j])+c*(x[i]*y[j]-y[i]*x[j]);
  let faces = new Uint16Array(60), t = 0;
  for (let i=0;i<12;i++) for (let j=i+1;j<12;j++) for (let k=j+1;k<12;k++) {
    if (Math.min(dot(i,j),dot(j,k),dot(k,i)) < 0) continue;
    faces.set(det(i,j,x[k],y[k],z[k])>0 ? [i,j,k] : [i,k,j],t);
    t+=3;
  }
  const levels = [faces];
  for (let l=0;l<level;l++) {
    const mids = new Map<number,number>();
    function midpoint(i:number,j:number) {
      const key = Math.min(i,j)*n + Math.max(i,j);
      let m = mids.get(key);
      if (m === undefined) {
        m = vertex(x[i]+x[j],y[i]+y[j],z[i]+z[j]);
        mids.set(key,m);
      }
      return m;
    }
    const next = new Uint16Array(faces.length*4);
    for (let f=0;f<faces.length;f+=3) {
      const i=faces[f], j=faces[f+1], k=faces[f+2];
      const a=midpoint(i,j), b=midpoint(j,k), c=midpoint(k,i);
      next.set([i,a,c, a,j,b, c,b,k, a,b,c],4*f);
    }
    levels.push(faces=next);
  }
  const from = new Uint16Array(3*n-6), to = new Uint16Array(from.length);
  const arc = new Float64Array(from.length);
  let e = 0;
  function link(i:number,j:number) {
    if (i<j) {
      from[e]=i; to[e]=j; arc[e++]=Math.acos(dot(i,j));
    }
  }
  for (let f=0;f<faces.length;f+=3) {
    const i=faces[f], j=faces[f+1], k=faces[f+2];
    const share = 2/3*Math.atan2(det(i,j,x[k],y[k],z[k]),1+dot(i,j)+dot(j,k)+dot(k,i));
    area[i]+=share; area[j]+=share; area[k]+=share;
    link(i,j); link(j,k); link(k,i);
  }

  // Descend through great-circle half spaces. Project the ray onto the
  // final planar triangle. Shared edges have identical linear weights.
  function locate(a:number,b:number,c:number) {
    let first=0, i=0,j=0,k=0,u=0,v=0,w=0;
    for (const layer of levels) {
      const end=first+(layer.length===60 ? 60 : 12);
      for (let f=first;f<end;f+=3) {
        i=layer[f]; j=layer[f+1]; k=layer[f+2];
        u=det(j,k,a,b,c);
        if (u < -1e-14) continue;
        v=det(k,i,a,b,c);
        if (v < -1e-14) continue;
        w=det(i,j,a,b,c);
        if (w < -1e-14) continue;
        first=4*f;
        break;
      }
    }
    const sum=u+v+w;
    return {i,j,k,u:u/sum,v:v/sum,w:w/sum};
  }
  // Incident edges for spatially local events such as an eruption.
  const edges=new Int32Array(6*n).fill(-1);
  const degree=new Uint8Array(n);
  for (let edge=0;edge<from.length;edge++) {
    const i=from[edge], j=to[edge];
    edges[6*i+degree[i]++]=edge;
    edges[6*j+degree[j]++]=edge;
  }
  return {n,x,y,z,area,from,to,arc,locate,field,edges};
}

export type SurfaceGrid = ReturnType<typeof surfaceGrid>;
