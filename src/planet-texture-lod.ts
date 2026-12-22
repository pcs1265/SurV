import type { Terrain,Vec3 } from './space-scene';

// Generator widths (cube face width is 5/16 of this value).
export const textureLodWidths = [64, 128, 256, 512, 1024, 2048] as const;
export const baseTextureWidth = textureLodWidths[0];
const MiB = 1024 * 1024;

// Extra resident surface bytes above the mandatory low-resolution maps.
// Includes all six cube faces, liquid channels and the generated mip chain.
// Does not claim to measure driver overhead, optical LUTs or total VRAM.
export function textureLodBudget(coarse: boolean, constrained: boolean) {
  return (constrained ? 4 : coarse ? 8 : 32) * MiB;
}

export function terrainTextureBytes(terrain: Terrain, width: number, mipmaps = true) {
  // Gas maps are RGBA equirectangular textures without mipmaps.
  if (terrain === 'gas') return width * width * 2;
  let size = Math.round(width * 5 / 16), pixels = size * size;
  if (mipmaps) {
    while (size > 1) {
      size = Math.max(1, Math.floor(size / 2));
      pixels += size * size;
    }
  }
  return pixels * 6 * (terrain === 'ocean' ? 12 : 8);
}

export function extraTextureBytes(terrain: Terrain, width: number) {
  return Math.max(0, terrainTextureBytes(terrain, width) - terrainTextureBytes(terrain, baseTextureWidth));
}

export function maximumTextureLod(maxTexture: number, maxCube: number, coarse: boolean, constrained: boolean) {
  const cap = coarse || constrained ? 1024 : 2048;
  return [...textureLodWidths].reverse().find(width => width <= cap && width <= maxTexture
    && Math.round(width * 5 / 16) <= maxCube) ?? baseTextureWidth;
}

// At the centre of a solid sphere a cube face spans approximately twice
// the projected radius. Promote near one screen pixel per texel; demote
// only after a 25% smaller footprint. These are quality-policy thresholds,
// not physical parameters. Gas maps use the same conservative tiers.
export function desiredTextureLod(radius: number, previous: number, maximum: number) {
  if (!Number.isFinite(radius) || radius <= 0) return baseTextureWidth;
  let width: number = baseTextureWidth;
  for (const next of textureLodWidths.slice(1)) {
    if (next > maximum) break;
    const threshold = next / 12.8;
    if (radius < threshold * (previous >= next ? .75 : 1)) break;
    width = next;
  }
  return width;
}

// Exact projected half-extent of a perspective sphere in each screen axis.
// Projection offsets translate the interval but do not change its extent.
// A sphere intersecting the camera plane is conservatively screen-sized.
export function surfaceFootprint(radius: number, x: number, y: number, depth: number,
  focalX: number, focalY: number, diagonal: number, perspective: boolean) {
  if (!(radius > 0 && diagonal > 0)) return 0;
  if (!perspective) return Math.min(diagonal, radius * Math.max(focalX, focalY));
  if (depth <= radius) return diagonal;
  const denominator = (depth - radius) * (depth + radius);
  const horizontal = radius * Math.sqrt(x * x + denominator) / denominator * focalX;
  const vertical = radius * Math.sqrt(y * y + denominator) / denominator * focalY;
  return Math.min(diagonal, Math.max(horizontal, vertical));
}

export interface TextureDemand {
  key: string;
  terrain: Terrain;
  radius: number;
  distance: number;
  focused: boolean;
  previous: number;
  maximum: number;
  resident?: number;
  view?:Vec3;
  localDetail?:boolean;
  localUvPerPixel?:number;
  localBodyId?:string;
}

export interface ResidentTexture {
  key: string;
  terrain: Terrain;
  width: number;
}

export interface TexturePlan {
  desired: Map<string, number>;
  targets: Map<string, number>;
  order: string[];
  bytes: number;
}

function rank(a: TextureDemand, b: TextureDemand, tier?: number) {
  // Bounded focus and residency boosts prevent near-ties from evicting
  // equivalent detail every frame, without excluding another visible body.
  const score = (d: TextureDemand) => d.radius * (d.focused ? 1.5 : 1)
    * (tier !== undefined && (d.resident ?? baseTextureWidth) >= tier ? 1.15 : 1);
  return score(b) - score(a) || a.distance - b.distance || a.key.localeCompare(b.key);
}

