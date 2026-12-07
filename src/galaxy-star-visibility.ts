import type { Vec3 } from './space-scene';

interface Node {
  start: number;
  end: number;
  center: number[];
  half: number[];
  children?: [Node, Node];
}
interface Plane { normal: number[]; absolute: number[]; constant: number }

export function createStarVisibility(positions: readonly number[], backgroundCount: number) {
  const count = positions.length / 3;
  const order = Array.from({ length: count }, (_, i) => i);
  const visible = new Uint8Array(count);
  const indices = count <= 65536 ? new Uint16Array(count) : new Uint32Array(count);
  function build(start: number, end: number): Node | undefined {
    if (end <= start) return undefined;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) for (let axis = 0; axis < 3; axis++) {
      const v = positions[3 * order[i] + axis];
      lo[axis] = Math.min(lo[axis], v);
      hi[axis] = Math.max(hi[axis], v);
    }
    const center = lo.map((v, i) => (v + hi[i]) * .5);
    const half = lo.map((v, i) => (hi[i] - v) * .5);
    const node: Node = { start, end, center, half };
    if (end - start > 32) {
      const axis = half.indexOf(Math.max(...half));
      const sorted = order.slice(start, end).sort((a, b) => positions[3*a+axis] - positions[3*b+axis]);
      for (let i = start; i < end; i++) order[i] = sorted[i-start];
      const mid = (start + end) >> 1;
      node.children = [build(start, mid)!, build(mid, end)!];
    }
    return node;
  }
  // Infinite sky directions and finite positions have different clip
  // coordinates. Their independent trees retain original atlas indices.
  const background = build(0, backgroundCount);
  const finite = build(backgroundCount, count);
  let previousCount = 0;
  const zero: Vec3 = [0,0,0];

  function select(projection: ArrayLike<number>, rotation: ArrayLike<number>,
    origin: Vec3, margin: readonly [number, number]) {
    function plane(axis: number, sign: number, scale: number): Plane {
      const view = [0,1,2].map(i => scale * projection[4*i+3] + sign * projection[4*i+axis]);
      const normal = [0,1,2].map(i => rotation[3*i]*view[0] + rotation[3*i+1]*view[1] + rotation[3*i+2]*view[2]);
      return { normal, absolute: normal.map(Math.abs), constant: scale * projection[15] + sign * projection[12+axis] };
    }
    const lateral = [plane(0,1,1+margin[0]),plane(0,-1,1+margin[0]),
      plane(1,1,1+margin[1]),plane(1,-1,1+margin[1])];
    const full = [...lateral,plane(2,1,1),plane(2,-1,1)];
    let rejected = 0;
    visible.fill(1);
    function visit(node: Node | undefined, observer: Vec3, planes: Plane[], directional: boolean) {
      if (!node) return;
      const x = node.center[0]-observer[0], y = node.center[1]-observer[1], z = node.center[2]-observer[2];
      const [hx,hy,hz] = node.half;
      // Allow for float32 projection, split-position rebasing and
      // cancellation in the rotated GPU coordinates. No false-negative
      // culling at the actual clip plane is intended.
      const magnitude = Math.abs(x)+Math.abs(y)+Math.abs(z)+hx+hy+hz;
      let inside = true;
      for (const p of planes) {
        const n = p.normal, a = p.absolute;
        const value = n[0]*x+n[1]*y+n[2]*z+(directional?0:p.constant);
        const extent = a[0]*hx+a[1]*hy+a[2]*hz;
        // Use a guard based on the original transform scale, not only the
        // potentially cancelled plane normal (especially at the far plane).
        const guard = 1e-7 + 2e-5 * (magnitude+1) * Math.max(1,Math.abs(projection[0]),Math.abs(projection[5]),Math.abs(projection[10]));
        if (value+extent < -guard) {
          rejected += node.end-node.start;
          for (let i=node.start;i<node.end;i++) visible[order[i]]=0;
          return;
        }
        if (value-extent < guard) inside=false;
      }
      if (!inside && node.children) {
        visit(node.children[0],observer,planes,directional);
        visit(node.children[1],observer,planes,directional);
      }
    }
    visit(background,zero,lateral,true);
    visit(finite,origin,full,false);
    // For small savings avoid uploading a new index buffer; the vertex
    // shader retains its original exact per-point visibility check.
    if (rejected < count*.25) return { count, indexed: false, changed: false };
    let cursor=0, changed=false;
    for(let i=0;i<count;i++) if(visible[i]){
      if(indices[cursor]!==i){indices[cursor]=i;changed=true;}
      cursor++;
    }
    changed ||= cursor>previousCount;
    previousCount=cursor;
    return {count:cursor,indexed:true,changed};
  }
  return { indices, count, select };
}
