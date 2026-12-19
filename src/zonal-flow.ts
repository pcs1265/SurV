import { noise, fractalNoise, TAU } from './spherical-noise';
import type { PhysicalSurface } from './planet-formation';

// Angular jet spacing is twice the equatorial Rhines length. A full
// wavelength spans a prograde and retrograde pair.
export function zonalFlow(model: PhysicalSurface) {
  const radius = model.radiusKm * 1000;
  const { speed, omega } = model.climate;
  const inverseLength = Math.sqrt(2 * omega * radius / speed);
  return { waveNumber: .68 * Math.PI * inverseLength, drift: speed * 3600 / (TAU * radius),
    coherence: inverseLength ** 2 / (inverseLength ** 2 + 12) };
}

// Deep circulation sets both the visible deck and the lifting of condensates.
// Sample in geographic coordinates so different chemicals share the jets.
export function jetAt(x: number, y: number, z: number, seed: number, flow: ReturnType<typeof zonalFlow>) {
  const { waveNumber, coherence } = flow;
  const horizontal = Math.sqrt(Math.max(0, 1-y*y));
  const scale = Math.max(1, waveNumber * .32);
  const wave = noise(scale*x, scale*y, scale*z, seed+612) - .5;
  const phase = waveNumber * Math.asin(y) + 1.3*wave*horizontal + 1.75*noise(0,y*scale,0,seed+31);
  const shear = coherence * Math.sin(phase) * horizontal;
  const ascent = coherence * Math.cos(phase);
  return { phase, shear, ascent, scale, wave };
}

export function deckPoint(x: number, y: number, z: number, seed: number, flow: ReturnType<typeof zonalFlow>) {
  const { phase, shear, ascent, scale, wave } = jetAt(x, y, z, seed, flow);
  const angle = 4 * shear / scale;
  const a = x*Math.cos(angle)-z*Math.sin(angle), c = z*Math.cos(angle)+x*Math.sin(angle);
  const eddy = fractalNoise(a+wave/scale,y,c-wave/scale,seed+781,scale*1.7)-.5;
  const tracer = fractalNoise(a,y*2.8+eddy/scale,c,seed+93,scale*4)-.5;
  const belt = noise(phase*.8,0,0,seed+149)-.5;
  const filament = Math.cos(phase*3 + eddy*3 + tracer) * flow.coherence;
  // Smaller streaks are folded by the same eddies as the resolved belts.
  const streak = noise(a*scale*9,(y*3.6+(eddy+.35*tracer)/scale)*scale*9,c*scale*9,seed+414)-.5;
  const lift = .31*ascent + .36*flow.coherence*belt + .06*filament + .16*streak;
  return { shear, ascent, shade: .57+lift+.47*eddy+.42*tracer, cloud: .22+.7*lift+.48*tracer+.32*eddy };
}
