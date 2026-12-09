import test from 'node:test';
import assert from 'node:assert/strict';
import { parseImport, parseLocalImport, validateRows } from '../city-viewer/js/metadata.js';
import { convertCoordinate } from '../city-viewer/js/coordinates.js';
import { LOCAL_STORAGE_PREFIX, loadLocalRows, saveLocalRows, clearLocalRows } from '../city-viewer/js/data-store.js';

const opts = { format: 'json', confirmedBaidu: true, coordinateSystem: 'BD-09' };
const point = (panoId, changes = {}) => ({ panoId, lng: 110.12, lat: 29.5, source: 'baidu', heading: 23, pitch: -0.5, zoom: 0, links: [], date: '20240229', ...changes });
const envelope = (...records) => JSON.stringify({ name: '合成导入用例', customCoordinates: records });
const row = id => [id, 110.12, 29.5, '', '', null, false, true, 'baidu'];

test('customCoordinates preserves IDs, explicit date and view information; 360° wraps only in this source schema', () => {
  const id = '000000000000000000000000007';
  const input = point(id, { heading: 360, links: ['sibling'], extra: { country: 'CN' } });
  const result = parseLocalImport('\ufeff' + envelope(input), opts);
  assert.deepEqual([result.inputCount, result.duplicateCount, result.headingNormalized], [1, 0, 1]);
  assert.deepEqual(result.payload.customCoordinates, [input]);
  assert.deepEqual(result.rows[0], [id, 110.12, 29.5, '', '2024-02-29', 0, false, true, 'baidu', {
    source: 'baidu', links: ['sibling'], pitch: -0.5, zoom: 0, extra: { country: 'CN', date: '20240229', originalHeading: 360 },
  }]);
  assert.deepEqual(parseImport(JSON.stringify({ coordinateSystem: 'BD-09', rows: result.rows }), opts), result.rows);
  const invalid = row('raw'); invalid[5] = 360;
  assert.throws(() => parseLocalImport(JSON.stringify([invalid]), opts), /heading/);
  assert.throws(() => validateRows([invalid]), /heading/);
});

test('coordinates are converted only from the declared system; explicit dates take priority over panoid/absent dates', () => {
  const record = point('01028400001406121604545075A', { source: 'baidu_pano', extra: { imageDate: '2024-02-28' } });
  const options = { ...opts, coordinateSystem: 'GCJ-02' };
  const [saved] = parseImport(envelope(record), options);
  assert.deepEqual(saved.slice(1, 3), convertCoordinate(record.lng, record.lat, 'GCJ-02', 'BD-09'));
  assert.equal(saved[4], '2024-02-28');
  assert.equal(parseImport(envelope(point(record.panoId, { date: undefined })), opts)[0][4], '');
  assert.throws(() => parseLocalImport(envelope(record), { ...opts, coordinateSystem: undefined }), /coordinateSystem/);
  assert.throws(() => parseLocalImport(JSON.stringify({ customCoordinates: [record], coordinateSystem: 'WGS84' }), options), /coordinateSystem/);
  assert.throws(() => parseLocalImport(envelope({ ...record, coordinateSystem: 'BD-09' }), options), /Row 1:.*coordinateSystem/);
});

test('local import keeps the first valid record per ID in input order; strict archive import still rejects duplicates', () => {
  const a = point('001'), input = envelope(a, point('002'), { ...a, lng: 118, date: '20220923' }, a);
  const { rows, inputCount, duplicateCount } = parseLocalImport(input, opts);
  assert.deepEqual(rows.map(r => r[0]), ['001', '002']);
  assert.deepEqual(rows[0].slice(1, 5), [a.lng, a.lat, '', '2024-02-29']);
  assert.equal(inputCount, 4); assert.equal(duplicateCount, 2);
  assert.throws(() => parseImport(input, opts), /Duplicate panoid/);
  const plain = JSON.stringify(row('A'));
  assert.equal(parseLocalImport(`${plain}\n${plain}`, { ...opts, format: 'jsonl' }).duplicateCount, 1);
});

