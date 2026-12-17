import { seededRandom } from './seeded-random';
import { saturationBar, derivePlanetEnvironment, type PlanetBulk, type PlanetEnvironment } from './planet-formation';
import { condensedRadiusKm } from './planet-dynamics';
import { meanOrbitalFlux } from './planet-insolation';
import { atmosphereOptics, gases } from './atmosphere';
import { cloudyAppearance, surfaceGravity, type Planet } from './planets';
import type { Vec3, PlanetAppearance } from './space-scene';
import { radiansPerDegree } from './celestial-rotation';
import { earthGravityParameter, earthRadiusKm, stellarLuminosity, auInSceneUnits } from './stellar-system';

export interface Moon extends PlanetEnvironment {
  bulk: PlanetBulk;
  massEarth: number;
  id: string;
  name: string;
  code: string;
  parent: Planet;
  radiusKm: number;
  distanceKm: number;
  periodHours: number;
  phase: number;
  appearance: PlanetAppearance;
}

// Annual eclipse duty cycle for a circular orbit in the parent's equator.
// Average shadow arcs over solar longitude, including eclipse-free seasons.
export function shadowFraction(radiusRatio: number, tiltDegrees: number) {
  const tilt = Math.sin(tiltDegrees * radiansPerDegree);
  const edge = Math.sqrt(1 - radiusRatio ** 2);
  let sum = 0;
  for (let i = 0; i < 32; i++) {
    const latitudeSin = tilt * Math.sin((i + .5) * Math.PI / 64);
    const projected = Math.sqrt(1 - latitudeSin ** 2);
    if (projected > edge) sum += Math.acos(edge / projected);
  }
  return sum / (32 * Math.PI);
}

function satelliteBulk(parent: Planet, distanceKm: number, flux: number, random: () => number): PlanetBulk {
  // Small solid bodies accrete a share of the parent's available refractory
  // and icy material. Limit the available mass in a gas-rich disk.
  const disk = parent.massEarth / (1 + parent.massEarth * .65);
  const massEarth = disk * (.001 + .021 * random() ** 2);
  const ratio = parent.radiusKm / distanceKm;
  const cold = 1 / (1 + (flux / .14) ** 1.8);
  const iceFraction = Math.min(.78, cold * (.14 + .58 * random()) + .3 * (parent.bulk?.iceFraction ?? 0));
  const ironFraction = (1 - iceFraction) * (.5 * (parent.bulk?.ironFraction ?? .3) + .32 * random());
  const radiusKm = Math.round(condensedRadiusKm(massEarth, ironFraction, iceFraction));
  // Smooth Jeans escape proxy. Use a warmer upper atmosphere for the
  // mobile inventory and preserve cold-trapped water in the solid crust.
  const equilibrium = 278.3 * flux ** .25;
  const binding = earthGravityParameter * massEarth * 1e6 / radiusKm;
  const retained = (molarMass: number, temperature: number) => {
    const lambda = binding * molarMass / (8314.46 * Math.max(1, temperature));
    return 1 / (1 + (32 / lambda) ** 8);
  };
  const upper = Math.hypot(equilibrium, 820 * flux ** .30);
  const atmosphereRetention = retained(gases.nitrogen.molarMass, upper);
  // A tidal stress proxy affects resurfacing. Circular orbits supply no
  // sustained eccentricity heating to the energy budget.
  const stress = parent.massEarth / massEarth * (radiusKm / distanceKm) ** 3;
  const activity = Math.min(1, .25 * radiusKm / 3000 + .65 * stress / (stress + .002));
  // Ice below the sublimation front survives even when a gas column
  // escapes. Smoothly limit this contribution as sublimation increases.
  const trappedIce = 1 / (1 + saturationBar('water', Math.max(1, equilibrium)) / 1e-10);
  const exposed = iceFraction * (.25 + .75 * random()) * (1 - ratio);
  return { radiusKm, massEarth, ironFraction, iceFraction, envelopeFraction: 0,
    atmosphereRetention, activity, oxidation: random(),
    outgassing: 10 ** (-7 + 2.6 * random()) * (.1 + activity),
    volatileInventory: {
      water: exposed * (trappedIce + (1 - trappedIce) * retained(gases.water.molarMass, upper)),
      ammonia: .18 * exposed * random() * retained(gases.ammonia.molarMass, upper),
      methane: .22 * exposed * random() * retained(gases.methane.molarMass, upper),
      carbonDioxide: .14 * random() * (exposed + atmosphereRetention) * retained(gases.carbonDioxide.molarMass, upper),
    },
  };
}

