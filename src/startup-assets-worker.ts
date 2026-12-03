import { appearanceColumnKey, createAtmosphereColumnData } from './atmosphere-column';
import { createGlobeTexture } from './terrain';
import type { PlanetAppearance } from './space-scene';

const surfaceAssetKey = (appearance: PlanetAppearance) =>
  JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant ?? 0]);

export type StartupRequest =
  | { kind: 'prepare'; appearances: PlanetAppearance[] }
  | { kind: 'column'; id: number; key: string };

export type StartupResponse =
  | { kind: 'surface'; key: string; data: ReturnType<typeof createGlobeTexture> }
  | { kind: 'progress'; completed: number; total: number }
  | { kind: 'prepared' }
  | { kind: 'column-preloaded'; key: string; data: Uint16Array }
  | { kind: 'column'; id: number; data: Uint16Array }
  | { kind: 'error'; id?: number; message: string };

const memory = new Map<string, Blob>();
const residentBudget = 64 * 1024 * 1024;
const columnBytes = 576 * 768 * 4 * 2;
let database: Promise<IDBDatabase | undefined> | undefined;

function openCache() {
  return database ??= new Promise<IDBDatabase | undefined>(resolve => {
    try {
      const request = indexedDB.open('surv-optical-columns-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('columns');
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

async function cacheRead(key: string, onlyKey = false): Promise<Blob | string | undefined> {
  if (memory.has(key)) return onlyKey ? key : memory.get(key);
  const db = await openCache();
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const store = db.transaction('columns', 'readonly').objectStore('columns');
      const request = onlyKey ? store.getKey(key) : store.get(key);
      request.onsuccess = () => resolve(request.result as Blob | string | undefined);
      request.onerror = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

async function cacheWrite(key: string, data: Blob) {
  const db = await openCache();
  if (db) {
    const saved = await new Promise<boolean>(resolve => {
      try {
        const transaction = db.transaction('columns', 'readwrite');
        transaction.objectStore('columns').put(data, key);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = transaction.onabort = () => resolve(false);
      } catch { resolve(false); }
    });
    if (saved) return;
  }
  // Storage can be disabled or full. Keep the same losslessly compressed
  // data in the worker rather than reverting to a different integrator.
  memory.set(key, data);
}

async function encode(data: Uint16Array) {
  const blob = new Blob([data.buffer as ArrayBuffer]);
  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') return blob;
  const compressed = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return compressed.slice(0, compressed.size, 'application/gzip');
}

async function decode(blob: Blob) {
  const buffer = blob.type === 'application/gzip'
    ? await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : await blob.arrayBuffer();
  if (buffer.byteLength !== columnBytes) throw new Error('Invalid cached atmosphere column');
  return new Uint16Array(buffer);
}

function send(message: StartupResponse, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

async function prepare(appearances: PlanetAppearance[]) {
  const surfaces = new Map(appearances.map(appearance => [surfaceAssetKey(appearance), appearance]));
  const columns = new Set(appearances.map(appearanceColumnKey).filter(key => (JSON.parse(key)[0] as number) > 1));
  const total = surfaces.size + columns.size;
  let completed = 0;
  send({ kind: 'progress', completed, total });
  for (const [key, appearance] of surfaces) {
    const data = createGlobeTexture(appearance, 64);
    const transfer = data.faces ? [...data.faces, ...(data.liquidFaces ?? [])].map(face => face.buffer as ArrayBuffer)
      : [data.surface!.buffer as ArrayBuffer];
    send({ kind: 'surface', key, data }, transfer);
    send({ kind: 'progress', completed: ++completed, total });
  }
  let residentBytes = 0;
  for (const key of columns) {
    const keepResident = residentBytes + columnBytes <= residentBudget;
    let column: Uint16Array | undefined;
    // A bounded CPU-resident cache avoids even disk reads on most system
    // transitions. Additional profiles stay in lossless persistent storage.
    const cached = await cacheRead(key, !keepResident);
    if (cached === undefined) {
      column = createAtmosphereColumnData(key);
      await cacheWrite(key, await encode(column));
    } else if (keepResident && cached instanceof Blob) {
      try { column = await decode(cached); }
      catch {
        column = createAtmosphereColumnData(key);
        await cacheWrite(key, await encode(column));
      }
    }
    if (keepResident && column) {
      residentBytes += column.byteLength;
      send({ kind: 'column-preloaded', key, data: column }, [column.buffer as ArrayBuffer]);
    }
    send({ kind: 'progress', completed: ++completed, total });
  }
  send({ kind: 'prepared' });
}

self.addEventListener('message', ({ data }: MessageEvent<StartupRequest>) => {
  void (async () => {
    if (data.kind === 'prepare') {
      await prepare(data.appearances);
    } else {
      const cached = await cacheRead(data.key);
      if (!(cached instanceof Blob)) throw new Error('Prepared atmosphere column is missing');
      const column = await decode(cached);
      send({ kind: 'column', id: data.id, data: column }, [column.buffer as ArrayBuffer]);
    }
  })().catch(error => send({ kind: 'error', id: data.kind === 'column' ? data.id : undefined,
    message: error instanceof Error ? error.message : String(error) }));
});