test('dedupe never conceals invalid later rows, foreign markers, malformed dates or invalid coordinates', () => {
  const a = point('A');
  for (const changes of [{ lng: null }, { lat: '29' }, { lat: 91 }, { panoId: 123 }, { date: '20230229' }, { heading: 361 }, { heading: -1 },
    { source: 'google' }, { provider: 'tencent' }, { links: ['https://map.qq.com/'] }, { extra: { history: [{ provider: 'google' }] } }]) {
    assert.throws(() => parseLocalImport(envelope(a, { ...a, ...changes }), opts), /Row 2:/);
  }
  assert.throws(() => parseLocalImport(envelope(a), { ...opts, confirmedBaidu: false }), /Confirm/);
  assert.throws(() => parseLocalImport(JSON.stringify({ source: 'tencent', customCoordinates: [a] }), opts), /Baidu/);
  assert.throws(() => parseLocalImport(JSON.stringify({ customCoordinates: [a], rows: [] }), opts), /exactly one/);
  assert.throws(() => parseLocalImport(JSON.stringify({ customCoordinates: {} }), opts), /array/);
  assert.throws(() => parseLocalImport(JSON.stringify([{ panoid: 'A', longitude: 10, latitude: 10, unused: { provider: 'google' } }]), opts), /Row 1:.*Non-Baidu/);
  assert.throws(() => validateRows(Array(2)), /Row 1:/);
});

function useFallback(t) {
  const oldLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const oldDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const values = new Map();
  const store = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  t.after(() => {
    if (oldLocal) Object.defineProperty(globalThis, 'localStorage', oldLocal); else delete globalThis.localStorage;
    if (oldDb) Object.defineProperty(globalThis, 'indexedDB', oldDb); else delete globalThis.indexedDB;
  });
  return { values, store };
}

test('legacy storage preserves broken data until explicit clear; empty snapshots differ from absence and keys stay isolated', async t => {
  const { values } = useFallback(t), key = LOCAL_STORAGE_PREFIX + 'local';
  values.set('unrelated', 'protected');
  await assert.rejects(loadLocalRows('../local'), /Invalid local collection id/);
  assert.equal(await loadLocalRows('local'), null);
  values.set(key, JSON.stringify([row('old')]));
  assert.deepEqual(await loadLocalRows('local'), [row('old')]);
  values.set(key, '{broken');
  await assert.rejects(loadLocalRows('local'), SyntaxError);
  assert.equal(values.get(key), '{broken');
  await clearLocalRows('local');
  assert.deepEqual(await saveLocalRows('local', []), []);
  assert.deepEqual(await loadLocalRows('local'), []);
  await saveLocalRows('320100', [row('city')]);
  await clearLocalRows('local');
  assert.equal(await loadLocalRows('local'), null);
  assert.deepEqual(await loadLocalRows('320100'), [row('city')]);
  assert.equal(values.get('unrelated'), 'protected');
});

test('disabled IndexedDB can read old JSON but never replaces a pointer to an existing database', async t => {
  const { values } = useFallback(t), key = LOCAL_STORAGE_PREFIX + 'local';
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get() { throw new DOMException('disabled', 'SecurityError'); } });
  values.set(key, JSON.stringify([row('old')]));
  assert.deepEqual(await loadLocalRows('local'), [row('old')]);
  const marker = '{"storage":"indexeddb","version":1}';
  values.set(key, marker);
  await assert.rejects(loadLocalRows('local'), /IndexedDB/);
  await assert.rejects(saveLocalRows('local', [row('replacement')]), /IndexedDB/);
  await assert.rejects(clearLocalRows('local'), /IndexedDB/);
  assert.equal(values.get(key), marker);
});

test('fallback quota, cross-chunk duplicates and cancellation cannot replace the previous snapshot', async t => {
  const { store, values } = useFallback(t), key = LOCAL_STORAGE_PREFIX + 'local';
  const before = [row('old')], text = JSON.stringify(before);
  await saveLocalRows('local', before);
  const many = Array.from({ length: 1200 }, (_, n) => row(String(n)));
  await assert.rejects(saveLocalRows('local', [...many, many[0]]), /Duplicate/);
  const huge = row('big'); huge[3] = 'x'.repeat(5 * 1024 * 1024);
  await assert.rejects(saveLocalRows('local', [huge]), /容量/);
  const cancel = new AbortController();
  const saving = saveLocalRows('local', many, { signal: cancel.signal });
  setTimeout(() => cancel.abort(), 0);
  await assert.rejects(saving, { name: 'AbortError' });
  await assert.rejects(clearLocalRows('local', { signal: cancel.signal }), { name: 'AbortError' });
  store.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  await assert.rejects(saveLocalRows('local', many.slice(0, 3)), { name: 'QuotaExceededError' });
  assert.equal(values.get(key), text);
  assert.deepEqual(await loadLocalRows('local'), before);
});
