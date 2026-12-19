import { simulateGeology, reliefRange } from './geology';
import { crustAt } from './crust';
import { irradiatedTemperature, condensedSupply, localTemperature, liquidMaximumTemperature, substances, volatileSpecies, type PhysicalSurface, type Volatile, type Volatiles } from './planet-formation';
import { fractalNoise, mix, noise } from './spherical-noise';
import { liquidF0 } from './liquid-reflection';

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, value: number) => {
  const t = clamp((value - a) / (b - a)); return t * t * (3 - 2 * t);
};
type LiquidLimit = { species: Volatile; maximum: number; level: number };
export function surfaceLiquidLimits(model: PhysicalSurface): LiquidLimit[] {
  return volatileSpecies.filter(species=>condensedSupply(model,species)>.002).map(species => ({ species,
    maximum: model.liquids.includes(species) ? liquidMaximumTemperature(species, model.pressureBar) : 0,
    level: .30 + .40 * Math.sqrt(condensedSupply(model, species)) - model.seaLevel,
  }));
}

function elevationOf(model: PhysicalSurface, crust: ReturnType<typeof crustAt>) {
  return crust.base + model.activity * crust.displacement - model.seaLevel;
}

export function physicalElevation(model: PhysicalSurface, seed: number, x: number, y: number, z: number) {
  return elevationOf(model, crustAt(seed, x, y, z, model.body.plateCount));
}

// Regional annual climate. The zonal radiative solution is a background,
// not an ice boundary. Maritime heat redistribution moderates the annual
// temperature gradient; continentality, relief and regional transport
// anomalies alter local temperature and seasonal thermal amplitude.
export function regionalSurfaceClimate(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation: number, limits = surfaceLiquidLimits(model)) {
  if (!model.latitudeInsolation) return { temperature: localTemperature(model,y,elevation), seasonalAmplitude:0, moisture:.5, heightM:13000*Math.max(0,elevation)*model.reliefScale };
  const basinLevel=limits.length ? Math.max(...limits.map(l=>l.level)) : -Infinity;
  const maritime=limits.length ? 1-smooth(-.065,.11,elevation-basinLevel) : 0;
  const atmosphere=model.climate.mixing;
  const zonal=irradiatedTemperature(model,x,y,z)-model.meanTemperatureK;
  const warp=noise(x*2.1,y*2.1,z*2.1,seed+1523)-.5;
  const broad=noise(x*3.2+.9*warp,y*3.2-.65*warp,z*3.2+.4*warp,seed+1571)-.5;
  const regional=noise(x*8.2+.7*warp,y*8.2-.5*warp,z*8.2+.6*warp,seed+1601)-.5;
  // Heat transport anomalies are bounded illustrative climatology, not a
  // solved ocean current. Their influence falls with atmospheric density.
  const transportAmplitude=Math.min(23,model.meanTemperatureK*.065)*atmosphere;
  const transport=transportAmplitude*(1.15*broad+.52*regional)*(.72+.28*maritime);
  const altitude=Math.max(0,elevation-(Number.isFinite(basinLevel)?basinLevel:0));
  // Convert normalized relief to metres once for both lapse and uplift.
  const heightM=13000*altitude*model.reliefScale;
  const lapse=model.climate.lapse*heightM;
  const temperature=Math.max(1,model.meanTemperatureK+zonal*(1-.30*maritime*atmosphere)+transport-lapse);
  const tilt=Math.abs(Math.sin((model.obliquityDegrees??23.4)*Math.PI/180));
  const seasonalAmplitude=Math.min(model.meanTemperatureK*.33, model.meanTemperatureK*tilt*(.045+.26*Math.abs(y))
    *(1-.68*maritime)*(.8+.2/(1+model.pressureBar)));
  // The surface reservoir feeds evaporation. Cooling to the dew point
  // increases precipitation efficiency and potential for erosion.
  const reservoir = Math.sqrt(Math.max(0,...limits.map(l=>condensedSupply(model,l.species))));
  const moisture=clamp((.42+.45*maritime+.62*broad+.25*regional)
    * Math.min(1,2*reservoir)*atmosphere + model.iceFraction*.35);
  return {temperature,seasonalAmplitude,moisture,heightM};
}

// Fraction of a sinusoidal annual temperature cycle below a threshold.
// The small transition width represents unresolved temperature variability.
// At zero seasonal amplitude the actual local phase remains well defined.
export function coldSeasonFraction(temperature:number, amplitude:number, threshold:number) {
  if(amplitude<=1e-8)return temperature<threshold?1:0;
  const a=(threshold-temperature)/amplitude;
  return a<=-1?0:a>=1?1:.5+Math.asin(a)/Math.PI;
}

