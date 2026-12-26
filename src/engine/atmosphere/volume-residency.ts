import type { ScenePlanet } from '../../space-scene';
import type { OpticalVolumeAtlas } from './optical-atlas';
import { prepareSceneVolume } from './scene-volume-client';

// A catalog grid occupies roughly 10–14 MiB on each side of the upload.
// Pin resolved disks in the current view and retain a few recent neighbors.
export function createVolumeResidency(planets: readonly ScenePlanet[], signal: AbortSignal,
  prepare = prepareSceneVolume) {
  const inputs = new Map(planets.filter(p => p.environment && p.environment.atmosphere.pressureBar > 0)
    .map(p => [p.id, p]));
  const resident = new Set<string>();
  const failed = new Set<string>();
  let busy = false;

  async function load(id: string) {
    const planet = inputs.get(id);
    if (!planet?.environment || busy || signal.aborted || resident.has(id) || failed.has(id)) return;
    busy = true;
    try {
      const atlas = await prepare({ ...planet.environment, appearance: planet.appearance }, signal);
      if (signal.aborted) return;
      resident.add(id);
      return atlas;
    } catch (error) {
      if (!signal.aborted) {
        failed.add(id);
        console.warn('Physical atmosphere unavailable for ' + id, error);
      }
    } finally {
      busy = false;
    }
  }

  return {
    load,
    pending: (id: string) => inputs.has(id) && !resident.has(id) && !failed.has(id),
    // Re-evaluate priority after each completion. Camera motion never queues
    // a backlog of workers for bodies that have already left the frame.
    service(demand: ReadonlyMap<string, number>, focus: string | undefined,
      apply: (planet: ScenePlanet, atlas: OpticalVolumeAtlas | undefined) => void) {
      if (signal.aborted) return;
      let next: string | undefined;
      let largest = 0;
      for (const [id, radius] of demand) {
        if (resident.delete(id)) resident.add(id);
        else if (radius > largest && inputs.has(id) && !failed.has(id)) {
          largest = radius;
          next = id;
        }
      }
      if (focus && inputs.has(focus) && !resident.has(focus) && !failed.has(focus)) next = focus;
      for (const id of resident) {
        if (resident.size <= 3) break;
        if (demand.has(id) || focus === id) continue;
        resident.delete(id);
        apply(inputs.get(id)!, undefined);
      }
      if (!busy && next) {
        const planet = inputs.get(next)!;
        void load(next).then(atlas => {
          if (!signal.aborted) apply(planet, atlas);
        });
      }
    },
  };
}
