import { planets, planetPhysicalMetrics, type Planet } from './planets';
import { luminosityOf, star, type Star } from './stellar-system';
import type { Vec3 } from './space-scene';

export interface StarSystem {
  id: string;
  name: string;
  code: string;
  position: Vec3;
  star: Star;
  luminosity: number;
  planets: readonly Planet[];
}

// Coordinates are in light-years and are separate from each system's AU-scale scene.
export const galaxyRadius = 48000;

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

export function spiralPosition(radius: number, arm: number, drift: number, height: number): Vec3 {
  const angle = arm * Math.PI / 2 + Math.log1p(radius / 3600) * 1.65 + drift;
  return [Math.cos(angle) * radius, height, Math.sin(angle) * radius];
}

const names = [
  '아르카', '리라', '키그누스', '페가수스', '아퀼라', '델피누스', '안드로메다', '카시오페아',
  '아우리가', '피닉스', '벨라', '카라이나', '코르부스', '드라코', '페르세우스', '세페우스',
];

const starClasses = [
  { type: 'M형 주계열성', mass: .42, radius: .44, temperature: 3550 },
  { type: 'K형 주계열성', mass: .78, radius: .78, temperature: 4850 },
  { type: 'G형 주계열성', mass: 1.0, radius: 1.0, temperature: 5720 },
  { type: 'F형 주계열성', mass: 1.28, radius: 1.34, temperature: 6520 },
];

function round(value: number, digits = 2) {
  return Number(value.toFixed(digits));
}

function generateSystem(index: number): StarSystem {
  const random = seededRandom(8675309 + Math.imul(index, 6619));
  const name = `${names[(index - 1) % names.length]} ${Math.ceil(index / names.length)}`;
  const code = `S${String(index).padStart(3, '0')}`;
  const origin = spiralPosition(5800 + random() * 39500, index % 4, (random() - .5) * .55, (random() - .5) * 1300);
  const spectral = starClasses[Math.floor(random() * starClasses.length)];
  const centralStar: Star = {
    ...star, name: `${name} A`, type: spectral.type,
    massSolar: round(spectral.mass * (.93 + random() * .14)),
    radiusSolar: round(spectral.radius * (.91 + random() * .18)),
    temperatureK: Math.round(spectral.temperature * (.97 + random() * .06)),
    ageGyr: round(1.2 + random() * 6, 1),
    photosphere: { ...star.photosphere, spin: {
      tiltDegrees: round(random() * 28, 1), azimuthDegrees: Math.round(random() * 360),
      primeMeridianDegrees: 0, periodHours: Math.round(170 + random() * 950),
    } },
  };
  const luminosity = luminosityOf(centralStar);
  let distance = Math.sqrt(luminosity) * (.28 + random() * .23);
  const children = Array.from({ length: 3 + Math.floor(random() * 4) }, (_, slot): Planet => {
    const axis = round(distance, 3);
    const baselineTemperature = 278.3 * luminosity ** .25 / Math.sqrt(axis);
    const preset = baselineTemperature > 330 ? planets[1] : baselineTemperature > 270 ? planets[0]
      : baselineTemperature > 220 || random() > .65 ? planets[3] : planets[2];
    const radiusScale = .78 + random() * .56;
    const planet: Planet = {
      ...preset, id: `p-${slot + 1}`, name: `${name} ${String.fromCharCode(98 + slot)}`,
      code: `${code}-${String(slot + 1).padStart(2, '0')}`,
      appearance: { ...preset.appearance, seed: Math.floor(random() * 1000000) },
      radiusKm: Math.round(preset.radiusKm * radiusScale),
      massEarth: round(preset.massEarth * radiusScale ** 3, 3),
      orbit: {
        semiMajorAxisAu: axis, eccentricity: round(.01 + random() * .10, 3),
        inclinationDegrees: round(random() * 13, 1), ascendingNodeDegrees: Math.round(random() * 360),
        periapsisDegrees: Math.round(random() * 360), epochMeanAnomalyDegrees: Math.round(random() * 360),
      },
      spin: {
        tiltDegrees: round(random() * 42, 1), azimuthDegrees: Math.round(random() * 360),
        primeMeridianDegrees: Math.round(random() * 360), periodHours: Math.round(preset.spin.periodHours * (.7 + random() * .8)),
      },
    };
    const { equilibriumTemperatureK } = planetPhysicalMetrics(planet, luminosity);
    planet.temperatureC = Math.round(equilibriumTemperatureK - 273.15 + (preset === planets[0] ? 25 : 0));
    // Even at the maximum generated eccentricity, neighboring radial ranges remain separate.
    distance *= 1.6 + random() * .46;
    return planet;
  });
  return { id: code.toLowerCase(), name, code, position: origin, star: centralStar, luminosity, planets: children };
}

export const orionSystem: StarSystem = {
  id: 'orion', name: '오리온', code: 'ORI', position: spiralPosition(26300, 1, -.06, 55),
  star, luminosity: luminosityOf(star), planets,
};

export const systems: readonly StarSystem[] = [
  orionSystem, ...Array.from({ length: 63 }, (_, index) => generateSystem(index + 1)),
];

export function distanceFromOrion(system: StarSystem) {
  return Math.hypot(...system.position.map((coordinate, axis) => coordinate - orionSystem.position[axis]));
}