export function physicalSurfacePoint(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation?: number, limits = surfaceLiquidLimits(model)) {
  const e = elevation ?? physicalElevation(model, seed, x, y, z);
  const climate=regionalSurfaceClimate(model,seed,x,y,z,e,limits);
  const {temperature,seasonalAmplitude,moisture}=climate;
  let liquid = 0, species: Volatile | undefined, score = 0;
  let frozenLiquid=0,frozenSpecies:Volatile|undefined,frozenScore=0;
  for (const limit of limits) {
    const substance=substances[limit.species];
    const coverage = (1 - smooth(-.008, .008, e - limit.level))
      * smooth(.002,.04,condensedSupply(model,limit.species));
    if (coverage <= 0) continue;
    const localSupply = .65 + .7 * noise(x * 4, y * 4, z * 4, seed + 401 + volatileSpecies.indexOf(limit.species) * 79);
    const supply=condensedSupply(model,limit.species)*localSupply;
    // Integrated freezing and thawing degree-days of a sinusoidal year.
    // A brief cold spell cannot sustain the same ice area as a cold winter.
    const delta = substance.triple - temperature;
    // Include unresolved local temperature variance in the annual
    // distribution even for zero-tilt synchronous rotators.
    const spread = Math.hypot(seasonalAmplitude,.005*substance.triple);
    const winter = coldSeasonFraction(temperature, spread, substance.triple);
    const seasonal = spread * Math.sin(Math.PI * winter) / Math.PI;
    const freeze = Math.max(0, delta * winter + seasonal);
    const thaw = Math.max(0, seasonal - delta * (1 - winter));
    const frozen = freeze + thaw > 0 ? freeze / (freeze + thaw) : winter;
    const boiling=1-coldSeasonFraction(temperature,spread,limit.maximum);
    const liquidCoverage=coverage*Math.max(0,1-frozen-boiling);
    const liquidWeight=liquidCoverage*supply;
    if(liquidWeight>score){liquid=liquidCoverage;species=limit.species;score=liquidWeight;}
    // Frozen reservoirs (sea/lake ice) need not be deposited from vapor.
    // The available condensed inventory already supplies the material.
    const frozenCoverage=coverage*frozen;
    const iceWeight=frozenCoverage*supply;
    if(iceWeight>frozenScore){frozenLiquid=frozenCoverage;frozenSpecies=limit.species;frozenScore=iceWeight;}
  }
  frozenLiquid=Math.min(1-liquid,frozenLiquid);
  return { elevation:e, heightM:climate.heightM, temperature, seasonalAmplitude, moisture, liquid, species, frozenLiquid, frozenSpecies };
}

// Invert sublimation pressure at a species' actual atmospheric partial pressure.
// The 4 K transition is subpixel frost coverage, not a new phase boundary.
function frostTemperature(model: PhysicalSurface, species: Volatile) {
  const substance = substances[species];
  if (!model.vaporPartialBar) return substance.triple;
  const pressure = model.vaporPartialBar[species];
  if (!(pressure > 0)) return 0;
  const inverse = 1 / substance.triple - .008314 / substance.solidHeat * Math.log(pressure / substance.bar);
  return Math.min(substance.triple, inverse > 0 ? 1 / inverse : substance.triple);
}

export function surfaceFrostLimits(model: PhysicalSurface): Volatiles {
  return Object.fromEntries(volatileSpecies.map(species => [species, frostTemperature(model, species)])) as Volatiles;
}

type SurfacePoint=ReturnType<typeof physicalSurfacePoint>;
function frostWeight(model: PhysicalSurface, species: Volatile, point:SurfacePoint, local:number, limits:Volatiles) {
  const limit=limits[species],inventory=condensedSupply(model,species);
  const cold=coldSeasonFraction(point.temperature,Math.hypot(point.seasonalAmplitude,.005*limit),limit);
  if(cold<=0||inventory<=.035)return 0;
  const amount=inventory*(1.45-.55*smooth(-.08,.18,point.elevation)+.3*model.iceFraction);
  // On exposed land, ice/snow accumulation depends on moisture availability
  // and retention, not on a latitude multiplier. Very cold bulk ice remains
  // stable even if the atmosphere supplies little new frost.
  const preservation=smooth(0,Math.max(4,point.seasonalAmplitude*.6),limit-point.temperature);
  const supply=clamp(.22+.78*point.moisture+.65*model.iceFraction);
  return clamp((amount-.035)*2.8)*smooth(.12,.68,local+.18*preservation)
    * cold * (preservation+(1-preservation)*supply*.65);
}

