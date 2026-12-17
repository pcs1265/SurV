import { gases, gasThermodynamics, type PlanetAtmosphere } from './atmosphere';
import type { PlanetBulk } from './planet-formation';

const tau = 2 * Math.PI;
const earthMass = 5.9722e24;
const G = 6.6743e-11;
const solarMass = 1.98847e30;
const au = 149597870700;
const year = 365.256 * 86400;
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

// Energy-limited removal during the active early stellar epoch. The fluence
// is an illustrative prior in the absence of a stellar XUV history.
export function retainedEnvelope(coreEarth: number, radiusKm: number, initialEarth: number, flux: number) {
  if (![coreEarth, radiusKm, initialEarth, flux].every(Number.isFinite)
    || coreEarth <= 0 || radiusKm <= 0 || initialEarth < 0 || flux < 0)
    throw new RangeError('Invalid envelope or irradiation');
  const radius = radiusKm * 1000;
  const absorbed = .12 * Math.PI * radius ** 2 * 1361 * flux * .001 * 1e8 * year;
  const bindingPerKg = G * (coreEarth + initialEarth) * earthMass / radius;
  return Math.max(0, initialEarth - absorbed / bindingPerKg / earthMass);
}

export function interior(bulk: PlanetBulk) {
  const { radiusKm, massEarth, envelopeFraction, activity, iceFraction } = bulk;
  if (![radiusKm, massEarth, activity, iceFraction].every(Number.isFinite)
    || !(radiusKm > 0 && massEarth > 0 && envelopeFraction >= 0 && envelopeFraction < 1))
    throw new RangeError('Invalid body dimensions or envelope');
  const radius = 1000 * radiusKm;
  const gravity = G * earthMass * massEarth / radius ** 2;
  const column = earthMass * massEarth * envelopeFraction / (4 * Math.PI * radius ** 2);
  // Separate the primordial H/He column from outgassed secondary gases.
  const hydrogen = column * .74, helium = column - hydrogen;
  const opticalDepth = 6.02214076e-5 * (hydrogen * gases.hydrogen.rayleigh / gases.hydrogen.molarMass
    + helium * gases.helium.rayleigh / gases.helium.molarMass);
  const transmission = Math.exp(-opticalDepth);
  // Below one 8-bit texel of direct transmission the lower boundary is a
  // photosphere. Above this limit, weight exchange by transmission.
  const buried = transmission < 1/255;
  const internalK = (8 + 15*activity) * (1 + 3.3*envelopeFraction ** .5);
  const strength = (1 - .65*iceFraction) * (1 - .42*activity);
  const reliefScale = clamp(strength * (9.81/gravity) ** .65 * 1.28, .16, 2.8);
  const plateCount = Math.round(clamp(4 + 30*activity*(radiusKm/6371)**.6 * (1-.5*iceFraction), 4, 54));
  return { gravity, hydrogen, helium, transmission, buried, internalK, reliefScale, plateCount };
}

// Constant-Q equilibrium tide. Integrate a bounded angular impulse over an
// assumed system age. At capture use the same mean motion as the orbit.
export function evolvedSpin(bulk: PlanetBulk, axisAu: number, hostSolar: number,
  initialHours: number, tiltDegrees: number, ageYears = 4.5e9) {
  if (![axisAu, hostSolar, initialHours, tiltDegrees, ageYears].every(Number.isFinite)
    || !(axisAu > 0 && hostSolar > 0 && initialHours > 0 && ageYears >= 0))
    throw new RangeError('Invalid orbit or rotation');
  const radius = bulk.radiusKm*1000, mass = bulk.massEarth*earthMass;
  const period = year/3600 * Math.sqrt(axisAu ** 3 / hostSolar);
  const rate = tau / (3600 * initialHours), motion = tau / (3600 * period);
  const k2OverQ = .003 / (1 + 1000*bulk.envelopeFraction);
  const torque = 1.5*k2OverQ*G*(hostSolar*solarMass)**2 * radius**5 / (axisAu*au)**6;
  const change = torque * ageYears * year / (.33*mass*radius**2);
  const tilt = tiltDegrees*Math.PI/180;
  const gap = Math.hypot(rate*Math.sin(tilt), rate*Math.cos(tilt)-motion);
  const fraction = gap > 0 ? clamp(change/gap) : 1;
  const axial = (1-fraction)*rate*Math.cos(tilt) + fraction*motion;
  const lateral = (1-fraction)*rate*Math.sin(tilt);
  return { periodHours: fraction === 1 ? period : tau/(3600*Math.hypot(axial,lateral)),
    tiltDegrees: fraction === 1 ? 0 : Math.atan2(lateral,axial)*180/Math.PI, synchronous: fraction === 1 };
}

