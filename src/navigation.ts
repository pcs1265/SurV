import { minorSystem, type MinorBody } from './minor-bodies';
import type { Moon } from './satellites';
import { companionsOf } from './system-simulation';
import { orionSystem, systems, type StarSystem } from './galaxy';
import type { Planet } from './planets';

export type SystemRoute = { system: StarSystem } & (
  | { page: 'catalog' | 'map' }
  | { page: 'central' | 'observe-central'; bodyId?: string }
  | { page: 'observe'; planet: Planet | Moon | MinorBody }
  | { page: 'details'; planet: Planet }
);
export type Route = { page: 'galaxy' } | SystemRoute;

export function systemHref(system: StarSystem, path = '') {
  return `#system/${system.id}${path ? `/${path}` : ''}`;
}

export function centralHref(system: StarSystem, observe = false, bodyId?: string) {
  const companion = system.binary?.companion;
  const path = system.blackHole ? 'black-hole' : companion && bodyId === companion.id ? `star/${bodyId}` : 'star';
  return systemHref(system, observe ? `${path}/observe` : path);
}

export function readRoute(): Route {
  const hash = window.location.hash.slice(1).split('/');
  let system = orionSystem;
  if (hash[0] === 'system') {
    const candidate = systems.find(entry => entry.id === hash[1]);
    if (!candidate) return { page: 'galaxy' };
    system = candidate;
    hash.splice(0, 2);
  } else if (hash[0] === '' || hash[0] === 'galaxy') {
    return { page: 'galaxy' };
  }
  const [page, id, section, extra] = hash;
  if (system.blackHole) {
    return { page: page === 'black-hole' && id === 'observe' && !section ? 'observe-central' : 'central', system };
  }
  if (page === 'orbits' && !id) return { page: 'map', system };
  if (page === 'star' && !id) return { page: 'central', system };
  if (page === 'star' && id === 'observe' && !section) return { page: 'observe-central', system };
  if (page === 'star' && id && id === system.binary?.companion.id && !extra) {
    if (!section) return { page: 'central', system, bodyId: id };
    if (section === 'observe') return { page: 'observe-central', system, bodyId: id };
  }
  if (page === 'minor' && id && !section) {
    const body = minorSystem(system)?.bodies.find(body => body.id === id);
    if (body) return { page: 'observe', planet: body, system };
  }
  if (page === 'moon' && id && !section) {
    const moon = system.planets.flatMap(parent => companionsOf(system, parent).moons).find(body => body.id === id);
    if (moon) return { page: 'observe', planet: moon, system };
  }
  const planet = system.planets.find(entry => entry.id === id);
  if (page === 'planet' && planet && !extra && (!section || section === 'details')) {
    return { page: section ? 'details' : 'observe', planet, system };
  }
  return { page: 'catalog', system };
}
