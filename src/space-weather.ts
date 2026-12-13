import type { Planet } from './planets';
import type { Star } from './stellar-system';
import type { Vec3 } from './space-scene';
import { hash, TAU } from './spherical-noise';

const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x));

// Illustrative wind pressure relative to the solar wind at 1 AU. Each star
// has one rotation pattern and a deterministic sequence of transient events.
export function stellarWind(star: Star) {
  const period = Math.max(1, star.photosphere.spin.periodHours);
  const seed = Math.round(star.temperatureK * 31 + period * 17 + star.ageGyr * 1000);
  const activity = clamp((600 / period) ** .7 * Math.sqrt(4.6 / Math.max(.1, star.ageGyr)), .25, 4);
  return { period, seed, activity };
}

const stormAmplitude = 18;
const rotationAmplitude = .45;

export function maximumWind(wind: ReturnType<typeof stellarWind>, periapsisAu: number) {
  return (1 + rotationAmplitude + stormAmplitude) * wind.activity / Math.max(.0001, periapsisAu ** 2);
}

export interface WindFlux { pressure: number; coupled: number; transient: number }

export function addWind(flux: WindFlux, wind: ReturnType<typeof stellarWind>, distanceAu: number, hours: number) {
  if (!(distanceAu > 0) || !Number.isFinite(distanceAu + hours)) return;
  const { period, seed, activity } = wind;
  // ~400 km/s transit. Keep pulses inside their windows for continuous
  // playback, including reverse seeks and jumps across many rotations.
  const time = hours - 104 * distanceAu;
  const phase = time / period + hash(7, 0, 0, seed);
  const window = time * Math.sqrt(activity) / 96;
  const event = Math.floor(window);
  const center = .25 + .5 * hash(event, 1, 0, seed);
  const pulse = Math.max(0, 1 - ((window - event - center) / .24) ** 2);
  const storm = stormAmplitude * hash(event, 2, 0, seed) ** 3 * pulse ** 2;
  const scale = activity / Math.max(.0001, distanceAu ** 2);
  const pressure = scale * (1 + rotationAmplitude * Math.sin(TAU * phase) + storm);
  // A varying field orientation gates reconnection even in a dense wind.
  const orientation = clamp(.3 + .65 * Math.sin(TAU * (time / 49 + hash(8, 0, 0, seed)))
    + .25 * Math.sin(TAU * time / 17) + .1 * storm);
  flux.pressure += pressure;
  flux.coupled += pressure * orientation ** 2;
  flux.transient += scale * storm;
}

export function magneticAxis(seed: number) {
  return { tilt: .04 + .46 * hash(11, 0, 0, seed) ** 2, azimuth: TAU * hash(12, 0, 0, seed) };
}

// Unobserved interior conductivity and dynamo efficiency are seeded priors.
// Field in microtesla. Do not consume the orbital generator's random stream.
export function magnetosphere(planet: Planet) {
  const { seed } = planet.appearance;
  const giant = planet.atmosphere.composition.some(g => g.gas === 'hydrogen' && g.percent > 50);
  const spin = clamp(24 / Math.abs(planet.spin.periodHours), .1, 4);
  const efficiency = hash(13, 0, 0, seed);
  const mass = planet.massEarth;
  const dynamo = giant ? 100 * mass ** .32 : 55 * Math.min(1.5, mass ** 1.6);
  const field = planet.fieldMicrotesla ?? dynamo * efficiency ** 3 * Math.sqrt(spin);
  const internal = giant ? clamp(field / 450 * spin * .28, 0, .85) : 0;
  return { field, internal };
}

type Magnetosphere = ReturnType<typeof magnetosphere>;

