import { sphereGradient, sphereSample, type CloudSphere } from './cloud-sphere';
import { noise, TAU } from './spherical-noise';

// The transported column is a cell average. Reconstruct the shear within
// that column by tracing parcels through the rotational part of the flow.
// Use the curl of a scalar stream function, so converging winds that already
// contributed to condensation do not concentrate the column a second time.
export function cloudShear(mesh: CloudSphere, stream: Float64Array, width: number, height: number,
  speed: number, radius: number, lifetime: number, eddyScale: number, seed: number, jetStrength = 0) {
  const velocity = new Float64Array(3 * mesh.count);
  let power = 0;
  for (let i = 0; i < mesh.count; i++) {
    const [dx, dy] = sphereGradient(mesh, stream, i);
    for (let k = 0; k < 3; k++) {
      velocity[3*i+k] = dy*mesh.east[i][k] - dx*mesh.south[i][k];
    }
    power += (dx*dx + dy*dy) * mesh.area[i];
  }
  const rms = Math.sqrt(power / (2*TAU));
  const travel = Math.min(2.4 / eddyScale, speed*lifetime/radius);
  const steps = Math.max(1, Math.ceil(travel*mesh.n));
  const dt = travel / (steps * Math.max(1e-9, rms));
  const sample = (x: number, y: number, z: number) => {
    const { indices, weights } = sphereSample(mesh, [x,y,z]);
    let u = 0, v = 0, w = 0;
    for (let k = 0; k < 4; k++) {
      const j = 3*indices[k], f = weights[k];
      u += f*velocity[j]; v += f*velocity[j+1]; w += f*velocity[j+2];
    }
    return [u*dt,v*dt,w*dt];
  };
  const count = width*height;
  const indices = new Int32Array(4*count), weights = new Float32Array(4*count);
  const fineA = new Float32Array(count), fineB = new Float32Array(count);
  for (let row = 0; row < height; row++) {
    const lat = (row/(height-1)-.5)*Math.PI;
    const r = row === 0 || row === height-1 ? 0 : Math.cos(lat);
    for (let col = 0; col < width; col++) {
      const angle = TAU*col/width, i = row*width + col;
      let x = r*Math.cos(angle), y = Math.sin(lat), z = r*Math.sin(angle);
      const grainA = noise(x*94,y*94,z*94,seed+991)-.5;
      const grainB = noise(x*94,y*94,z*94,seed+1039)-.5;
      // Midpoint integration avoids spiralling out of a rotating air mass.
      for (let step = 0; step < steps; step++) {
        const [u,v,w] = sample(x,y,z);
        const [a,b,c] = sample(x-.5*u,y-.5*v,z-.5*w);
        const norm = 1/Math.hypot(x-a,y-b,z-c);
        x = (x-a)*norm; y = (y-b)*norm; z = (z-c)*norm;
      }
      const source = sphereSample(mesh,[x,y,z]);
      indices.set(source.indices,4*i);
      weights.set(source.weights,4*i);
      // The deformation of unresolved eddies increases with zonal coherence.
      // Stretch in the east-west direction, fading to isotropy at the poles.
      const stretch = jetStrength * r * r;
      const along = 1 - .45 * stretch;
      x *= along; z *= along; y += 3.5 * jetStrength * y * (1 - y*y / 3);
      const detail = (s: number) => 8*(noise(x*16,y*16,z*16,s)-.5)
        + 5*(noise(x*38,y*38,z*38,s+17)-.5);
      fineA[i] = detail(seed+947) + (2.8-2*stretch)*grainA;
      fineB[i] = detail(seed+1013) + (2.8-2*stretch)*grainB;
    }
  }
  return { indices, weights, fineA, fineB };
}