// A single fractional material partition is shared by climate survey and
// texture generation. Frozen basins displace bare ground, and deposited
// frost occupies only the remaining exposed area.
export function surfaceIceCoverage(model:PhysicalSurface,point:SurfacePoint,local:number,limits=surfaceFrostLimits(model)):Volatiles {
  const weights=volatileSpecies.map(species=>frostWeight(model,species,point,local,limits));
  const sum=weights.reduce((a,b)=>a+b,0);
  const remaining=Math.max(0,1-point.liquid-point.frozenLiquid);
  const scale=remaining/Math.max(1,sum);
  return Object.fromEntries(volatileSpecies.map((species,i)=>[species,weights[i]*scale+
    (species===point.frozenSpecies?point.frozenLiquid:0)])) as Volatiles;
}

// A broad solidus-to-liquidus interval represents a rock mixture.
export function silicateMelt(model: PhysicalSurface, temperature: number) {
  const solidus = 1450 - 180*model.ironFraction + 3e-3*model.pressureBar;
  return smooth(solidus, solidus+480, temperature);
}

export interface SurfaceSurvey { meltFraction: number; liquids: Volatiles; frost: Volatiles; liquidFraction: number; frostFraction: number; bareFraction: number; samples: number; }

// Fibonacci sphere: equal-area deterministic samples, independent of texture LOD.
// The static geometry is evaluated once and reused by the climate iteration.
export function prepareSurfaceSurvey(seed: number, samples = 384, plateCount = 22) {
  if (!Number.isInteger(samples) || samples < 1) throw new RangeError('Invalid surface sample count');
  return Array.from({ length: samples }, (_, i) => {
    const y = 1 - 2 * (i + .5) / samples, r = Math.sqrt(1 - y * y);
    const longitude = Math.PI * (3 - Math.sqrt(5)) * i;
    const x = r * Math.cos(longitude), z = r * Math.sin(longitude);
    return { x, y, z, crust: crustAt(seed, x, y, z, plateCount), local: noise(x * 8, y * 8, z * 8, seed + 279) };
  });
}

export function surveyPhysicalSurface(model: PhysicalSurface, seed: number, samples = 384,
  geometry = prepareSurfaceSurvey(seed, samples, model.body.plateCount)): SurfaceSurvey {
  if (geometry.length !== samples || !Number.isInteger(samples) || samples < 1) throw new RangeError('Invalid surface sample count');
  const empty = (): Volatiles => ({ water: 0, methane: 0, ammonia: 0, carbonDioxide: 0 });
  const liquids = empty(), frost = empty();
  const limits = surfaceLiquidLimits(model), frostLimits = surfaceFrostLimits(model);
  let liquidFraction = 0, frostFraction = 0, meltFraction = 0;
  for (const { x, y, z, crust, local } of geometry) {
    const point = physicalSurfacePoint(model, seed, x, y, z, elevationOf(model, crust), limits);
    if (point.species) liquids[point.species] += point.liquid / samples;
    liquidFraction += point.liquid / samples;
    const weights=surfaceIceCoverage(model,point,local,frostLimits);
    const exposed = Math.max(0,1-point.liquid-weights.water-weights.ammonia-weights.methane-weights.carbonDioxide);
    meltFraction += exposed*silicateMelt(model,point.temperature)/samples;
    for(const species of volatileSpecies){const fraction=weights[species]/samples;frost[species]+=fraction;frostFraction+=fraction;}
  }
  const bareFraction = Math.max(0, 1-liquidFraction-frostFraction);
  return { liquids, frost, meltFraction: Math.min(meltFraction,bareFraction), liquidFraction, frostFraction, bareFraction, samples };
}

export function surfaceHistory(model: PhysicalSurface, seed: number) {
  return simulateGeology(seed, { ...model, gravity: model.body.gravity, internalK: model.body.internalK },
    (x,y,z) => physicalElevation(model, seed, x, y, z));
}