export function auroralState({ field, internal }: Magnetosphere, flux: WindFlux) {
  // Dipole magnetic pressure falls as r^-6. Map the last closed field
  // line to a footprint, with a finite outer plasma sheet on giants.
  const p = Number.isFinite(flux.pressure) ? Math.max(0, flux.pressure) : 0;
  const standoff = 10 * Math.cbrt(field / 30) / Math.max(.001, p) ** (1 / 6);
  const coupling = clamp((standoff - 1.2) / 3);
  const latitude = Math.acos(1 / Math.sqrt(clamp(.8 * standoff, 2, 18))) * 180 / Math.PI;
  const driven = clamp((Math.sqrt(clamp(flux.coupled, 0, p)) - .92) * .42, 0, 2.5);
  // Weak, diffuse precipitation persists on closed field lines between
  // reconnection events. Its illustrative power vanishes with the wind or
  // a compressed magnetosphere. Giants already have an internal source.
  const quiet = field >= 1 && !internal
    ? .004 * coupling * clamp((standoff - 2) / 5) * p / (1 + p) : 0;
  // Both sources feed the same evolving field in auroraSimulation.
  // Quiet conditions reduce radiance while preserving the local arcs.
  const strength = quiet + (field < 1 ? 0 : coupling * (internal + driven));
  return {
    latitude, strength, quietFraction: strength > 0 ? quiet / strength : 0,
    diffuse: field < 1 ? clamp((Math.min(p, flux.transient) - 8) / 28) : 0,
  };
}

// Visible yields approximate the upper atmosphere from bulk abundances.
// CO2 dissociation supplies atomic O. Methane reduces visible nitrogen
// emission. UV and infrared power is excluded from the RGB budget.
export function auroralOptics(planet: Planet, flux: WindFlux, maximum = Infinity) {
  const { composition, pressureBar } = planet.atmosphere;
  if (!(pressureBar > 0)) return;
  const fraction = (gas: typeof composition[number]['gas']) =>
    (composition.find(g => g.gas === gas)?.percent ?? 0) / 100;
  const hydrogen = fraction('hydrogen') > .5;
  const oxygen = clamp(fraction('oxygen') / .21 + .12 * fraction('carbonDioxide'));
  const nitrogen = clamp(fraction('nitrogen') / .78) / (1 + 30 * fraction('methane'));
  if (!hydrogen && !oxygen && !nitrogen) return;
  const magnetic = magnetosphere(planet);
  if (magnetic.field < 1 ? maximum <= 8 : !magnetic.internal && maximum <= 0) return;
  const state = auroralState(magnetic, flux);
  const column = clamp(pressureBar / .1);
  const green: Vec3 = [.32 * oxygen, oxygen, .035 * oxygen];
  const red: Vec3 = [oxygen, .028 * oxygen, .004 * oxygen];
  const color: Vec3 = hydrogen ? [1, .045, .065] : green;
  if (magnetic.field < 1) {
    // Weak-field precipitation uses the preintegrated glow column. No
    // magnetic curtains or time-dependent weather texture are needed.
    const tint: Vec3 = [color[0] + .25 * nitrogen, color[1] + .04 * nitrogen, color[2] + .7 * nitrogen];
    const radiance = tint.map(c => c * column * 1.2e-7) as [number, number, number];
    return { magnetic, state, diffuse: { altitudeKm: 125, widthKm: 32, zenithRadiance: radiance } };
  }
  const intensity = column * (hydrogen ? 5e-6 : 1.6e-5);
  // Log pressure shift in the stopping column, bounded for thin atmospheres.
  const base = (hydrogen ? 200 : 90) + (hydrogen ? 25 : 7) * clamp(Math.log(pressureBar), -3, 3);
  return { magnetic, state, layer: {
    kind: 'aurora' as const, altitudeKm: base, thicknessKm: hydrogen ? 800 : 335,
    latitude: state.latitude, intensity: intensity * state.strength, peakIntensity: intensity,
    color, upperColor: hydrogen ? color : red, nitrogen,
    spectrum: hydrogen ? 'hydrogen' as const : undefined,
  } };
}
