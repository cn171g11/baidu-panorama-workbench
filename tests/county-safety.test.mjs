import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,lstat} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {writeSnapshotFiles} from '../tools/counties/snapshot-files.mjs';
import {parseLocalImport, validateRows} from '../city-viewer/js/metadata.js';
import {registerHooks} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
const row=extras=>['safety-fixture',117,37,'','',null,false,true,'baidu',extras];
test('county snapshot rejects file links before writing any destination or changing original',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'baidu-county-snapshot-'));t.after(()=>rm(root,{recursive:true}));
 const folder=path.join(root,'snapshots');await mkdir(folder);const original=path.join(root,'original.json');await writeFile(original,'original archive');await writeFile(path.join(folder,'371600.geojson'),'old boundary');
 try{await symlink(original,path.join(folder,'371600.json'),'file');}catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.skip('Host does not permit creating file symlinks');return;}throw error;}
 await assert.rejects(writeSnapshotFiles(folder,[['371600.geojson','new boundary'],['371600.json','new descriptor']]),/Unsafe/);
 assert.equal(await readFile(original,'utf8'),'original archive');assert.equal(await readFile(path.join(folder,'371600.geojson'),'utf8'),'old boundary');assert((await lstat(path.join(folder,'371600.json'))).isSymbolicLink());
});
test('county snapshot regular-file atomic replacement cleans private temporary files',async t=>{
 const folder=await mkdtemp(path.join(os.tmpdir(),'baidu-county-snapshot-safe-'));t.after(()=>rm(folder,{recursive:true}));await writeFile(path.join(folder,'371600.json'),'old');
 await writeSnapshotFiles(folder,[['371600.geojson','geometry'],['371600.parent.geojson','parent'],['371600.json','descriptor']]);
 assert.equal(await readFile(path.join(folder,'371600.json'),'utf8'),'descriptor');assert.deepEqual((await readdir(folder)).sort(),['371600.geojson','371600.json','371600.parent.geojson']);
 await assert.rejects(writeSnapshotFiles(folder,[['../original.json','bad']]),/Invalid/);
});
test('nested forbidden provider markers cannot bypass Baidu isolation',()=>{
 for(const key of ['providerSource','tx','腾讯街景'])assert.throws(()=>validateRows([row({extra:{evidence:{[key]:'tencent'}}})]),/Non-Baidu field/);
 assert.doesNotThrow(()=>validateRows([row({extra:{evidence:{country:'CN',provider:'baidu'}}})]));
});
test('only a committed new local import clears the selected county and aborts its pending loaders', async t => {
  // Run the actual app handlers; control the storage commit and the street response independently.
  // The other IDB/Edge tests exercise the native transactions and real module Worker.
  const city = '371600', county = '371602', province = '山东省', blueKey = 'a'.repeat(16);
  const files = ['001','002'].map(n => `baidu/${city}/counties/${county}/points-${n}.json`), blueFile = `${blueKey}/points-001.json.gz`;
  const makeRow = id => [id, 117, 37, '', '', null, false, true, 'baidu'];
  // The deep link selects only the final one-row shard of a declared two-shard county.
  const area = { id: county, cityId: city, name: '滨城区', coordinateSystem: 'BD-09', kind: 'county', count: 25001, bounds: null, files };
  const collection = { id: city, name: '滨州市', province, coordinateSystem: 'BD-09', partition: 'osm-county-wgs84-v1', count: area.count, files, counties: [area], partitionSummary: { matched: area.count, unmatched: 0, ambiguous: 0, total: area.count } };
  let persisted = [makeRow('already-local')], writes = 0, saving, holdStreet = false, street, blue;
  let layers;
  const store = {
    observeMap(rows, context, dots) { layers = [rows, context, dots].map(group => group.map(row => row[0])); },
    loadCatalog: async () => ({ total: area.count, collections: [collection] }), loadLocalRows: async () => structuredClone(persisted),
    loadCollection: async (_collection, { county: selected, part, signal }) => {
      if (holdStreet && selected === county && part === '1') { street = { signal, ...Promise.withResolvers() }; await street.promise; }
      return [[...makeRow('published'), {sourceType:'hidden',isHidden:true}]]; // Even a late result after abort must not restore the old county.
    },
    async saveLocalRows(_id, rows, { signal }) {
      writes++; const commit = Promise.withResolvers(); saving = commit;
      const abort = () => commit.reject(signal.reason); signal.addEventListener('abort', abort, { once: true });
      try { await commit.promise; signal.throwIfAborted(); persisted = structuredClone(rows); return rows; }
      finally { signal.removeEventListener('abort', abort); }
    },
    clearLocalRows: async () => { throw Error('Unexpected explicit clear'); },
  };
  class Element {
    constructor(text = '', value = '') { this.textContent = text; this.value = value; this.options = []; this.dataset = {}; this.style = { setProperty() {} }; this.listeners = new Map(); }
    set innerHTML(markup) { if (markup.startsWith('<option')) this.replaceChildren(new Element()); }
    replaceChildren(...nodes) { this.options = nodes; this.value = nodes[0]?.value ?? ''; }
    add(node) { this.options.push(node); }
    addEventListener(type, fn) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); }
    fire(type) { return Promise.all((this.listeners.get(type) ?? []).map(fn => fn({ target: this, currentTarget: this }))); }
    querySelector() { return new Element(); } querySelectorAll() { return []; } append() {}
    removeAttribute(key) { delete this[key]; } setAttribute(key, v) { this[key] = v; } getBoundingClientRect() { return { height: 100 }; }
  }
  const nodes = new Map(), get = id => { if (!nodes.has(id)) nodes.set(id, new Element('', id === 'kind-filter' ? 'all' : '')); return nodes.get(id); };
  const win = { addEventListener() {}, __BAIDU_BLUE_DOTS_DISABLED__: true };
  const doc = { getElementById: get, createElement: () => new Element(), createTextNode: text => new Element(text), querySelectorAll: () => [], addEventListener() {}, body: new Element() };
  class WorkerAdapter {
    postMessage({ jobId, text, options }) {
      let data; try { data = { jobId, ok: true, ...parseLocalImport(text, options) }; } catch (error) { data = { jobId, ok: false, error: error.message }; }
      queueMicrotask(() => this.onmessage({ data }));
    }
    terminate() {}
  }
  for (const [key, value] of Object.entries({ window: win, document: doc, Option: Element, Worker: WorkerAdapter, location: { search: `?city=${city}&county=${county}&part=1&kind=hidden` }, __countyImportFixture: store })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else delete globalThis[key]; });
  }
  // Do not keep the Node test process alive for the app's cosmetic notice/dialog timeouts.
  const nativeTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const timer = nativeTimeout(fn, ms, ...args);
    if (ms >= 1000) timer.unref();
    return timer;
  });
  const app = new URL('../city-viewer/js/app.js?county-import-commit', import.meta.url).href;
  const stub = 'data:text/javascript,' + encodeURIComponent('export const {loadCatalog,loadCollection,loadLocalRows,saveLocalRows,clearLocalRows}=globalThis.__countyImportFixture;');
  // Inspect the actual rows the app passes to the map, including context and blue layers.
  const mapURL = JSON.stringify(new URL('../city-viewer/js/map.js', import.meta.url).href);
  const mapProbe = 'data:text/javascript,' + encodeURIComponent(`export * from ${mapURL}; import {renderMap as draw} from ${mapURL}; export function renderMap(s,r,m,c=[],b=[]){globalThis.__countyImportFixture.observeMap(r,c,b);return draw(s,r,m,c,b);}`);
  const replacements = new Map([['./data-store.js', stub], ['./map.js', mapProbe]]);
  const hook = registerHooks({ resolve(spec, ctx, next) { return ctx.parentURL === app && replacements.has(spec) ? { shortCircuit: true, url: replacements.get(spec) } : next(spec, ctx); } });
  try { await import(app); } finally { hook.deregister(); }
  t.mock.method(globalThis, 'fetch', async (input, { signal } = {}) => {
    const url = String(input);
    if (url.endsWith('/city-manifest.json')) return Response.json({ schemaVersion: 1, provider: 'baidu', source: 'github-pages', coordinateSystem: 'BD09MC / BD09LL', partition: 'blue-city-v1', shardMaxRows: 1, total: 1, collections: [{ key: blueKey, province, name: '滨州', count: 1, bounds: null, files: [blueFile] }], assets: { [blueFile]: { url: blueFile, count: 1, bytes: 2, compressedBytes: 20, sha256: '0'.repeat(64), compressedSha256: '0'.repeat(64) } } });
    if (url.endsWith('/' + blueFile)) { blue = { signal, cancelled: false }; return new Response(new ReadableStream({ start(c) { c.enqueue(Uint8Array.of(1)); }, cancel() { blue.cancelled = true; } })); }
    throw Error('Unexpected fixture request: ' + url);
  });
  const snap = () => win.__BAIDU_WORKBENCH__?.getState();
  async function until(fn, label) { for (let i = 0; i < 500; i++) { if (fn()) return; await delay(3); } assert.fail('Timeout: ' + label); }
  const submit = (...rows) => {
    get('import-text').value = JSON.stringify(rows); get('import-format').value = 'json'; get('coordinate-system').value = 'BD-09'; get('confirm-baidu').checked = true;
    return get('confirm-import').fire('click');
  };
  const controls = () => ['province-filter','city-filter','county-filter','shard-filter','kind-filter'].map(id => get(id).value);
  const listIds = async () => { const ids=[]; for(const tr of get('record-rows').options) { await tr.fire('click'); ids.push(snap().selectedPanoid); } return ids; };
  const assertCounty = () => {
    assert.deepEqual(controls(), [province,city,county,'1','hidden']); assert.equal(snap().loadedSelection, `${city}:${county}:1`);
    assert.equal(snap().visibleCount, 1); assert.equal(snap().localCount, 1); assert.equal(snap().selectedPanoid, 'published');
    assert.equal(get('record-rows').options.length, 1); assert.deepEqual(layers[0], ['published']);
  };
  const assertLocal = async ids => {
    assert.deepEqual(controls(), ['', '', '', 'all', 'all'], 'Old provincial, city, county, shard or type selection survived the commit');
    assert.equal(get('shard-filter').disabled, true); assert.equal(snap().loadedSelection, null); assert.equal(snap().loadedCollection, null);
    assert.equal(snap().selectedPanoid, null); assert.equal(get('detail-panel').hidden, true); assert.equal(snap().visibleCount, ids.length);
    assert.deepEqual(layers,[ids,[],[]], 'Published records leaked into a map layer'); assert.deepEqual(await listIds(), ids);
    assert.deepEqual(persisted.map(row=>row[0]), ids);
  };
  const oldIds = () => persisted.map(r => r[0]);
  await until(() => snap()?.loadedSelection && !snap().loading, 'initial loaded county'); assert.deepEqual(await listIds(), ['published']); assertCounty();
  await submit(makeRow('already-local'), makeRow('published')); assertCounty(); assert.equal(writes, 0);
  const invalid = makeRow('bad'); invalid[1] = 999;
  await submit(makeRow('valid-prefix'), invalid); assert.match(get('import-message').textContent, /Row 2/); assertCounty(); assert.equal(writes, 0);
  let job = submit(makeRow('new')); await until(() => writes === 1, 'save begins'); assertCounty();
  saving.reject(Error('quota fixture')); await job; assert.match(get('import-message').textContent, /quota fixture/); assertCounty(); assert.deepEqual(oldIds(), ['already-local']);
  job = submit(makeRow('new')); await until(() => writes === 2, 'cancelled save begins'); assertCounty();
  await get('import-dialog').fire('close'); await job; assertCounty(); assert.deepEqual(oldIds(), ['already-local']);
  job = submit(makeRow('new')); await until(() => writes === 3, 'successful save begins'); assertCounty(); saving.resolve(); await job;
  await assertLocal(['already-local','new']);

  // Select the county again, this time with both its street and city-blue bodies in flight.
  // No rejection, duplicate or cancellation may abort either loader; a later commit must abort both.
  holdStreet = true; win.__BAIDU_BLUE_DOTS_DISABLED__ = false;
  const select = (id, value) => { get(id).value = value; return get(id).fire('change'); };
  await select('province-filter', province); await select('city-filter', city); await select('county-filter', county); await select('shard-filter','1');
  const inFlight = () => { assert(snap().streetLoading && snap().blueLoading); assert(!street.signal.aborted && !blue.signal.aborted); assert.deepEqual(controls(), [province,city,county,'1','all']); assert.equal(snap().localCount, 2); assert.equal(get('record-rows').options.length,0); assert.deepEqual(layers,[[],[],[]]); };
  try {
    await until(() => street && blue, 'both county loaders'); inFlight();
    await submit(makeRow('new')); inFlight(); assert.equal(writes, 3);
    job = submit(makeRow('last')); await until(() => writes === 4, 'failed save with pending loaders'); saving.reject(Error('write failed')); await job; inFlight();
    job = submit(makeRow('last')); await until(() => writes === 5, 'cancelled save with pending loaders'); await get('import-dialog').fire('close'); await job; inFlight();
    job = submit(makeRow('last')); await until(() => writes === 6, 'final save is pending'); inFlight();
    saving.resolve(); await job; assert(street.signal.aborted && blue.signal.aborted); assert(blue.cancelled);
    street.resolve(); await delay(0);
    assert.equal(snap().loading, false); assert.equal(snap().currentCollection, null); assert.equal(snap().loadedSelection, null); assert.equal(snap().blueCount, 0);
    await assertLocal(['already-local','new','last']);
  } finally { street?.resolve(); await get('loading-cancel').fire('click'); }
});