export function physicalMaterial(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  grain: number, history: ReturnType<typeof surfaceHistory>, limits: LiquidLimit[], frostLimits = surfaceFrostLimits(model)) {
  const crust = crustAt(seed, x, y, z, model.body.plateCount);
  const elevation = elevationOf(model, crust);
  const mountain = crust.ridge * model.activity;
  const point = physicalSurfacePoint(model, seed, x, y, z, elevation, limits);
  const local = noise(x * 8, y * 8, z * 8, seed + 279);
  const oxidation = clamp(model.oxidation + .55 * (local - .5));
  const dust = clamp((1 - model.activity) * (.55 + .65 * local)*(1-point.moisture));
  const geology = history.sample(x,y,z,elevation * history.scaleKm);
  const weathering = point.moisture * model.climate.mixing;
  const deposit = (1-weathering) * (.35*geology.ejecta - .31*geology.basalt);
  const melt = silicateMelt(model,point.temperature);
  const mineralDetail=fractalNoise(x,y,z,seed+577,24);
  const sediment=geology.sedimentCover;
  const strata=fractalNoise(x,y,z,seed+1277,53);
  const shade = .82 + .19 * (local-.5) + .20 * mineralDetail + .11 * grain - .28 * model.ironFraction + .15 * dust - .18 * mountain;
  const rock = [mix(94, 156, oxidation), mix(95, 90, oxidation), mix(101, 59, oxidation)];
  // Exposed sedimentary and mineral reflectance varies with deposit scale.
  const sedimentBrightness=1+.16*(sediment-.5)+.10*(strata-.5);
  let totalFrost = 0, red = 0, green = 0, blue = 0;
  const iceWeights=surfaceIceCoverage(model,point,local,frostLimits);
  for (const species of volatileSpecies) {
    const weight = iceWeights[species];
    if (weight <= 0) continue;
    totalFrost += weight;
    const color = substances[species].ice;
    red += color[0] * weight; green += color[1] * weight; blue += color[2] * weight;
  }
  // Ice fraction is absolute area; convert to a fraction of non-liquid
  // area before sequential material blending to avoid double attenuation.
  const ice = clamp(totalFrost/Math.max(1e-12,1-point.liquid));
  const iceColor = [red, green, blue];
  const liquid = point.liquid;
  const moistureClimate = clamp(point.moisture + .35*(sediment-.5) - .4*mountain
    - .18*smooth(295,320,point.temperature));
  const vegetation = (model.biosphere ?? 0) * smooth(273, 286, point.temperature)
    * (1 - smooth(310, 331, point.temperature)) * smooth(.17,.62,moistureClimate*.83+local*.17) * (1 - ice);
  const plantColor = [mix(78,28,moistureClimate),mix(96,87,moistureClimate),mix(36,47,moistureClimate)];
  const sedimentSupply = mix(.5, sediment, model.climate.mixing);
  const alluvium = clamp((1-vegetation)*(1-mountain)*sedimentSupply*(1-point.moisture)*1.65);
  const seaIce=point.frozenLiquid/Math.max(1e-12,totalFrost);
  const iceGrain=noise(x*38,y*38,z*38,seed+1723);
  const sand = [201,168,117];
  const color = rock.map((channel, i) => {
    // Sea ice contains leads and variable snow loading; land snow retains
    // terrain texture. Neither uses a polar-circle color mask.
    const frost = totalFrost > 0 ? iceColor[i] / totalFrost * (.90+.12*local+.13*iceGrain) * (1-.06*seaIce) : 0;
    const depth = Math.max(0,(limits.find(l=>l.species===point.species)?.level ?? 0)-elevation);
    // Beer-Lambert-like attenuation of the bottom contribution. Deep liquid
    // approaches its material color; shallow shelves retain substrate signal.
    const liquidColor = point.species ? substances[point.species].liquid[i] * (.54+.53*Math.exp(-depth*16))
      + channel*.28*Math.exp(-depth*65) : 0;
    const soil = mix(mix(channel, sand[i], alluvium), 40, melt);
    const ground = mix(soil * shade * sedimentBrightness * (1+deposit), plantColor[i] * (.72 + .42 * mineralDetail), vegetation);
    return Math.round(255 * clamp(mix(mix(ground, frost, ice), liquidColor, liquid) / 255));
  });
  // Offset below datum leaves room for dry basins and excavated floors.
  const km = geology.heightKm;
  const flatKm = (limits.find(limit => limit.species === (point.species ?? point.frozenSpecies))?.level ?? 0) * history.scaleKm;
  const surfaceKm = mix(km, flatKm, clamp(liquid+point.frozenLiquid+melt));
  const height = clamp((surfaceKm + .48*history.scaleKm)/(model.radiusKm*reliefRange));
  return { color, height, liquid,
    roughness: .72 + .64 * local, f0: point.species ? liquidF0(substances[point.species].index) : undefined };
}
