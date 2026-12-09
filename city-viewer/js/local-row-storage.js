import { validateRows } from './metadata.js';

export const LOCAL_STORAGE_PREFIX = 'baidu-panorama-workbench:v1:';
const DB_NAME = `${LOCAL_STORAGE_PREFIX}local-rows`;
const STORE = 'snapshots';
const MARKER = '{"storage":"indexeddb","version":1}';
const CHUNK_ROWS = 512;
const LEGACY_MAX_CHARS = 5 * 1024 * 1024;

function collectionKey(id) {
  if (typeof id !== 'string' || (id !== 'local' && !/^\d{6}$/.test(id))) throw new Error('Invalid local collection id');
  return LOCAL_STORAGE_PREFIX + id;
}
function legacyStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}
async function openDatabase() {
  try {
    const factory = globalThis.indexedDB;
    if (!factory) return null;
    return await new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error('本地数据库被其他页面占用，请关闭其他工作台标签后重试。')); };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) db.close();
        else { db.onversionchange = () => db.close(); resolve(db); }
      };
    });
  } catch (error) {
    if (['SecurityError', 'NotAllowedError', 'InvalidStateError', 'NotSupportedError'].includes(error?.name)) return null;
    throw error;
  }
}

// A collection's manifest ([id,-1]) and chunks ([id,0..n)) share ONE transaction.
// Queue each next request from the previous success event. This both keeps the
// transaction active and allows the browser to process input between chunks.
function transaction(db, mode, signal, run) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result, failure;
    const abort = error => {
      try { tx.abort(); failure = error; } catch { /* Already committed/aborted; let its event settle the result. */ }
    };
    const cancel = () => abort(signal.reason);
    const cleanup = () => signal?.removeEventListener('abort', cancel);
    tx.oncomplete = () => { cleanup(); resolve(result); };
    tx.onabort = () => { cleanup(); reject(failure ?? tx.error ?? new Error('本地数据库事务已中止。')); };
    signal?.addEventListener('abort', cancel, { once: true });
    const next = (request, callback) => {
      request.onsuccess = () => {
        try { signal?.throwIfAborted(); callback(request.result); } catch (error) { abort(error); }
      };
    };
    try { run(tx.objectStore(STORE), next, value => { result = value; }); } catch (error) { abort(error); }
  });
}
const rangeFor = id => IDBKeyRange.bound([id, -1], [id, Number.MAX_SAFE_INTEGER]);
const checkChunk = (chunk, seen, offset) => validateRows(chunk, { seen, offset });

function readSnapshot(db, id, signal) {
  return transaction(db, 'readonly', signal, (store, next, done) => {
    let count, part = 0;
    const rows = [], seen = new Set();
    next(store.openCursor(rangeFor(id)), cursor => {
      if (!cursor) {
        if (count !== undefined && rows.length !== count) throw new Error('本地数据分块不完整，旧缓存未删除。');
        done(count === undefined ? null : rows);
        return;
      }
      const number = cursor.key[1], value = cursor.value;
      if (number === -1) {
        if (value?.version !== 1 || !Number.isSafeInteger(value.count) || value.count < 0) throw new Error('本地数据清单无效。');
        count = value.count;
      } else {
        if (count === undefined || number !== part++ || !Array.isArray(value) || !value.length || value.length !== Math.min(CHUNK_ROWS, count - rows.length)) throw new Error('本地数据分块无效。');
        rows.push(...checkChunk(value, seen, rows.length));
      }
      cursor.continue();
    });
  });
}
function writeSnapshot(db, id, rows, signal) {
  return transaction(db, 'readwrite', signal, (store, next, done) => {
    const seen = new Set(), valid = [];
    let offset = 0, part = 0;
    const putChunk = () => {
      if (offset === rows.length) { done(valid); return; }
      const chunk = checkChunk(rows.slice(offset, offset + CHUNK_ROWS), seen, offset);
      valid.push(...chunk); offset += chunk.length;
      next(store.put(chunk, [id, part++]), putChunk);
    };
    next(store.delete(rangeFor(id)), () => next(store.put({ version: 1, count: rows.length }, [id, -1]), putChunk));
  });
}

// Old v1 data remains readable and untouched until a successful write/explicit
// clear. Only browsers without IndexedDB use the size-limited text fallback.
async function legacyRows(rows, signal, stringify) {
  if (!Array.isArray(rows)) throw new Error('Rows must be an array');
  const valid = [], chunks = [], seen = new Set();
  let chars = 2;
  for (let offset = 0; offset < rows.length; offset += CHUNK_ROWS) {
    signal?.throwIfAborted();
    const chunk = checkChunk(rows.slice(offset, offset + CHUNK_ROWS), seen, offset);
    valid.push(...chunk);
    if (stringify) {
      const text = JSON.stringify(chunk).slice(1, -1);
      chars += text.length + (offset ? 1 : 0);
      if (chars > LEGACY_MAX_CHARS) throw new Error('当前浏览器没有可用的 IndexedDB，本地文本缓存容量不足；已有记录未更改。');
      chunks.push(text);
    }
    if (offset + CHUNK_ROWS < rows.length) await new Promise(resolve => setTimeout(resolve, 0));
  }
  signal?.throwIfAborted();
  return { valid, text: stringify ? `[${chunks.join(',')}]` : null };
}
function noDatabase() { throw new Error('此缓存保存在 IndexedDB 中，请在可访问该数据库的浏览器环境中重试。'); }

export async function loadLocalRows(id, { signal } = {}) {
  const key = collectionKey(id);
  signal?.throwIfAborted();
  const db = await openDatabase();
  if (db) {
    try {
      const rows = await readSnapshot(db, id, signal);
      if (rows !== null) return rows;
    } finally { db.close(); }
  }
  signal?.throwIfAborted();
  const text = legacyStorage()?.getItem(key);
  if (text == null) return null;
  if (text === MARKER) noDatabase();
  return (await legacyRows(JSON.parse(text), signal, false)).valid;
}

export async function saveLocalRows(id, rows, { signal } = {}) {
  const key = collectionKey(id);
  if (!Array.isArray(rows)) throw new Error('Rows must be an array');
  signal?.throwIfAborted();
  const db = await openDatabase();
  if (db) {
    try {
      const valid = await writeSnapshot(db, id, rows, signal);
      // The database is authoritative; localStorage can be disabled or full.
      // Never reject after commit or erase the legacy value before commit.
      try { legacyStorage()?.setItem(key, MARKER); } catch { /* Optional pointer only. */ }
      return valid;
    } finally { db.close(); }
  }
  const store = legacyStorage();
  if (!store) throw new Error('Local storage is unavailable');
  if (store.getItem(key) === MARKER) noDatabase();
  const { valid, text } = await legacyRows(rows, signal, true);
  signal?.throwIfAborted();
  store.setItem(key, text);
  return valid;
}

export async function clearLocalRows(id, { signal } = {}) {
  const key = collectionKey(id);
  signal?.throwIfAborted();
  const db = await openDatabase();
  if (db) {
    try { await transaction(db, 'readwrite', signal, store => store.delete(rangeFor(id))); }
    finally { db.close(); }
  } else {
    signal?.throwIfAborted();
    if (legacyStorage()?.getItem(key) === MARKER) noDatabase();
  }
  legacyStorage()?.removeItem(key);
}
