import { radiansPerDegree, type ReferencePlane } from './celestial-rotation';
import { stellarWind } from './space-weather';
import { rgbWavelengths, type SceneLight, type Vec3 } from './space-scene';

export const earthRadiusKm = 6378.1;
export const standardGravity = 9.80665;
export const earthGravityParameter = 398600.4418;
const auKm = 149597870.7;
const solarRadiusKm = 695700;
const solarTemperatureK = 5772;
export const auInSceneUnits = auKm / earthRadiusKm;

export const star = {
  id: 'star',
  name: '오리온 A',
  type: 'K형 주계열성',
  massSolar: .88,
  radiusSolar: .9,
  temperatureK: 5140,
  ageGyr: 5.2,
  photosphere: {
    spin: { tiltDegrees: 7.2, azimuthDegrees: 32, primeMeridianDegrees: 45, periodHours: 31 * 24 },
    limbDarkening: .64,
    surfaceContrast: .19,
  },
};

export type Star = typeof star;

export const solarRadiusAu = solarRadiusKm / auKm;

export function luminosityOf(centralStar: Star) {
  return centralStar.radiusSolar ** 2 * (centralStar.temperatureK / solarTemperatureK) ** 4;
}

export const stellarLuminosity = luminosityOf(star);

export interface Orbit extends ReferencePlane {
  semiMajorAxisAu: number;
  eccentricity: number;
  periapsisDegrees: number;
  epochMeanAnomalyDegrees: number;
}

export function orbitalPeriodHours(orbit: Orbit, massSolar = star.massSolar) {
  return 365.256 * 24 * Math.sqrt(orbit.semiMajorAxisAu ** 3 / massSolar);
}

export function planetPosition(orbit: Orbit, hours: number, massSolar = star.massSolar): Vec3 {
  return positionAtAnomaly(orbit, eccentricAnomaly(orbit, hours, massSolar));
}

export function orbitalState(orbit: Orbit, hours: number, massSolar: number) {
  const anomaly = eccentricAnomaly(orbit, hours, massSolar);
  const { semiMajorAxisAu, eccentricity } = orbit;
  const rate = 2 * Math.PI / orbitalPeriodHours(orbit, massSolar) / (1 - eccentricity * Math.cos(anomaly));
  const speed = semiMajorAxisAu * auInSceneUnits * rate;
  return {
    position: positionAtAnomaly(orbit, anomaly),
    velocity: orientOrbit(orbit, -speed * Math.sin(anomaly), speed * Math.sqrt(1 - eccentricity ** 2) * Math.cos(anomaly)),
  };
}

function eccentricAnomaly(orbit: Orbit, hours: number, massSolar: number) {
  const period = orbitalPeriodHours(orbit, massSolar);
  const mean = orbit.epochMeanAnomalyDegrees * radiansPerDegree + (hours % period) / period * 2 * Math.PI;
  const { eccentricity: e } = orbit;
  let eccentric = mean;
  for (let step = 0; step < 8; step++) {
    eccentric -= (eccentric - e * Math.sin(eccentric) - mean) / (1 - e * Math.cos(eccentric));
  }
  return eccentric;
}

function positionAtAnomaly(orbit: Orbit, eccentric: number): Vec3 {
  const { eccentricity: e, semiMajorAxisAu: a } = orbit;
  const x = a * (Math.cos(eccentric) - e) * auInSceneUnits;
  const z = a * Math.sqrt(1 - e * e) * Math.sin(eccentric) * auInSceneUnits;
  return orientOrbit(orbit, x, z);
}

function orientOrbit(orbit: Orbit, x: number, z: number): Vec3 {
  const periapsis = orbit.periapsisDegrees * radiansPerDegree;
  const tilt = orbit.inclinationDegrees * radiansPerDegree;
  const node = orbit.ascendingNodeDegrees * radiansPerDegree;
  const alongNode = x * Math.cos(periapsis) - z * Math.sin(periapsis);
  const acrossNode = x * Math.sin(periapsis) + z * Math.cos(periapsis);
  const flat = acrossNode * Math.cos(tilt);
  return [alongNode * Math.cos(node) - flat * Math.sin(node),
    acrossNode * Math.sin(tilt), -alongNode * Math.sin(node) - flat * Math.cos(node)];
}

// Body-centred ellipse basis at the current eccentric anomaly. For an
// angular offset d the relative position is C*(cos(d)-1)+S*sin(d).
// Compute only two vectors instead of hundreds of oriented positions.
export function orbitBasis(orbit: Orbit, hours: number, massSolar: number): readonly [Vec3, Vec3] {
  const anomaly = eccentricAnomaly(orbit, hours, massSolar);
  const a = orbit.semiMajorAxisAu * auInSceneUnits;
  const b = a * Math.sqrt(1 - orbit.eccentricity ** 2);
  const c = Math.cos(anomaly), s = Math.sin(anomaly);
  return [orientOrbit(orbit, a*c, b*s), orientOrbit(orbit, -a*s, b*c)];
}

export function orbitPath(orbit: Orbit, hours: number, massSolar: number): Vec3[] {
  const anomaly = eccentricAnomaly(orbit, hours, massSolar);
  const [x, y, z] = positionAtAnomaly(orbit, anomaly);
  const segments = 160;
  const turn = 2 * Math.PI;
  const step = turn / segments;
  const subdivisions = 32;
  const points: Vec3[] = [[0, 0, 0]];
  function addPoint(offset: number) {
    const [px, py, pz] = positionAtAnomaly(orbit, anomaly + offset);
    points.push([px - x, py - y, pz - z]);
  }
  // Refine the two segments next to the planet, where the map allows close-ups.
  for (let i = 1; i < subdivisions; i++) addPoint(i * step / subdivisions);
  for (let i = 1; i < segments; i++) addPoint(i * step);
  for (let i = subdivisions - 1; i > 0; i--) addPoint(turn - i * step / subdivisions);
  return points;
}
function stellarColor(temperature: number): Vec3 {
  const color = rgbWavelengths.map(wavelength => {
    const c = 1.438776877e7 / wavelength;
    return Math.expm1(c / solarTemperatureK) / Math.expm1(c / temperature);
  });
  const luminance = .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
  return [color[0] / luminance, color[1] / luminance, color[2] / luminance];
}

export function createStellarLight(centralStar = star, position: Vec3 = [0, 0, 0]): SceneLight {
  return {
    position,
    radius: centralStar.radiusSolar * solarRadiusKm / earthRadiusKm,
    color: stellarColor(centralStar.temperatureK),
    wind: stellarWind(centralStar),
    irradiance: luminosityOf(centralStar) * auInSceneUnits ** 2,
    photosphere: centralStar.photosphere,
  };
}
