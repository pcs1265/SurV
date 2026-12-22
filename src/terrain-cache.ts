import { prepareOptionalWasm } from './surface-wasm';
import { createGlobeTexture,createTiledGlobeTexture } from './terrain';
import type {Vec3} from './space-scene';
import type { PlanetAppearance, Terrain as TerrainKind } from './space-scene';
import { terrainTextureBytes } from './planet-texture-lod';

type Terrain = ReturnType<typeof createGlobeTexture>;
type Entry = { key: string; used: number; data: Terrain };
const limits = { base: 2048, detail: 48 } as const;
const detailByteLimit = 48 * 1024 * 1024;

function detailKeyBytes(key: IDBValidKey) {
  try {
    const [terrain, , , width] = JSON.parse(String(key)) as [TerrainKind, number, number, number];
    return Number.isFinite(width) && width > 0 ? terrainTextureBytes(terrain, width, false) : detailByteLimit;
  } catch { return detailByteLimit; }
}
type Store = keyof typeof limits;
let database: Promise<IDBDatabase | undefined> | undefined;

// Version the generator, not the application build. A terrain-model change
// must bump this version; dimensions and all generator inputs are in the key.
export function terrainCacheKey(appearance: PlanetAppearance, width: number) {
  return JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant ?? 0, width, appearance.physical ?? null, 14]);
}

export function validTerrain(data: Terrain | undefined, appearance: PlanetAppearance, width: number) {
  if (!data) return false;
  const valid = (value: unknown, bytes: number) => value instanceof Uint8Array && value.byteLength === bytes;
  if (appearance.terrain === 'gas') return !data.faces && data.width === width && data.height === width / 2
    && valid(data.surface, width * width * 2);
  const size = Math.round(width * 5 / 16);
  return data.size === size && data.faces?.length === 6
    && data.faces.every(face => face instanceof Uint16Array && face.length === size * size * 4)
    && (appearance.terrain === 'ocean'
      ? data.liquidFaces?.length === 6 && data.liquidFaces.every(face => valid(face, size * size * 4))
      : !data.liquidFaces);
}

function openCache() {
  return database ??= new Promise<IDBDatabase | undefined>(resolve => {
    try {
      const request = indexedDB.open('surv-terrain-v1', 1);
      request.onupgradeneeded = () => {
        for (const name of Object.keys(limits)) {
          request.result.createObjectStore(name, { keyPath: 'key' }).createIndex('used', 'used');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

async function read(store: Store, key: string): Promise<Terrain | undefined> {
  const db = await openCache();
  if (!db) return;
  return new Promise(resolve => {
    try {
      const transaction = db.transaction(store, 'readwrite');
      const entries = transaction.objectStore(store);
      const request = entries.get(key);
      let data: Terrain | undefined;
      request.onsuccess = () => {
        const entry = request.result as Entry | undefined;
        if (entry) { data = entry.data; entries.put({ ...entry, used: Date.now() }); }
      };
      transaction.oncomplete = () => resolve(data);
      transaction.onerror = transaction.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

async function write(store: Store, key: string, data: Terrain) {
  const db = await openCache();
  if (!db) return;
  // Await the clone before handing transferable buffers back to the UI.
  await new Promise<void>(resolve => {
    try {
      const transaction = db.transaction(store, 'readwrite');
      const entries = transaction.objectStore(store);
      entries.put({ key, used: Date.now(), data } satisfies Entry);
      function trim(excess: number, bytes: number) {
        if (excess <= 0 && bytes <= detailByteLimit) return;
        const cursor = entries.index('used').openKeyCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item || (excess <= 0 && bytes <= detailByteLimit)) return;
          entries.delete(item.primaryKey);
          excess--;
          if (store === 'detail') bytes -= detailKeyBytes(item.primaryKey);
          item.continue();
        };
      }
      if (store === 'base') {
        const count = entries.count();
        count.onsuccess = () => trim(count.result - limits.base, 0);
      } else {
        // Read keys only, not full texture values. All existing v1 detail
        // records already encode dimensions and terrain in their keys.
        const keys = entries.getAllKeys();
        keys.onsuccess = () => trim(keys.result.length - limits.detail,
          keys.result.reduce<number>((sum, key) => sum + detailKeyBytes(key), 0));
      }
      transaction.oncomplete = transaction.onerror = transaction.onabort = () => resolve();
    } catch { resolve(); }
  });
}

export async function loadOrCreateTerrain(appearance: PlanetAppearance, width: number,view?:Vec3): Promise<Terrain> {
  // Keep tiny base maps separate from detail; detail storage is bounded
  // by both entry count and uncompressed texel bytes.
  const store = width === 64 ? 'base' : 'detail';
  const key = terrainCacheKey(appearance, width);
  const cached = await read(store, key);
  if (cached && validTerrain(cached, appearance, width)) return cached;
  if (appearance.terrain !== 'gas' && typeof self !== 'undefined' && typeof document === 'undefined') await prepareOptionalWasm();
  const data = view && width>=512 ? createTiledGlobeTexture(appearance,width,view) : createGlobeTexture(appearance, width);
  await write(store, key, data);
  return data;
}
