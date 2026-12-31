/* Minimal promise wrapper around IndexedDB. No dependencies. */

const DB_NAME = 'brewlog';
const DB_VERSION = 4;   // 2 adds `brews`, 3 `visits` and `hearts`, 4 `comments`

let _db = null;

/* Safari (the installed iPhone app especially) sometimes never answers the
   first open after a reload, which left a blank screen. Nudge it the way the
   known workaround does, and ask again if it stays silent. */
let _opening = null;
export function openDB() {
  if (_db) return Promise.resolve(_db);
  if (_opening) return _opening;
  _opening = (async () => {
    for (let attempt = 0; ; attempt++) {
      try { await Promise.race([indexedDB.databases?.(), new Promise(r => setTimeout(r, 300))]); } catch {}
      const db = await Promise.race([openOnce(), new Promise(r => setTimeout(() => r(null), 2500))]);
      if (db) return (_db = db);
      if (attempt >= 3) throw new Error('The on-device database did not open');
    }
  })().finally(() => { _opening = null; });
  return _opening;
}

function openOnce() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains('beans')) {
        const s = db.createObjectStore('beans', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
      }
      if (!db.objectStoreNames.contains('cafes')) {
        const s = db.createObjectStore('cafes', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
      }
      if (!db.objectStoreNames.contains('brews')) {
        const s = db.createObjectStore('brews', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
        s.createIndex('bean_id', 'bean_id');
      }
      if (!db.objectStoreNames.contains('visits')) {
        const s = db.createObjectStore('visits', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
        s.createIndex('cafe_id', 'cafe_id');
      }
      if (!db.objectStoreNames.contains('hearts')) {
        const s = db.createObjectStore('hearts', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
      }
      if (!db.objectStoreNames.contains('comments')) {
        const s = db.createObjectStore('comments', { keyPath: 'id' });
        s.createIndex('updated_at', 'updated_at');
      }
      // blobs: { key, blob } — keyed by `${kind}:${id}:${variant}`
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'k' });
      }
      void e;
    };
    // a late answer to an attempt we gave up on: keep one connection only
    req.onsuccess = () => { if (_db && _db !== req.result) req.result.close(); else resolve(req.result); };
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    try { out = fn(s); } catch (err) { reject(err); return; }
    /* `'result' in out` rather than a truthiness test on out.result: a get
       that finds nothing has result === undefined, and the old check handed
       the caller the IDBRequest itself. That object is truthy, so every
       `if (row)` downstream passed and the next put threw DataCloneError. */
    t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const idb = {
  get:    (store, key)  => tx(store, 'readonly',  s => s.get(key)),
  all:    (store)       => tx(store, 'readonly',  s => s.getAll()),
  keys:   (store)       => tx(store, 'readonly',  s => s.getAllKeys()),
  put:    (store, val)  => tx(store, 'readwrite', s => s.put(val)),
  putAll: (store, vals) => tx(store, 'readwrite', s => { vals.forEach(v => s.put(v)); return null; }),
  del:    (store, key)  => tx(store, 'readwrite', s => s.delete(key)),
  clear:  (store)       => tx(store, 'readwrite', s => s.clear()),
};

/* ---- meta helpers ---- */
export async function metaGet(k, dflt = null) {
  const r = await idb.get('meta', k);
  return r ? r.v : dflt;
}
export function metaSet(k, v) { return idb.put('meta', { k, v }); }

/* ---- blob helpers ---- */
export async function getBlob(key) {
  const r = await idb.get('blobs', key);
  return r ? r.blob : null;
}
export function putBlob(key, blob) { return idb.put('blobs', { key, blob }); }
export function delBlob(key) { return idb.del('blobs', key); }
