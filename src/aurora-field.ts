import { hash, mix, noise, TAU } from './spherical-noise';
import { auroraLatitudeRange, auroraMorphology } from './aurora-profile';

export const auroraWidth = 256;
export const auroraCurtainCount = 3;
export const auroraHistorySteps = 48;
const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
function smooth(lo: number, hi: number, x: number) {
  const t = clamp((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

// Atlas contract: two hemispheres per curtain; R is footprint displacement,
// G is persistent diffuse precipitation, B is prompt field-aligned emission,
// A is particle hardness. Shared by the live renderer and catalog previews.
export function auroraSimulation(seed: number, hydrogen: boolean, width = auroraWidth) {
  const profile = auroraMorphology(hydrogen);
  const longitudeCount = auroraWidth;
  const count = longitudeCount * 2 * auroraCurtainCount;
  const speed = new Float32Array(count);
  const oval = new Float32Array(count);
  const structure = new Float32Array(count);
  const sectors = new Float32Array(count);
  let hardness = new Float32Array(count), nextHardness = new Float32Array(count);
  let displacement = new Float32Array(count), nextDisplacement = new Float32Array(count);
  let energy = new Float32Array(count), nextEnergy = new Float32Array(count);
  let diffuse = new Float32Array(count), nextDiffuse = new Float32Array(count);

  for (let row = 0; row < 2 * auroraCurtainCount; row++) {
    const rowSeed = seed + row * 4099;
    for (let column = 0; column < longitudeCount; column++) {
      const longitude = column * TAU / longitudeCount;
      const x = Math.cos(longitude), z = Math.sin(longitude);
      const index = row * longitudeCount + column;
      // Correlated global oval, independently folded arcs, and field-aligned
      // fine rays. Circular noise coordinates make the longitude seam periodic.
      const meander = noise(x * 2.4, 0, z * 2.4, seed + (row % 2) * 4099) - .5;
      const folds = noise(x * 11, 0, z * 11, rowSeed + 1) - .5;
      const ruffles = noise(x * 28, 0, z * 28, rowSeed + 4) - .5;
      oval[index] = profile.meander * meander + profile.folds * (folds + .33 * ruffles);
      structure[index] = .36 * noise(x * 19, 0, z * 19, rowSeed + 2)
        + .64 * noise(x * 53, 0, z * 53, rowSeed + 3);
      sectors[index] = noise(x * 3.3, 0, z * 3.3, rowSeed + 7);
    }
  }

  return {
    step(tick: number) {
      for (let row = 0; row < 2 * auroraCurtainCount; row++) {
        const pole = row % 2;
        const curtain = Math.floor(row / 2);
        const streamSeed = seed + curtain * 8191;
        const start = row * longitudeCount;
        const interval = (hydrogen ? 19 : 11) + curtain * 4;
        const event = Math.floor(tick / interval);
        const pulses = [event, event - 1, event - 2].map(id => {
          const age = (tick - id * interval) / (3 * interval);
          return {
            center: longitudeCount * (hash(id, 0, 0, streamSeed) + age * .035 + pole * .025 * Math.sin(id)),
            hardness: .2 + .75 * hash(id, 0, 5, streamSeed),
            width: longitudeCount * ((hydrogen ? .045 : .018) + hash(id, pole, 1, streamSeed) * (hydrogen ? .13 : .085)) / (1 + .25 * curtain),
            strength: Math.sin(Math.PI * age) ** 2 * (.45 + .55 * hash(id, pole, 2, streamSeed)),
            direction: hash(id, pole, 3, streamSeed) - .5,
          };
        });
        for (let column = 0; column < longitudeCount; column++) {
          const index = start + column;
          const left = start + (column + longitudeCount - 1) % longitudeCount;
          const right = start + (column + 1) % longitudeCount;
          let input = 0, force = 0, hardInput = 0;
          for (const pulse of pulses) {
            const delta = column - pulse.center;
            const distance = (delta - longitudeCount * Math.round(delta / longitudeCount)) / pulse.width;
            const precipitation = pulse.strength * Math.exp(-distance * distance);
            input += precipitation;
            hardInput += precipitation * pulse.hardness;
            force += precipitation * (pulse.direction + .62 * Math.sin(distance * 3.7));
          }
          // Local particle inputs light new arcs and launch damped disturbances around the oval.
          const curvature = displacement[left] + displacement[right] - 2 * displacement[index];
          speed[index] = .87 * speed[index] + .48 * curvature - .06 * displacement[index] + .17 * force;
          nextDisplacement[index] = clamp(displacement[index] + speed[index], -1, 1);
          const upwind = pole === 0 ? left : right;
          nextHardness[index] = mix(hardness[index], hardInput / Math.max(.08, input), .16);
          nextEnergy[index] = clamp(.87 * mix(energy[index], energy[upwind], .34) + .22 * input);
          // The upper red glow persists after the brighter, shorter-lived arc fades.
          nextDiffuse[index] = mix(diffuse[index], nextEnergy[index], profile.persistence);
        }
      }
      [displacement, nextDisplacement] = [nextDisplacement, displacement];
      [energy, nextEnergy] = [nextEnergy, energy];
      [hardness, nextHardness] = [nextHardness, hardness];
      [diffuse, nextDiffuse] = [nextDiffuse, diffuse];
    },
    write(data: Uint8Array, offset: number, blend: number, outputWidth=width) {
      const width=outputWidth;
      for (let index = 0; index < count; index++) {
        const input = mix(nextEnergy[index], energy[index], blend);
        const bend = oval[index] + 1.8 * mix(nextDisplacement[index], displacement[index], blend);
        const precipitation = smooth(profile.threshold, .78, input);
        const sector = smooth(.19, .70, sectors[index]);
        const activity = profile.baseline * (.35 + .65 * sector)
          + precipitation * (.32 + .68 * sector);
        // Striations run along field lines: neighboring longitude columns
        // differ in intensity, not in an arbitrary vertical noise pattern.
        const detail = .18 + 1.65 * smooth(.12, .86, structure[index]);
        const row = Math.floor(index / longitudeCount);
        const pixel = offset + (row * width + index % longitudeCount) * 4;
        data[pixel] = Math.round(255 * clamp(.5 + .5 * bend / auroraLatitudeRange));
        data[pixel + 1] = Math.round(255 * clamp(.06 * sectors[index] + mix(nextDiffuse[index], diffuse[index], blend)));
        data[pixel + 2] = Math.round(255 * clamp(activity * detail));
        data[pixel + 3] = Math.round(255 * mix(nextHardness[index], hardness[index], blend));
      }
      // Repeat the native aurora rows across a wider cloud atlas for seamless longitude filtering.
      if (width === longitudeCount) return;
      for (let row = 0; row < 2 * auroraCurtainCount; row++) {
        const start = offset + row * width * 4;
        const end = start + longitudeCount * 4;
        for (let column = longitudeCount; column < width; column += longitudeCount) {
          data.copyWithin(start + column * 4, start, Math.min(end, start + (width - column) * 4));
        }
      }
    },
  };
}

// Still previews sample the same three independently driven curtains at the initial epoch.
export function initialAuroraState(seed: number, hydrogen: boolean) {
  const model = auroraSimulation(seed, hydrogen);
  const data = new Uint8Array(auroraWidth * 2 * auroraCurtainCount * 4);
  for (let tick = 1 - auroraHistorySteps; tick <= 0; tick++) model.step(tick);
  model.write(data, 0, 1);
  return data;
}

