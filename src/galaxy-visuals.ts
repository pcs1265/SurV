import { galaxyRadius, seededRandom, spiralPosition } from './galaxy';

const random = seededRandom(7052031);
export const dust = Array.from({ length: 6400 }, (_, index) => {
  const central = index < 1250;
  const radialSample = random();
  // A truncated radial Gaussian keeps the projected bulge dense without a spike at its axis.
  const radius = central ? 5400 * Math.sqrt(-2 * Math.log1p(-.95 * radialSample)) : galaxyRadius * Math.sqrt(radialSample);
  const breadth = (random() + random() + random() - 1.5) * (central ? 5 : .57);
  const height = (random() + random() - 1) * (central ? 5100 : 1700);
  const position = spiralPosition(radius, index % 4, breadth, height);
  const size = .42 + random() ** 3 * 1.65;
  const tone = random();
  return { position, size, tone, central };
});
export const backgroundStars = Array.from({ length: 1900 }, () => {
  const y = random() * 2 - 1;
  const angle = random() * 2 * Math.PI;
  const plane = Math.sqrt(1 - y * y);
  return {
    direction: [Math.cos(angle) * plane, y, Math.sin(angle) * plane] as const,
    size: .32 + random() ** 3 * 1.15, tone: .14 + random() * .4,
  };
});
