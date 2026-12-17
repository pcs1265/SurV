import { saturationBar, substances, type Volatile } from './planet-formation';
import { gases, type PlanetAtmosphere } from './atmosphere';

const R = 8.314462618;
export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const heatCapacity = { hydrogen: 28.84, helium: 20.79, nitrogen: 29.12, oxygen: 29.38,
  argon: 20.79, water: 33.58, methane: 35.69, ammonia: 35.06, carbonDioxide: 37.14, ozone: 39.2 } as const;
const particleDensity = { water: 940, methane: 510, ammonia: 760, carbonDioxide: 1450 } as const;

export interface CloudPhysics {
  species: Volatile;
  temperatureK: number;
  pressureBar: number;
  vaporMassFraction: number;
  condensedMassFraction: number;
  meanMolarMass: number; // g/mol
  heatCapacity: number; // J/kg/K
  gravity: number; // m/s²
  radiusKm: number;
  rotationHours: number;
  scaleHeightM: number;
  latentHeat: number; // J/kg
  particleRadiusM: number;
  particleDensity: number;
  settlingMps: number;
  opticalDepth: number;
  thermalContrastK: number;
  // Coupling of the reference atmosphere to an exposed material surface.
  surfaceCoupling: number;
}

export function gasThermodynamics(composition: PlanetAtmosphere['composition']) {
  let molarMass = 0, cpMolar = 0;
  for (const { gas, percent } of composition) {
    molarMass += gases[gas].molarMass * percent / 100;
    cpMolar += heatCapacity[gas] * percent / 100;
  }
  const gasConstant = R / Math.max(.001, molarMass / 1000);
  const cp = cpMolar / Math.max(.001, molarMass / 1000);
  return { molarMass, gasConstant, cp, kappa: clamp(R / Math.max(R, cpMolar), .10, .40) };
}

export function latentHeatJkg(species: Volatile, temperatureK: number) {
  const s = substances[species];
  return (temperatureK < s.triple ? s.solidHeat : s.liquidHeat) * 1e6 / gases[species].molarMass;
}

export function saturationMassFraction(species: Volatile, temperatureK: number, pressureBar: number, meanMolarMass: number) {
  if (!(pressureBar > 0)) return 1;
  const fraction = clamp(saturationBar(species, temperatureK) / pressureBar);
  // Convert mole fraction to mass fraction using the reference mixture.
  return clamp(fraction * gases[species].molarMass / Math.max(1, meanMolarMass));
}

// Hydrostatic lapse in reference scale-height units, with an isothermal cap.
export function verticalProfile(temperatureK: number, pressureBar: number, kappa: number, height: number) {
  const lapse = clamp(kappa, .035, .40);
  const tropopause = .55;
  const capHeight = (1 - tropopause) / lapse;
  const ratio = Math.max(tropopause, 1 - lapse * Math.max(0, height));
  const pressure = pressureBar * ratio ** (1 / lapse) * Math.exp(-Math.max(0, height - capHeight) / tropopause);
  return { temperature: temperatureK * ratio, pressure };
}

export function moistLapse(kappa: number, temperature: number, gasConstant: number, cp: number,
  species: Volatile, vaporMassFraction: number, relativeHumidity: number) {
  const latent = latentHeatJkg(species, temperature), rv = R * 1000 / gases[species].molarMass;
  const q = clamp(vaporMassFraction, 0, .5) * clamp(relativeHumidity);
  return clamp(kappa * (1 + latent * q / (gasConstant * temperature))
    / (1 + latent * latent * q / (cp * rv * temperature * temperature)), .035, .40);
}

export function particleOptics(species: Volatile, temperature: number, pressureBar: number,
  molarMass: number, gravity: number, condensedMassFraction: number, thicknessM: number) {
  const density = pressureBar * 1e5 * molarMass / (1000 * R * temperature);
  const materialDensity = particleDensity[species];
  // Illustrative nuclei abundance (per m³); low-density gas has fewer nuclei.
  const nuclei = 5e7 * clamp(density, .001, 5);
  const radius = clamp(Math.cbrt(3 * density * condensedMassFraction / (4 * Math.PI * materialDensity * nuclei)), 1e-6, 60e-6);
  const viscosity = 1.7e-5 * (Math.max(20, temperature) / 280) ** .7;
  const settlingMps = 2 * materialDensity * gravity * radius ** 2 / (9 * viscosity);
  const opticalDepth = 3 * 2 * density * condensedMassFraction * thicknessM / (4 * materialDensity * radius);
  return { particleRadiusM: radius, particleDensity: materialDensity, settlingMps, opticalDepth };
}

