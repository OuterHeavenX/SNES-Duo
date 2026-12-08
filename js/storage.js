// IndexedDB storage: ROM library, battery saves (SRAM), save states, settings.
const DB_NAME = 'snes-duo';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('roms')) db.createObjectStore('roms', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sram')) db.createObjectStore('sram');
      if (!db.objectStoreNames.contains('states')) db.createObjectStore('states');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function romId(bytes) {
  // short content hash so the same game maps to the same saves
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  if (crypto && crypto.subtle) {
    const h = await crypto.subtle.digest('SHA-1', buf);
    return Array.from(new Uint8Array(h)).slice(0, 10).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let x = 2166136261;
  for (let i = 0; i < bytes.length; i += 7) x = Math.imul(x ^ bytes[i], 16777619) >>> 0;
  return x.toString(16) + '-' + bytes.length.toString(16);
}

export const Store = {
  putRom: (rec) => tx('roms', 'readwrite', s => s.put(rec)),
  getRom: (id) => tx('roms', 'readonly', s => s.get(id)),
  deleteRom: (id) => tx('roms', 'readwrite', s => s.delete(id)),
  listRoms: () => tx('roms', 'readonly', s => s.getAll()).then(list =>
    (list || []).map(r => ({ id: r.id, name: r.name, title: r.title, lastPlayed: r.lastPlayed, size: r.data ? r.data.byteLength : 0 }))
      .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))),
  putSram: (id, data) => tx('sram', 'readwrite', s => s.put(data, id)),
  getSram: (id) => tx('sram', 'readonly', s => s.get(id)),
  putState: (id, slot, st) => tx('states', 'readwrite', s => s.put(st, id + ':' + slot)),
  getState: (id, slot) => tx('states', 'readonly', s => s.get(id + ':' + slot)),
  deleteStates: (id) => openDb().then(db => new Promise((resolve) => {
    const t = db.transaction('states', 'readwrite');
    const s = t.objectStore('states');
    for (let i = 0; i < 5; i++) s.delete(id + ':' + i);
    t.oncomplete = resolve; t.onerror = resolve;
  })),
  getKV: (k) => tx('kv', 'readonly', s => s.get(k)),
  putKV: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
};