// One demand per shared surface key. Give every visible surface the chance
// to receive the next tier before spending the budget on still higher tiers.
export function planTextureLod(demands: readonly TextureDemand[], budget: number): TexturePlan {
  const sorted = [...demands].sort((a, b) => rank(a, b));
  const desired = new Map<string, number>();
  const targets = new Map<string, number>();
  let bytes = 0;
  for (const d of sorted) {
    desired.set(d.key, desiredTextureLod(d.radius, d.previous, d.maximum));
    targets.set(d.key, baseTextureWidth);
  }
  for (const width of textureLodWidths.slice(1)) {
    // Only candidates that can receive this tier affect its allocation
    // order. A skipped lower tier can never become eligible again.
    const eligible = sorted.filter(d => width <= desired.get(d.key)! && targets.get(d.key) === width / 2);
    if (!eligible.length) break;
    eligible.sort((a, b) => rank(a, b, width));
    for (const d of eligible) {
      const current = targets.get(d.key)!;
      const delta = extraTextureBytes(d.terrain, width) - extraTextureBytes(d.terrain, current);
      if (bytes + delta > budget) continue;
      targets.set(d.key, width);
      bytes += delta;
    }
  }
  return { desired, targets, order: sorted.map(d => d.key), bytes };
}

export type TextureUpgrade = { key: string; width: number };

// Fill under-resolved surfaces first. A large direct request is staged at
// 512 so another visible body need not wait for a full-resolution bake.
export function nextTextureUpgrade(plan: TexturePlan, residents: readonly ResidentTexture[]): TextureUpgrade | undefined {
  const widths = new Map(residents.map(r => [r.key, r.width]));
  let best: TextureUpgrade | undefined;
  let lowest = Infinity;
  for (const key of plan.order) {
    const current = widths.get(key);
    const target = plan.targets.get(key);
    if (current === undefined || target === undefined || target <= current || current >= lowest) continue;
    lowest = current;
    best = { key, width: current < 512 ? Math.min(target, 512) : target };
  }
  return best;
}

// Retain spare resident detail until an allocation actually needs the
// space. Never evict a surface already at or below its current target.
// Caller replaces victims with the already available base texture before
// installing the new texture; no extra worker job is needed for eviction.
export function textureEvictions(plan: TexturePlan, residents: readonly ResidentTexture[],
  upgrade: TextureUpgrade, budget: number): string[] | undefined {
  const entry = residents.find(r => r.key === upgrade.key);
  if (!entry || upgrade.width <= entry.width || upgrade.width > (plan.targets.get(entry.key) ?? baseTextureWidth)) return;
  const delta = extraTextureBytes(entry.terrain, upgrade.width) - extraTextureBytes(entry.terrain, entry.width);
  return trimTextureBudget(plan, residents, budget - delta, entry.key);
}

// Also enforce a reduced device budget when no new upgrade is requested.
export function trimTextureBudget(plan: TexturePlan, residents: readonly ResidentTexture[],
  budget: number, protectedKey?: string): string[] | undefined {
  let bytes = residents.reduce((sum, r) => sum + extraTextureBytes(r.terrain, r.width), 0);
  if (bytes <= budget) return [];
  const victims = residents.filter(r => r.key !== protectedKey && r.width > (plan.targets.get(r.key) ?? baseTextureWidth))
    .sort((a, b) => (plan.targets.get(a.key) ?? baseTextureWidth) - (plan.targets.get(b.key) ?? baseTextureWidth)
      || extraTextureBytes(b.terrain, b.width) - extraTextureBytes(a.terrain, a.width)
      || a.key.localeCompare(b.key));
  const evict: string[] = [];
  for (const victim of victims) {
    if (bytes <= budget) break;
    bytes -= extraTextureBytes(victim.terrain, victim.width);
    evict.push(victim.key);
  }
  return bytes <= budget ? evict : undefined;
}