export type BoundaryForcing = {
  composition?: PlanetAtmosphere['composition'];
  // Direction in geographic texture coordinates, south positive.
  substellar?: readonly [number, number, number];
};

export function boundaryDynamics(body: ReturnType<typeof interior>, radiusKm: number, pressure: number,
  temperature: number, hours: number, forcing: BoundaryForcing) {
  if (![hours, temperature, pressure, radiusKm].every(Number.isFinite)
    || !(radiusKm > 0 && hours > 0 && temperature > 0 && pressure >= 0)) throw new RangeError('Invalid boundary state');
  const composition = forcing.composition ?? [{ gas: 'nitrogen', percent: 100 }];
  const { cp, gasConstant } = gasThermodynamics(composition);
  if (!(cp > 0) || (forcing.substellar && !(Math.abs(Math.hypot(...forcing.substellar)-1)<1e-6)))
    throw new RangeError('Invalid atmospheric mixture or substellar direction');
  const columnHeat = cp * pressure * 1e5 / body.gravity;
  const coolingSeconds = columnHeat / (4 * 5.670374419e-8 * temperature**3);
  const mixing = columnHeat / (columnHeat + 2e6);
  const volatiles = composition.reduce((sum, entry) => sum +
    (['water','ammonia','carbonDioxide','methane'].includes(entry.gas) ? entry.percent/100 : 0), 0);
  const lapse = body.gravity / cp * mixing / (1 + 3*Math.sqrt(volatiles));
  const omega = tau / (3600*hours);
  const speed = Math.sqrt(gasConstant * (.018*temperature + .14*body.internalK));
  const contrast = temperature * (.12 + .36 / (1 + (columnHeat/1e7) ** .45))
    * (.32 + .68*body.transmission);
  const travelSeconds = radiusKm*1000/speed;
  const directFraction = 5*travelSeconds / (coolingSeconds + 5*travelSeconds);
  return { lapse, gasConstant, directFraction, coolingSeconds, mixing, speed, omega, contrast, substellar: forcing.substellar };
}

// Single-zone Murnaghan compression. Iterate the mean hydrostatic pressure
// of a uniform sphere with additive specific volumes for iron, rock and ice.
// Reference densities (kg/m³) and bulk moduli (GPa) are material priors.
export function condensedRadiusKm(coreEarth: number, iron: number, ice: number) {
  if (!Number.isFinite(coreEarth) || !(coreEarth > 0 && iron >= 0 && ice >= 0 && iron+ice <= 1))
    throw new RangeError('Invalid condensed mixture');
  const mass = coreEarth*earthMass;
  let pressure = 0, radius = 0;
  for (let i=0; i<16; i++) {
    const volume = (fraction: number, density: number, modulus: number, slope: number) =>
      fraction/density * (1+slope*pressure/modulus)**(-1/slope);
    const specific = volume(iron,7900,160,5) + volume(ice,930,10,5) + volume(1-iron-ice,3450,125,4);
    radius = Math.cbrt(3*mass*specific/(4*Math.PI));
    pressure = 3*G*mass**2/(20*Math.PI*radius**4)*1e-9;
  }
  return radius/1000;
}
