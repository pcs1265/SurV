import { saturationBar, substances, type Volatile } from './planet-formation';
import { gases } from './atmosphere';

const R = 8.314462618;
export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const particleDensity = { water: 940, methane: 510, ammonia: 760, carbonDioxide: 1450 } as const;

export interface CloudPhysics {
  species: Volatile;
  temperatureK: number;
  pressureBar: number;
  boundaryTemperatureK: number;
  boundaryPressureBar: number;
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

export { gasThermodynamics } from './atmosphere';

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
  // Interpolate the Stokes and free-molecular (Epstein) limits. In a
  // tenuous gas a grain can cross a scale height before reaching terminal
  // velocity. Bound its speed by free fall through that distance.
  const thermalSpeed = Math.sqrt(1000 * R * temperature / molarMass);
  const stokes = 2 * materialDensity * gravity * radius ** 2 / (9 * viscosity);
  const epstein = materialDensity * gravity * radius / (density * Math.sqrt(8 / Math.PI) * thermalSpeed);
  const settlingMps = Math.min(Math.SQRT2 * thermalSpeed, Math.hypot(stokes, epstein));
  // Reduced steady residence model. Mixing and sedimentation compete
  // over the same length. The assumed plume speed is one percent of the
  // isothermal sound speed, independent of optical depth and grid spacing.
  const suspendedFraction = 1 / (1 + settlingMps / (.01 * thermalSpeed));
  const opticalDepth = 3 * 2 * density * condensedMassFraction * thicknessM / (4 * materialDensity * radius);
  return { particleRadiusM: radius, particleDensity: materialDensity, settlingMps, suspendedFraction, opticalDepth };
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

// Two-stream plane-parallel albedo approximation (Lacis & Hansen).
// Use the in-cloud optical depth, not the log transmission of the
// partially covered pixel. Return reflected flux per unit pixel area.
export function cloudCellReflectance(condensate: number, opticalScale: number, subgridScale: number) {
  if (!(condensate > 0)) return 0;
  const column = condensate + Math.max(1e-9, subgridScale);
  const tau = column * opticalScale;
  return (condensate / column) * tau / (tau + 7.7);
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


export interface CloudColumn {
  base: number; top: number; representativeHeight: number;
  temperature: number; pressure: number; condensed: number;
  opticalDepth: number;
}

// Ascending, entraining parcel in units of the reference atmospheric scale
// height. Vapor is depleted by condensation rather than reset at every
// altitude. Suspended condensate is diluted and removed by precipitation.
// The optically important portion of the column sets the rendering shell.
export function liftedCloudColumn(species: Volatile, temperatureK: number, pressureBar: number,
  molarMass: number, gravity: number, scaleHeightM: number, lapse: number, boundaryVapor: number, ceiling: number): CloudColumn | undefined {
  if (!(boundaryVapor > 0 && ceiling > 0 && scaleHeightM > 0)) return;
  const dh=.025, rows: {height:number;temperature:number;pressure:number;condensed:number;tau:number}[]=[];
  let vapor=boundaryVapor, cloud=0, totalTau=0;
  // Entrainment and conversion to falling precipitation are continuous
  // parameterizations of unresolved vertical motions, not morphology modes.
  const entrainment=1-Math.exp(-dh/.95);
  const fallout=1-Math.exp(-dh/.32);
  for(let height=dh/2;height<ceiling;height+=dh){
    const {temperature,pressure}=verticalProfile(temperatureK,pressureBar,lapse,height);
    const saturation=saturationMassFraction(species,temperature,pressure,molarMass);
    const ambient=Math.min(boundaryVapor,.60*saturation);
    vapor+=(ambient-vapor)*entrainment;
    cloud*=1-entrainment;
    const result=cloudPhaseStep(vapor,cloud,saturation,1,1,fallout);
    vapor=result.vapor;cloud=result.condensed;
    if(cloud<=1e-14)continue;
    // Representative suspended fraction across the unresolved air column.
    // Particle size and density follow the same material optics as the shell.
    const optics=particleOptics(species,temperature,pressure,molarMass,gravity,cloud*.035,dh*scaleHeightM);

    const tau=optics.opticalDepth*optics.suspendedFraction;
    if(tau<=0)continue;
    totalTau+=tau;
    rows.push({height,temperature,pressure,condensed:cloud*optics.suspendedFraction,tau});
  }
  if(totalTau<=1e-5||!rows.length)return;
  let accumulated=0,base=rows[0].height-dh/2,top=rows[rows.length-1].height+dh/2;
  let lowerFound=false,representative=rows[0],medianFound=false;
  for(const row of rows){
    accumulated+=row.tau;
    if(!lowerFound&&accumulated>=.025*totalTau){base=Math.max(0,row.height-dh/2);lowerFound=true;}
    if(!medianFound&&accumulated>=.5*totalTau){representative=row;medianFound=true;}
    if(accumulated>=.975*totalTau){top=Math.min(ceiling,row.height+dh/2);break;}
  }
  return {base,top,representativeHeight:representative.height,temperature:representative.temperature,
    pressure:representative.pressure,condensed:representative.condensed,opticalDepth:totalTau*.95};
}

// Cloud-level vapor supply is a mixture of entrained environmental air
// and air lifted from the lower reservoir. Saturation is a phase limit,
// not an upper bound on vapor delivered by an ascending parcel.
export function liftedVaporSupply(localSaturation: number, boundaryVapor: number, plumeFraction: number) {
  const dry=Math.min(boundaryVapor,.42*localSaturation);
  return dry+(boundaryVapor-dry)*clamp(plumeFraction);
}


// Boundary-layer vapor is constrained by the local temperature and pressure,
// not copied from a globally uniform moist parcel. The reference abundance
// limits the accessible reservoir; the local saturation limits vapor.
export function boundaryVaporAvailable(species: Volatile, localTemperatureK: number,
  boundaryPressureBar: number, meanMolarMass: number, referenceVapor: number, reservoir: number) {
  const saturation=saturationMassFraction(species,localTemperatureK,boundaryPressureBar,meanMolarMass);
  const humidity=.65+.30*clamp(reservoir);
  return Math.min(Math.max(0,referenceVapor)*(1+.25*clamp(reservoir)),saturation*humidity);
}
