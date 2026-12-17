import { noise, fractalNoise, TAU } from './spherical-noise';
import type { PhysicalSurface } from './planet-formation';

// Inverse angular Rhines length at the equator and circulation in turns/hour.
export function zonalFlow(model: PhysicalSurface) {
  const radius = model.radiusKm*1000;
  const { speed, omega } = model.climate;
  const waveNumber = Math.sqrt(2*omega*radius/speed);
  return { waveNumber, drift: speed*3600/(TAU*radius), coherence: waveNumber**2/(waveNumber**2+12) };
}

// Differential zonal advection of the deep deck. Sample a warped spherical
// tracer along the shear, with one-dimensional fluctuations in jet spacing.
// No storm list or special longitude is needed.
export function deckPoint(x: number, y: number, z: number, seed: number, flow: ReturnType<typeof zonalFlow>) {
  const { waveNumber, coherence } = flow;
  const horizontal = Math.sqrt(Math.max(0,1-y*y));
  const scale = Math.max(1, waveNumber*.45);
  const wave = noise(scale*x,scale*y,scale*z,seed+612)-.5;
  const phase = waveNumber*Math.asin(y) + .9*wave*horizontal + noise(0,y*scale,0,seed+31);
  const shear = coherence*Math.sin(phase);
  const angle = 3*shear/scale;
  const a = x*Math.cos(angle)-z*Math.sin(angle), c = z*Math.cos(angle)+x*Math.sin(angle);
  const eddy = fractalNoise(a+wave/scale,y,c-wave/scale,seed+781,scale*1.7)-.5;
  const tracer = fractalNoise(a,y*2.8+eddy/scale,c,seed+93,scale*4)-.5;
  const belt = noise(phase*.8,0,0,seed+149)-.5;
  const ascent = coherence*(.33*Math.cos(phase)+.5*belt);
  return { shade: .52+ascent+.64*eddy+.54*tracer, cloud: .13+.48*ascent+.65*tracer+.36*eddy };
}