// A local phase transfer is exactly conservative. Latent heating/cooling
// changes the parcel temperature; precipitation is the only local mass sink.
export function cloudPhaseStep(vapor: number, condensed: number, saturation: number,
  condensationRate: number, evaporationRate: number, falloutRate: number) {
  const transfer = vapor >= saturation
    ? Math.min(vapor, (vapor - saturation) * clamp(condensationRate))
    : -Math.min(condensed, (saturation - vapor) * clamp(evaporationRate));
  const cloud = Math.max(0, condensed + transfer);
  const precipitation = cloud * clamp(falloutRate);
  return { vapor: vapor - transfer, condensed: cloud - precipitation, transfer, precipitation };
}

// Diagnostic pressure-gradient/Coriolis/linear-drag balance (m/s).
// At the equator finite drag regularizes the f=0 limit; the velocity is
// bounded below the acoustic speed. No circulation morphology is selected.
export function diagnosticWind(eastAcceleration: number, northAcceleration: number,
  latitudeSin: number, rotationHours: number, drag: number, speedLimit: number) {
  const f = 4 * Math.PI * latitudeSin / (3600 * Math.max(.1, rotationHours));
  const denominator = drag * drag + f * f;
  const u = (drag * eastAcceleration + f * northAcceleration) / denominator;
  const v = (drag * northAcceleration - f * eastAcceleration) / denominator;
  const scale = Math.min(1, speedLimit / Math.max(1e-12, Math.hypot(u, v)));
  return [u * scale, v * scale] as const;
}


// Exact step of linear pressure-gradient, Coriolis and drag acceleration
// with forcing held fixed over the interval. Avoid an explicit Euler
// instability on rapidly rotating worlds; velocity is capped subsonically.
export function advanceCloudWind(u: number, v: number, ax: number, ay: number,
  latitudeSin: number, rotationHours: number, drag: number, dt: number, speedLimit: number) {
  const f = 4 * Math.PI * latitudeSin / (3600 * Math.max(.1, rotationHours));
  const [eqU, eqV] = diagnosticWind(ax, ay, latitudeSin, rotationHours, drag, Infinity);
  const decay = Math.exp(-drag * dt), angle = f * dt;
  const c = Math.cos(angle), s = Math.sin(angle);
  const du = u - eqU, dv = v - eqV;
  const nextU = eqU + decay * (c * du + s * dv);
  const nextV = eqV + decay * (c * dv - s * du);
  const cap = Math.min(1, speedLimit / Math.max(1e-12, Math.hypot(nextU, nextV)));
  return [nextU * cap, nextV * cap] as const;
}

// Mean optical transmittance of an unresolved cloud fraction. Condensate
// column mass fixes optical depth; subgrid condensate variability keeps
// optically thick but sparsely occupied cells from becoming solid masks.
export function cloudCellOpacity(condensate: number, opticalScale: number, subgridScale: number) {
  if (!(condensate > 0)) return 0;
  const fraction = condensate / (condensate + Math.max(1e-9, subgridScale));
  return fraction * -Math.expm1(-condensate * opticalScale / fraction);
}


export function coupledCloudPhase(vapor: number, condensed: number, temperature: number,
  saturationAt: (kelvin: number) => number, latentKelvin: number, rate: number, fallout: number) {
  const excess = vapor - saturationAt(temperature);
  let lo = excess >= 0 ? 0 : -Math.min(condensed, -excess);
  let hi = excess >= 0 ? Math.min(vapor, excess) : 0;
  // Monotonic residual: condensation consumes vapor and releases heat,
  // increasing saturation; evaporation does the opposite.
  if (hi - lo > 1e-12) {
    for (let i = 0; i < 9; i++) {
      const m = (lo + hi) * .5;
      if (vapor - m > saturationAt(temperature + latentKelvin * m)) lo = m;
      else hi = m;
    }
  }
  const transfer = (lo + hi) * .5 * clamp(rate);
  const cloud = Math.max(0, condensed + transfer);
  const precipitation = cloud * clamp(fallout);
  return { vapor: vapor - transfer, condensed: cloud - precipitation, transfer, precipitation,
    temperature: temperature + latentKelvin * transfer };
}
