import { galaxyRadius, seededRandom, spiralPosition } from './galaxy';

const random = seededRandom(7052031);
export const dust = Array.from({ length: 6400 }, (_, index) => {
  const central = index < 1250;
  const radius = central ? 14500 * random() ** 2.35 : galaxyRadius * Math.sqrt(random());
  const breadth = (random() + random() + random() - 1.5) * (central ? 5 : .57);
  const height = (random() + random() - 1) * (central ? Math.min(4400, 900 + radius * .43) : 1700);
  const position = spiralPosition(radius, index % 4, breadth, height);
  const size = .42 + random() ** 3 * 1.65;
  const tone = random();
  return { position, size, tone, central };
});
export const backgroundStars = Array.from({ length: 340 }, () => ({
  x: random(), y: random(), size: .3 + random() ** 3 * 1.15, opacity: .12 + random() * .34,
}));

export interface GalaxyFrame {
  width: number;
  height: number;
  scale: number;
  x: number;
  y: number;
  longitude: number;
  latitude: number;
}

export function galaxyProjection(frame: GalaxyFrame) {
  const { longitude, latitude, scale, x, y } = frame;
  const cosLongitude = Math.cos(longitude), sinLongitude = Math.sin(longitude);
  const cosLatitude = Math.cos(latitude), sinLatitude = Math.sin(latitude);
  return ([px, py, pz]: readonly [number, number, number]) => ({
    x: x + (px * cosLongitude + pz * sinLongitude) * scale,
    y: y + ((-px * sinLongitude + pz * cosLongitude) * sinLatitude - py * cosLatitude) * scale,
  });
}
