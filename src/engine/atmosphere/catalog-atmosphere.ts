import { planetAppearance, surfaceGravity, type Planet } from '../../planets';
import type { Moon } from '../../satellites';
import type { ScenePlanet } from '../../space-scene';

// Supply the physical column together with the appearance used to seed it.
// A moon rotates synchronously with its orbit around the parent.
export function catalogAtmosphere(body: Planet | Moon): Pick<ScenePlanet, 'appearance' | 'environment'> {
  const appearance = 'parent' in body ? body.appearance : planetAppearance(body);
  const { atmosphere, radiusKm, temperatureC } = body;
  return {
    appearance,
    environment: atmosphere.pressureBar > 0 ? {
      atmosphere, radiusKm, temperatureC, gravity: surfaceGravity(body), seed: appearance.seed,
      rotationHours: 'parent' in body ? body.periodHours : body.spin.periodHours,
    } : undefined,
  };
}
