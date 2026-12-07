import { createGlobeTexture } from './terrain';
import type { PlanetAppearance } from './space-scene';

type Terrain = ReturnType<typeof createGlobeTexture>;
type Entry = { key: string; used: number; data: Terrain };
const limits = { base: 2048, detail: 4 } as const;
type Store = keyof typeof limits;
let database: Promise<IDBDatabase | undefined> | undefined;

// Version the generator, not the application build. A terrain-model change
// must bump this version; dimensions and all generator inputs are in the key.
export function terrainCacheKey(appearance: PlanetAppearance, width: number) {
  return JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant ?? 0, width]);
}

export function validTerrain(data: Terrain | undefined, appearance: PlanetAppearance, width: number) {
  if (!data) return false;
  const valid = (value: unknown, bytes: number) => value instanceof Uint8Array && value.byteLength === bytes;
  if (appearance.terrain === 'gas') return !data.faces && data.width === width && data.height === width / 2
    && valid(data.surface, width * width * 2);
  const size = Math.round(width * 5 / 16);
  return data.size === size && data.faces?.length === 6
    && data.faces.every(face => valid(face, size * size * 4))
    && (appearance.terrain === 'ocean'
      ? data.liquidFaces?.length === 6 && data.liquidFaces.every(face => valid(face, size * size * 2))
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
      const count = entries.count();
      count.onsuccess = () => {
        let excess = count.result - limits[store];
        if (excess <= 0) return;
        const cursor = entries.index('used').openKeyCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item || excess <= 0) return;
          entries.delete(item.primaryKey);
          excess--;
          item.continue();
        };
      };
      transaction.oncomplete = transaction.onerror = transaction.onabort = () => resolve();
    } catch { resolve(); }
  });
}

export async function loadOrCreateTerrain(appearance: PlanetAppearance, width: number): Promise<Terrain> {
  // The two pools bound storage independently: at supported resolutions the
  // detail pool holds at most four full maps, and the base pool only 64-wide maps.
  const store = width === 64 ? 'base' : 'detail';
  const key = terrainCacheKey(appearance, width);
  const cached = await read(store, key);
  if (cached && validTerrain(cached, appearance, width)) return cached;
  const data = createGlobeTexture(appearance, width);
  await write(store, key, data);
  return data;
}
