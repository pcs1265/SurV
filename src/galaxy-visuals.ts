import { spiralDensity } from './galaxy-arms';
import { galaxyRadius, seededRandom } from './galaxy';

const random = seededRandom(7052031);
const distribution = seededRandom(4412108);
export const dust = Array.from({ length: 6400 }, (_, index) => {
  const central = index < 1250;
  let radius: number;
  let angle: number;
  // A truncated radial Gaussian keeps the projected bulge dense without a spike at its axis.
  if (central) {
    radius = 5400 * Math.sqrt(-2 * Math.log1p(-.95 * distribution()));
    angle = distribution() * 2 * Math.PI;
  } else {
    let chance: number;
    do {
      radius = galaxyRadius * Math.sqrt(distribution());
      angle = distribution() * 2 * Math.PI;
      const [arm] = spiralDensity(radius, angle);
      chance = .14 + .86 * arm;
    } while (distribution() > chance);
  }
  const height = (random() + random() - 1) * (central ? 5100 : 1700);
  const position = [radius * Math.cos(angle), height, radius * Math.sin(angle)] as const;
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
