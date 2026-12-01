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
export const distantStars = Array.from({ length: 1900 }, () => {
  const distance = 330000;
  const y = random() * 2 - 1;
  const angle = random() * 2 * Math.PI;
  const plane = Math.sqrt(1 - y * y) * distance;
  return {
    position: [Math.cos(angle) * plane, y * distance, Math.sin(angle) * plane] as const,
    size: .32 + random() ** 3 * 1.15, tone: .14 + random() * .4,
  };
});