// Rotate from the local equator through the axial tilt and then the orbital plane.
function orient([x, y, z]: Vec3, tilt: number, azimuth: number): Vec3 {
  const a = tilt * radiansPerDegree, b = azimuth * radiansPerDegree;
  const depth = y * Math.sin(a) + z * Math.cos(a);
  return [x * Math.cos(b) + depth * Math.sin(b), y * Math.cos(a) - z * Math.sin(a),
    depth * Math.cos(b) - x * Math.sin(b)];
}

export function moonBasis(moon: Moon, hours: number): readonly [Vec3, Vec3] {
  const { spin, orbit } = moon.parent;
  const angle = moon.phase + 2 * Math.PI * (hours % moon.periodHours) / moon.periodHours;
  const radius = moon.distanceKm / earthRadiusKm;
  const x = radius * Math.cos(angle), z = -radius * Math.sin(angle);
  const world = (v: Vec3) => orient(orient(v, spin.tiltDegrees, spin.azimuthDegrees),
    orbit.inclinationDegrees, orbit.ascendingNodeDegrees);
  return [world([x, 0, z]), world([z, 0, -x])];
}

export function satellites(parent: Planet, hostMassSolar: number, luminosity = stellarLuminosity) {
  const { orbit, massEarth, radiusKm, appearance } = parent;
  const seed = Math.abs(appearance.seed);
  const giant = appearance.physical?.body.buried ?? false;
  const hillKm = orbit.semiMajorAxisAu * auInSceneUnits * earthRadiusKm * (1 - orbit.eccentricity)
    * Math.cbrt(massEarth / (3 * hostMassSolar * 332946));
  const limit = hillKm * .35 / radiusKm;
  const icy = (parent.bulk?.iceFraction ?? 0) > .5;
  const ring = limit > 2.4 && (giant || icy)
    ? { seed, inner: 1.28, outer: giant ? 2.34 : 1.86, opticalDepth: giant ? 1.1 : .43,
      // Full vertical extent in planet radii, including the diffuse dust layer.
      thickness: (giant ? 12 : 2) / radiusKm } : undefined;
  const count = giant ? 3 : icy || seed % 3 === 0 ? 1 : 0;
  const moons: Moon[] = [];
  for (let i = 0; i < count; i++) {
    const distanceKm = radiusKm * (giant ? 3.6 : 4.8) * 1.83 ** i;
    if (distanceKm > limit * radiusKm) break;
    const code = parent.code + '-' + String.fromCharCode(97 + i);
    const random = seededRandom(seed ^ Math.imul(i + 1, 0x9e3779b1));
    const surfaceSeed = Math.floor(random() * 0x7fffffff);
    const periodHours = 2 * Math.PI * Math.sqrt(distanceKm ** 3 / (earthGravityParameter * massEarth)) / 3600;
    const tiltDegrees = parent.spin.tiltDegrees;
    const incident = luminosity * (1 - shadowFraction(radiusKm / distanceKm, tiltDegrees));
    const flux = meanOrbitalFlux(incident, orbit.semiMajorAxisAu, orbit.eccentricity);
    const bulk = satelliteBulk(parent, distanceKm, flux, random);
    // Synchronous to the parent, so stellar illumination still cycles.
    const environment = derivePlanetEnvironment(bulk, incident, orbit.semiMajorAxisAu, surfaceSeed,
      periodHours, { eccentricity: orbit.eccentricity, tiltDegrees });
    const body = { ...environment, bulk, radiusKm: bulk.radiusKm, massEarth: bulk.massEarth };
    const optics = atmosphereOptics(body.atmosphere, surfaceGravity(body), body.temperatureC, bulk.radiusKm);
    // Omit optically negligible exospheres where a hydrostatic column is unbound.
    const appearance = optics.molecules.scaleHeight >= .1
      ? environment.appearance : cloudyAppearance(body, optics, periodHours);
    moons.push({
      ...body, appearance, type: '자연 위성 · ' + environment.type,
      id: parent.id + '-moon-' + (i + 1), name: parent.name + ' ' + ['I', 'II', 'III'][i],
      code, parent, distanceKm, periodHours,
      phase: (seed * 1.37 + i * 2.4) % (2 * Math.PI),
    });
  }
  return { moons, ring };
}
