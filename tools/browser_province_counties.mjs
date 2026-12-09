#!/usr/bin/env node
// Read-only CDP acceptance test against an assembled LOCAL Pages snapshot. One tab,
// one browser, serial scopes. Never build, crawl directories, inject rows, or use
// viewer filtering/loading code as the oracle. See --help for the output contract.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { startServer } from './serve.mjs';
import { isArchiveOnlyCollection } from '../city-viewer/js/archive-only-collections.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGIONS = '北京市 天津市 河北省 山西省 内蒙古自治区 辽宁省 吉林省 黑龙江省 上海市 江苏省 浙江省 安徽省 福建省 江西省 山东省 河南省 湖北省 湖南省 广东省 广西壮族自治区 海南省 重庆市 四川省 贵州省 云南省 西藏自治区 陕西省 甘肃省 青海省 宁夏回族自治区 新疆维吾尔自治区 台湾省 香港特别行政区 澳门特别行政区'.split(' ');
const MUNICIPAL = new Set(['北京市', '天津市', '上海市', '重庆市']);
const PARTITION = 'osm-county-wgs84-v1';
const META = { street: 'catalog.json', assets: 'asset-manifest.json', osm: 'blue-dots-osm/county-matched-manifest.json', blue: 'blue-dots-cities/city-manifest.json', directory: 'blue-dots-osm/national-county-directory.json', provinceBlue: 'blue-dots/parts-manifest.json' };
const LABEL = { hidden: '县隐藏可见', other: '县只有非隐藏街景', unassigned: '街景未分县', empty: '无已发布街景' };
const HELP = `Usage: node tools/browser_province_counties.mjs --site-root <Pages root> [--province <地区全称>] [--result-dir dist/<fresh-dir>] [--browser <Chromium/Edge>]
  Pages root contains city-viewer/index.html and city-viewer/data/. Local, final domestic gzip snapshot only.
  Default: 34 regions, one CDP browser/tab. Select an existing county; never scan national points.
  Output: fresh dist directory, report.json, per-region JSON and screenshots; no old evidence is overwritten.
  --plan-only: print directory-based candidates only (no browser, points, output files, or acceptance claim).
  Exit 0 only if every requested region passes in browser mode. --help never starts a server/browser or creates files.`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = b => createHash('sha256').update(b).digest('hex');
const cityKey = name => String(name || '').trim().replace(/市$/u, '');
const byName = (a, b) => a.localeCompare(b, 'zh-CN');
const sum = list => list.reduce((a, b) => a + b, 0);
const child = (parent, target) => { const rel = path.relative(parent, target); return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
const briefError = e => e?.stack || String(e);
const checks = { passed: false, schemaVersion: 1, startedAt: new Date().toISOString(), mode: 'one-local-page/serial/sample-by-directory', regions: [], catalogFiles: {}, rejectedRequests: [], runtimeErrors: [] };
let dataRoot, out, server, proc, profile, sock, viewURL, active = 'initial', activeFiles = new Set();
let commandId = 0, spawnError;
const calls = new Map(), pendingNet = new Map(), network = [], required = new Set([META.street, META.osm, META.blue]);

function parse(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const k = args[i]; assert(!Object.hasOwn(options, k), 'Duplicate argument: ' + k);
    if (k === '--plan-only') { options[k] = true; continue; }
    const v = args[++i];
    assert(['--site-root', '--result-dir', '--province', '--browser'].includes(k) && v && !v.startsWith('--'), 'Unknown or missing argument: ' + k);
    options[k] = v;
  }
  assert(options['--site-root'], '--site-root must be the final local Pages root');
  if (options['--province']) {
    const aliases = { 台湾: '台湾省', 香港: '香港特别行政区', 澳门: '澳门特别行政区' };
    options['--province'] = aliases[options['--province']] || options['--province'];
    assert(REGIONS.includes(options['--province']), 'Unknown province; use its full name: ' + options['--province']);
  }
  return options;
}
async function exists(p) { try { await access(p); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; } }
async function freshResult(options, site) {
  const dist = path.join(ROOT, 'dist');
  await mkdir(dist, { recursive: true });
  const target = path.resolve(ROOT, options['--result-dir'] || `dist/province-counties-${Date.now()}-${randomUUID().slice(0, 8)}`);
  assert(child(dist, target) && !child(site, target) && target !== site, 'Evidence must be inside project/dist, outside the Pages snapshot');
  // Refuse linked ancestors and create the final leaf atomically, never delete user evidence.
  assert.equal(await realpath(dist), dist, 'Linked dist directory');
  let current = dist;
  for (const seg of path.relative(dist, path.dirname(target)).split(path.sep).filter(Boolean)) {
    current = path.join(current, seg); await mkdir(current, { recursive: true });
    assert((await lstat(current)).isDirectory() && await realpath(current) === current, 'Linked evidence directory');
  }
  await mkdir(target); return target;
}
async function save(file, value) { await writeFile(path.join(out, file), JSON.stringify(value, null, 2) + '\n'); }
async function metadata(name, optional = false) {
  const file = path.join(dataRoot, name);
  if (optional && !await exists(file)) return null;
  const info = await stat(file);
  assert(info.isFile() && info.size <= 32 * 1024 * 1024, 'Not a small Pages index: ' + name);
  const bytes = await readFile(file); checks.catalogFiles[name] = { bytes: bytes.length, sha256: hash(bytes) };
  return JSON.parse(bytes);
}
async function loadIndexes() {
  const street = await metadata(META.street);
  assert(street.provider === 'baidu' && street.coordinateSystem === 'BD-09' && Array.isArray(street.collections), 'Not a Baidu street catalog');
  assert(street.collections.every(c => REGIONS.includes(c.province) && !isArchiveOnlyCollection(c) && c.scope !== 'overseas'), 'Reject stale/overseas Pages snapshot. Supply the final domestic overlay.');
  assert.equal(sum(street.collections.map(c => c.count)), street.total, 'Domestic catalog total');
  const assets = await metadata(META.assets), blue = await metadata(META.blue), osm = await metadata(META.osm);
  assert(assets.provider === 'baidu' && assets.codec === 'gzip' && assets.source === 'github-pages' && assets.assets, 'Not a local Pages gzip manifest');
  assert(blue.provider === 'baidu' && blue.partition === 'blue-city-v1' && blue.source === 'github-pages' && Array.isArray(blue.collections), 'Missing published blue-city directory');
  assert(osm.schemaVersion === 1 && Array.isArray(osm.parts), 'Missing published OSM county directory');
  const dir = await metadata(META.directory, true);
  const scopes = new Map(), key = (province, city) => province + '|' + cityKey(city);
  const scope = (province, city) => { const id = key(province, city); if (!scopes.has(id)) scopes.set(id, { osm: new Map(), names: new Set(), blue: null }); return scopes.get(id); };
  for (const c of blue.collections) { const s = scope(c.province, c.name); assert(!s.blue, 'Duplicate blue city scope'); s.blue = c; }
  for (const p of osm.parts) {
    const bits = p.key.split('|'); assert(bits.length === 3 && bits.every(Boolean) && Number.isSafeInteger(p.rows) && p.rows >= 0, 'Invalid OSM scope: ' + p.key);
    const [province, city, county] = bits, s = scope(province, city); s.names.add(county); s.osm.set(county, (s.osm.get(county) || 0) + p.rows);
  }
  for (const city of dir?.cities || []) for (const county of city.counties || []) if (county.name) scope(city.province, city.name).names.add(county.name);
  return { street, assets: assets.assets, blue, scope };
}
function blueFor(db, province, city, name) {
  // For a municipality the blue-city NAME is the source district, not a street city,
  // nor evidence that a street row was polygon-matched to that district.
  const municipal = MUNICIPAL.has(province) && cityKey(city) === cityKey(province);
  const normal = db.scope(province, city), district = municipal && name ? db.scope(province, name).blue : null;
  if (district) return { origin: 'municipal-source-district', city: district, countyRows: district.count };
  const countyRows = name ? normal.osm.get(name) || 0 : 0;
  assert(!countyRows || normal.blue, 'OSM county points missing from city-manifest: ' + [province, city, name].join('/'));
  return { origin: countyRows ? 'OSM-matched-county' : 'no-published-county-blue', city: normal.blue, countyRows };
}
function plansFor(db, province) {
  const cities = db.street.collections.filter(c => c.province === province), provinceTotal = sum(cities.map(c => c.count));
  const positives = [], negatives = [];
  function candidate(city, county, name, type) {
    const blue = blueFor(db, province, city.name, name), n = county?.count || 0, h = county?.displayCounts?.hidden || 0;
    const bytes = sum((county?.files || []).map(f => db.assets[f]?.compressedBytes || 0));
    const rank = [h > 0 ? 0 : 1, blue.countyRows > 0 ? 0 : 1, county?.files?.length > 1 ? 1 : 0,
      // Prefer a SMALL, genuinely pageable scope for both kinds when available.
      h > 50 && h < 1000 ? 0 : n > 50 && n < 1000 ? 1 : n < 1000 ? 2 : 3,
      bytes + (blue.city?.count || 0) * 20, n];
    return { province, city, county, name, type, blue, rank };
  }
  for (const city of cities) {
    const real = (city.counties || []).filter(c => c.kind === 'county' && c.id !== 'unmatched');
    if (city.partition === PARTITION) {
      for (const county of real) {
        const p = candidate(city, county, county.name, county.count ? 'published-county' : 'zero-street-county');
        (county.count ? positives : negatives).push(p);
      }
    }
    const known = new Set(db.scope(province, city.name).names);
    if (MUNICIPAL.has(province) && cityKey(city.name) === cityKey(province)) {
      for (const c of db.blue.collections) if (c.province === province && !c.unscoped && cityKey(c.name) !== cityKey(province)) known.add(c.name);
    }
    const extras = [...known].filter(n => !real.some(c => c.name === n));
    for (const name of extras) negatives.push(candidate(city, null, name, city.partition === PARTITION ? 'directory-only-county' : 'flat-county'));
    if (!real.length && !extras.length) negatives.push(candidate(city, null, null, city.partition === PARTITION ? 'no-assigned-directory' : 'flat-without-county-directory'));
  }
  // Some snapshots have a province with a blue city but NO street catalog city.
  if (!cities.length) {
    const blueCities = db.blue.collections.filter(c => c.province === province);
    for (const c of blueCities) {
      const city = { name: MUNICIPAL.has(province) ? province : c.name, id: null, count: 0, files: [] };
      const names = MUNICIPAL.has(province) ? [c.name] : [...db.scope(province, c.name).names];
      for (const n of names.length ? names : [null]) negatives.push(candidate(city, null, n, 'blue-only-city'));
    }
  }
  const rankBy = (a, b) => { for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i]; return byName(a.city.name, b.city.name) || byName(a.name || '', b.name || ''); };
  positives.sort(rankBy);
  negatives.sort((a, b) => Number(!a.name) - Number(!b.name) || Number(!a.blue.countyRows) - Number(!b.blue.countyRows) || Number(!a.city.count) - Number(!b.city.count) || rankBy(a, b));
  const main = positives[0] || negatives[0] || { province, city: null, county: null, name: null, type: 'no-published-city', blue: { origin: 'none', city: null, countyRows: 0 } };
  const extra = negatives.find(p => p !== main && p.city.id !== main.city?.id && p.city.count && p.city.partition !== PARTITION);
  const hasHidden = positives.some(p => p.county.displayCounts?.hidden > 0);
  return { provinceTotal, cityCount: cities.length, realPopulatedCounties: positives.length, realHiddenCounties: positives.filter(p => p.county.displayCounts?.hidden > 0).length,
    expectedLabel: hasHidden ? 'hidden' : positives.length ? 'other' : provinceTotal ? 'unassigned' : 'empty', samples: extra ? [main, extra] : [main] };
}

// The selected files are authenticated and decoded from disk, independently of CDP
// and the viewer. Keep at most one selected shard in memory, never a city/nation
// of street rows. The oracle retains just ordered ids and scoped blue counts.
async function inspectGzip(file, asset, visit) {
  assert(asset && /^[\da-f]{64}$/i.test(asset.sha256) && /^[\da-f]{64}$/i.test(asset.compressedSha256), 'Missing integrity entry: ' + file);
  const location = path.resolve(dataRoot, file);
  assert(child(dataRoot, location) && !file.includes('\\') && !file.includes('..') && file.endsWith('.json.gz'), 'Unsafe payload path: ' + file);
  const bytes = await readFile(location);
  assert.equal(bytes.length, asset.compressedBytes, file + ': compressed length'); assert.equal(hash(bytes), asset.compressedSha256, file + ': compressed hash');
  const plain = gunzipSync(bytes, { maxOutputLength: asset.bytes });
  assert.equal(plain.length, asset.bytes, file + ': plain length'); assert.equal(hash(plain), asset.sha256, file + ': plain hash');
  // Published gzip JSON is a top-level array. Decode one row at a time (an
  // originalRecord can be large), without creating a second full JS row graph.
  let depth = 0, quoted = false, escaped = false, start = -1, count = 0, phase = 'start';
  for (let i = 0; i < plain.length; i++) {
    const c = plain[i];
    if (phase === 'row') {
      if (quoted) { if (escaped) escaped = false; else if (c === 92) escaped = true; else if (c === 34) quoted = false; }
      else if (c === 34) quoted = true;
      else if (c === 91 || c === 123) depth++;
      else if ((c === 93 || c === 125) && --depth === 0) { visit(JSON.parse(plain.toString('utf8', start, i + 1))); count++; phase = 'separator'; }
      continue;
    }
    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    if (phase === 'start' && c === 91) phase = 'first';
    else if ((phase === 'first' || phase === 'next') && c === 91) { start = i; depth = 1; phase = 'row'; }
    else if ((phase === 'first' || phase === 'separator') && c === 93) phase = 'end';
    else if (phase === 'separator' && c === 44) phase = 'next';
    else throw Error('Malformed top-level shard array: ' + file);
  }
  assert.equal(phase, 'end', 'Incomplete gzip JSON: ' + file); assert.equal(count, asset.count, 'Manifest row count: ' + file);
  return { file, count, bytes: plain.length, compressedBytes: bytes.length, sha256: asset.sha256, compressedSha256: asset.compressedSha256 };
}
const countyKey = name => String(name || '').normalize('NFKC').trim();
async function streetOracle(p, part, db) {
  const all = [], hidden = [], seen = new Set();
  if (!p.county?.files?.length) return { all, hidden, asset: null };
  const file = p.county.files[part], asset = db.assets[file];
  assert(file === `baidu/${p.city.id}/counties/${p.county.id}/points-${String(part + 1).padStart(3, '0')}.json` && asset?.url === file + '.gz', 'Not the chosen county file: ' + file);
  const details = await inspectGzip(asset.url, asset, row => {
    const id = row[0], m = row[9] || {}, area = m.administrativeArea;
    assert(typeof id === 'string' && id && !seen.has(id) && row[8] === 'baidu' && !m.blueDot, 'Invalid, duplicate, non-Baidu or blue street id in ' + file);
    assert(area?.cityId === p.city.id && area.countyId === p.county.id && countyKey(area.countyName) === countyKey(p.name) && ['matched', 'nearest'].includes(area.match), 'Unrelated or unassigned street row: ' + id);
    seen.add(id); all.push(id);
    // A sourceType label alone, related observations, string "true" and a
    // visibility marker for another subject do not prove this panoid is hidden.
    if (Object.hasOwn(m, 'isHidden') && m.isHidden === true && ['id','panoId','panoid','sid','streetViewId'].every(k => !Object.hasOwn(m, k) || m[k] === id)) hidden.push(id);
  });
  return { all, hidden, asset: details };
}
async function blueOracle(p, db) {
  const expected = p.blue, selected = expected.city, files = [], scopedIds = new Set();
  if (!p.name || !selected) return { count: 0, origin: expected.origin, city: null, files, sample: null };
  let total = 0;
  for (const file of selected.files) {
    assert(/^[a-f\d]{16}\/points-\d+\.json\.gz$/.test(file) && db.blue.assets[file]?.url === file, 'Unsafe blue city file');
    files.push(await inspectGzip('blue-dots-cities/' + file, db.blue.assets[file], row => {
      const a = row[6]?.source === 'OpenStreetMap' ? row[6] : row[6]?.administrativeArea;
      assert(typeof row[0] === 'string' && row[0] && (row.length === 6 || row.length === 7), 'Invalid blue city row'); total++;
      const sourceLabel = String(row[3]).split('|').map(v => v.trim());
      const matched = a?.source === 'OpenStreetMap' && a.match === 'matched';
      const sourceDistrict = expected.origin === 'municipal-source-district';
      if (sourceDistrict) assert((matched ? a.province : sourceLabel[0]) === p.province && cityKey(matched ? a.city : sourceLabel[1]) === cityKey(selected.name), 'Wrong municipal district source in chosen blue shard');
      const inCounty = sourceDistrict || (matched && a.province === p.province && cityKey(a.city) === cityKey(p.city.name) && countyKey(a.county) === countyKey(p.name));
      if (inCounty) { assert(!scopedIds.has(row[0]), 'Duplicate selected blue panoid'); scopedIds.add(row[0]); }
    }));
  }
  assert.equal(total, selected.count, 'Complete selected blue-city gzip count');
  assert.equal(scopedIds.size, expected.countyRows, 'Selected blue-city gzip vs county directory count: ' + p.name);
  return { count: scopedIds.size, origin: expected.origin, city: selected.name, cityRows: total, files, sample: scopedIds.values().next().value || null };
}

async function browserPath(options) {
  if (options['--browser'] || process.env.BROWSER_PATH) return options['--browser'] || process.env.BROWSER_PATH;
  for (const file of ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome','/usr/bin/chromium-browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (await exists(file)) return file;
  throw Error('No Chromium-compatible executable; pass --browser PATH');
}
function cdp(method, params = {}, timeout = 45000) {
  return new Promise((resolve, reject) => {
    if (!sock || sock.readyState !== WebSocket.OPEN) { reject(Error('CDP disconnected: ' + method)); return; }
    const id = ++commandId, t = setTimeout(() => { calls.delete(id); reject(Error('CDP timeout: ' + method)); }, timeout);
    calls.set(id, { resolve, reject, t }); sock.send(JSON.stringify({ id, method, params }));
  });
}
async function dom(fn, ...args) {
  const r = await cdp('Runtime.evaluate', { expression: `(${fn.toString()})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(fn, label, ms = 90000) {
  const end = Date.now() + ms;
  do { const value = await fn(); if (value) return value; await pause(125); } while (Date.now() < end);
  throw Error('Timeout: ' + label);
}
const twoFrames = () => dom(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
const readState = () => dom(() => window.__BAIDU_WORKBENCH__?.getState?.() || null);
function fileFor(url) {
  const u = new URL(url), base = new URL('data/', viewURL);
  return u.origin === base.origin && u.pathname.startsWith(base.pathname) ? decodeURIComponent(u.pathname.slice(base.pathname.length)) : null;
}
async function guard(p) {
  const url = p.request.url, u = new URL(url), file = fileFor(url);
  const foreign = /^https?:$/.test(u.protocol) && u.origin !== new URL(viewURL).origin;
  const tile = foreign && /(^|\.)(autonavi\.com|tile\.openstreetmap\.org)$/.test(u.hostname);
  const forbidden = foreign || (file !== null && !Object.values(META).includes(file) && !activeFiles.has(file));
  if (forbidden && !tile) checks.rejectedRequests.push({ scope: active, url, reason: 'not a selected Pages asset/index' });
  await cdp(forbidden ? 'Fetch.failRequest' : 'Fetch.continueRequest', { requestId: p.requestId, ...(forbidden ? { errorReason: 'BlockedByClient' } : {}) });
}
function handleCDP(event) {
  const m = JSON.parse(event.data), p = m.params;
  if (m.id) { const c = calls.get(m.id); if (!c) return; calls.delete(m.id); clearTimeout(c.t); m.error ? c.reject(Error(m.error.message)) : c.resolve(m.result || {}); return; }
  if (m.method === 'Fetch.requestPaused') { void guard(p).catch(e => { if (sock?.readyState === WebSocket.OPEN) checks.runtimeErrors.push({ scope: active, text: 'Network guard: ' + e.message }); }); return; }
  if (m.method === 'Runtime.exceptionThrown') checks.runtimeErrors.push({ scope: active, text: p.exceptionDetails.exception?.description || p.exceptionDetails.text });
  if (m.method === 'Network.requestWillBeSent') {
    const file = fileFor(p.request.url);
    if (file === null) return;
    const rec = { scope: active, file, pointPayload: !Object.values(META).includes(file) };
    network.push(rec); pendingNet.set(p.requestId, rec);
  } else {
    const rec = pendingNet.get(p?.requestId); if (!rec) return;
    if (m.method === 'Network.responseReceived') rec.status = p.response.status;
    if (m.method === 'Network.loadingFailed') { rec.error = p.errorText; rec.cancelled = Boolean(p.canceled); pendingNet.delete(p.requestId); }
    if (m.method === 'Network.loadingFinished') { rec.finished = true; pendingNet.delete(p.requestId); }
  }
}
async function openPage(options, site) {
  server = await startServer({ root: site, port: 0, base: '/baidu-panorama-workbench/' }); viewURL = server.url + 'city-viewer/';
  profile = await mkdtemp(path.join(out, 'profile-'));
  const exe = await browserPath(options);
  proc = spawn(exe, ['--headless=new','--no-sandbox','--disable-gpu','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank'], { stdio: 'ignore' });
  proc.once('error', e => { spawnError = e; });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await until(async () => { if (spawnError) throw spawnError; if (proc.exitCode !== null) throw Error('Browser exited before CDP'); if (!await exists(portFile)) return false; return (await readFile(portFile, 'utf8')).split(/\r?\n/)[0]; }, 'browser port', 45000);
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), tab = tabs.find(t => t.type === 'page' && t.url === 'about:blank'); assert(tab, 'No blank CDP target');
  sock = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { sock.addEventListener('open', resolve, { once: true }); sock.addEventListener('error', reject, { once: true }); });
  sock.addEventListener('message', handleCDP);
  sock.addEventListener('close', () => { for (const c of calls.values()) { clearTimeout(c.t); c.reject(Error('CDP closed')); } calls.clear(); });
  checks.browser = { version: (await cdp('Browser.getVersion')).product, pid: proc.pid, page: viewURL, targetId: tab.id, navigations: 1 };
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  const nav = await cdp('Page.navigate', { url: viewURL }); assert(!nav.errorText, 'Page.navigate: ' + nav.errorText);
  await until(() => dom(() => Boolean(window.__BAIDU_WORKBENCH__?.getState?.().ready)), 'viewer catalog readiness');
  if (checks.catalogFiles[META.directory]) required.add(META.directory);
  await until(() => [...required].every(file => network.some(r => r.file === file && r.status === 200 && r.finished)), 'viewer received its small province/city/county directories');
  await twoFrames();
  const home = await dom(() => {
    const s = window.__BAIDU_WORKBENCH__.getState(), p = document.getElementById('province-filter');
    return { street: s.visibleCount, blue: s.blueCount, listOpen: s.listOpen, provinces: [...p.options].filter(o => o.value && !o.disabled).map(o => o.value), checkedAt: location.href };
  });
  assert.deepEqual([...home.provinces].sort(), [...REGIONS].sort(), '34 unique selectable province-level regions');
  assert(!home.street && !home.blue && !home.listOpen && !network.some(r => r.pointPayload), 'Homepage must load directories only, with list initially closed'); checks.home = home;
  await dom(() => { const e = document.getElementById('basemap-select'); e.value = 'none'; e.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('toggle-list').click(); document.querySelector('[data-map-mode="points"]').click(); });
}

// This function is serialized into the page; no test setters, synthetic data or
// app imports. All three changes happen within one DOM task. Superseded province
// and whole-city loads therefore cannot get a paint or transfer their first shard.
function chooseDOM(p) {
  const get = id => document.getElementById(id), opt = e => [...e.options], norm = n => String(n || '').normalize('NFKC').trim();
  const choose = (e, o) => {
    if (!o || e.disabled || o.disabled || !e.getClientRects().length) throw Error('Unavailable visible choice: ' + e.id);
    e.selectedIndex = o.index; e.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const cancel = () => { const b = get('loading-cancel'); if (!get('loading-overlay').hidden && !b.hidden && !b.disabled) { b.click(); return true; } return false; };
  const province = get('province-filter'), city = get('city-filter'), county = get('county-filter');
  choose(province, opt(province).find(o => o.value === p.province));
  if (!p.cityName) {
    if (!city.disabled || opt(city).some(o => o.value && !o.disabled)) { cancel(); throw Error('Province without published cities exposed a selectable city'); }
    return { province: province.value, city: null, cityPrompt: city.selectedOptions[0]?.text, county: null, noSelectableCity: true, cancelledCityLoad: cancel() };
  }
  const cities = opt(city).filter(o => p.cityId ? o.value === p.cityId : o.value && norm(o.text).replace(/市$/, '') === norm(p.cityName).replace(/市$/, ''));
  if (cities.length !== 1) { cancel(); throw Error('Expected one real city choice: ' + p.cityName + '; options: ' + opt(city).map(o => o.text).join(' / ')); }
  if (p.municipal && opt(city).some(o => o.value.startsWith('blue:') && /(?:区|县|旗)$/.test(o.text))) { cancel(); throw Error('Municipal districts presented as separate cities'); }
  choose(city, cities[0]);
  const result = { province: province.value, city: city.value, cityLabel: city.selectedOptions[0]?.text, county: null, countyOptionCount: opt(county).length };
  if (!p.name) {
    result.countyDisabled = county.disabled; result.countyPrompts = opt(county).map(o => o.text);
    result.realOptions = opt(county).filter(o => o.value && !['all','unmatched','blue:__unmatched__'].includes(o.value)).map(o => o.text);
    // No real district can be clicked. Cancel this *city* selection using its UI;
    // zero rows after cancelling are not measured or reported as a county count.
    result.cancelledCityLoad = cancel(); return result;
  }
  const choices = opt(county).filter(o => (p.id && o.value === p.id) || norm(o.dataset.countyName) === norm(p.name) || o.value === 'blue:' + p.name);
  if (choices.length !== 1 || (!choices[0].dataset.countyName && choices[0].value !== p.id)) {
    cancel(); throw Error(`Expected one human county option for ${p.name}; actual ` + JSON.stringify(opt(county).map(o => [o.value, o.dataset.countyName, o.text])));
  }
  const o = choices[0]; if (p.id && o.value !== p.id) { cancel(); throw Error('Unified county lost the published street id: ' + p.id); }
  result.county = { value: o.value, name: o.dataset.countyName || p.name, text: o.text, matches: choices.length };
  choose(county, o);
  const shard = get('shard-filter');
  if (p.multi && shard.value !== '0') choose(shard, opt(shard).find(item => item.value === '0'));
  result.shard = shard.value; result.kind = get('kind-filter').value;
  return result;
}
async function setSelect(id, value) {
  await dom((id, value) => { const e = document.getElementById(id), o = [...e.options].find(o => o.value === value); if (!o || e.disabled || o.disabled || !e.getClientRects().length) throw Error('Unavailable UI ' + id + ' ' + value); e.selectedIndex = o.index; e.dispatchEvent(new Event('change', { bubbles: true })); }, id, value);
}
async function click(id) {
  await dom(id => { const e = document.getElementById(id); if (!e || e.disabled || !e.getClientRects().length) throw Error('Hidden or disabled UI ' + id); e.click(); }, id);
}
function listDOM() {
  const get = id => document.getElementById(id), visible = e => !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  return { result: get('result-count').textContent, page: get('page-number').textContent, summary: get('page-summary').textContent,
    prevDisabled: get('page-prev').disabled, nextDisabled: get('page-next').disabled,
    panel: visible(get('records-panel')), panelExpanded: get('toggle-list').getAttribute('aria-expanded'), table: visible(get('record-list')), empty: visible(get('list-empty')),
    emptyText: get('list-empty').textContent, ids: [...get('record-rows').querySelectorAll('tr')].map(tr => tr.querySelector('.record-link .row-secondary')?.textContent ?? null) };
}
async function comparePages(expected, kind) {
  const size = 50, total = expected.length, pages = Math.max(1, Math.ceil(total / size));
  const actualHash = createHash('sha256'), examples = [], pageHashes = []; let rowsChecked = 0;
  for (let page = 1; page <= pages; page++) {
    if (page > 1) await click('page-next');
    const d = await dom(listDOM), start = (page - 1) * size, end = Math.min(page * size, total), want = expected.slice(start, end);
    assert(d.panel && d.panelExpanded === 'true', 'List panel must actually be open');
    assert.equal(d.table, total > 0, kind + ' actual table visibility'); assert.equal(d.empty, !total, 'Visible empty list message');
    assert.equal(d.result.replaceAll(',', ''), String(total), kind + ' actual DOM list total');
    assert.equal(d.page.trim(), `${page} / ${pages}`, kind + ' current page / total');
    assert.equal(d.prevDisabled, page === 1, kind + ' previous-page control'); assert.equal(d.nextDisabled, page === pages, kind + ' next-page control');
    assert.deepEqual(d.summary.replaceAll(',', '').match(/\d+/g)?.map(Number), total ? [start + 1, end, total] : [0], kind + ' displayed range');
    assert.deepEqual(d.ids, want, kind + ' actual panoids/order differ from selected gzip on page ' + page);
    for (const id of d.ids) actualHash.update(id + '\n'); rowsChecked += d.ids.length;
    pageHashes.push(hash(JSON.stringify(d.ids)));
    if (page <= 2 || page === pages) examples.push({ page, actualRows: d.ids.length, summary: d.summary, first: d.ids[0] || null, last: d.ids.at(-1) || null, samplePanoids: d.ids.slice(0, 3), emptyText: total ? undefined : d.emptyText });
  }
  if (pages > 1) {
    await click('page-prev'); const prev = await dom(listDOM);
    assert.equal(prev.page.trim(), `${pages - 1} / ${pages}`); assert.deepEqual(prev.ids, expected.slice((pages - 2) * size, (pages - 1) * size), 'Real Previous did not restore prior panoids');
  }
  const actualDigest = actualHash.digest('hex'), expectedDigest = hash(expected.map(id => id + '\n').join(''));
  assert.equal(actualDigest, expectedDigest);
  return { total, pages, pageSize: size, rowsChecked, actualIdSha256: actualDigest, expectedIdSha256: expectedDigest, pageSha256: pageHashes, examples, clickedNext: pages > 1, checkedPrev: pages > 1 };
}
function paintedDOM() {
  const get = id => document.getElementById(id), canvas = document.querySelector('#map .baidu-point-canvas');
  if (!canvas || !canvas.getClientRects().length || !canvas.width || !canvas.height) throw Error('No actual point canvas');
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let red = 0, blue = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    if (a >= 160 && r > 225 && g < 55 && b < 55) red++;
    if (a >= 160 && r < 62 && g > 145 && g < 192 && b > 235) blue++;
  }
  const s = window.__BAIDU_WORKBENCH__.getState();
  return { kind: get('kind-filter').value, kindLabel: get('kind-filter').selectedOptions[0].text, visibleStreet: s.visibleCount, visibleBlue: s.blueVisibleCount,
    mappedBlue: s.blueMapCount, blueLayer: s.blueLayerVisible, blueRenderInput: s.blueRenderedCount, drawn: s.mapRenderedCount, symbols: s.drawnSymbols,
    canvas: { width: canvas.width, height: canvas.height, redPixels: red, bluePixels: blue },
    hud: get('map-result-count').textContent, hint: get('map-hint').textContent, legend: get('legend-note').textContent, status: get('source-state').textContent,
    activeLegend: [...document.querySelectorAll('.viewer-legend [aria-current="true"]')].map(e => e.dataset.kind),
    empty: { visible: !get('empty-state').hidden, title: get('empty-title').textContent, description: get('empty-description').textContent, list: get('list-empty').textContent } };
}
async function inspectKind(kind, ids, hiddenTotal, blue, evidence, { change = true } = {}) {
  if (change) await setSelect('kind-filter', kind);
  if (ids.length || ((kind === 'blue' || kind === 'all') && blue.count)) await click('fit-city');
  await twoFrames();
  const d = await dom(paintedDOM), showBlue = kind === 'all' || kind === 'blue';
  // Preserve the failed measurement too: e.g. a correct hidden list accompanied
  // by zero real red canvas pixels is a map regression, not a passing list test.
  const observed = evidence[kind === 'blue' ? 'blueOnly' : kind] = { ui: d };
  observed.list = await comparePages(ids, kind);
  assert.equal(d.kind, kind); assert.equal(d.visibleStreet, ids.length, kind + ' filtered street count');
  assert.equal(d.visibleBlue, blue.count, kind + ' selected county blue scope (before layer toggle)');
  assert.equal(d.blueLayer, showBlue); assert.equal(d.mappedBlue, showBlue ? blue.count : 0, kind + ' mapped blue'); assert.equal(d.blueRenderInput, d.mappedBlue);
  const hud = d.hud.replaceAll(',', '');
  if (kind === 'blue') {
    assert.match(hud, new RegExp(`匹配\\s*${blue.count}\\s*条小蓝点`)); assert.deepEqual(d.activeLegend, ['blue']);
    assert.match(d.legend, /仅显示小蓝点/); assert.equal(d.canvas.redPixels, 0, 'Blue-only canvas retained red hidden street paint');
    assert.equal(d.drawn, blue.count, 'Fit: all scoped blue points painted, no street rows');
    assert.equal(d.canvas.bluePixels > 0, blue.count > 0, 'Blue-only canvas pixel proof');
  } else {
    assert.match(hud, new RegExp(`街景\\s*${ids.length}(?![\\d,])`));
    if (kind === 'hidden') {
      assert.deepEqual(d.activeLegend, ['hidden']); assert.match(d.kindLabel, /隐藏/); assert.match(d.status, /隐藏/); assert.match(d.legend, /隐藏.*小蓝点已隐藏/);
      assert.doesNotMatch(hud, /小蓝点/); assert.equal(d.canvas.bluePixels, 0, 'Hidden filter left blue pixels');
      assert.equal(d.drawn, ids.length, 'Fit: hidden street rows actually reached the canvas');
      assert.equal(d.canvas.redPixels > 0, ids.length > 0, 'Actual hidden-red canvas pixels must agree with the independent hidden list');
    } else {
      assert.match(d.legend, /街景.*小蓝点/); assert.match(hud, new RegExp(`小蓝点\\s*${blue.count}(?![\\d,])`));
      if (ids.length) { assert.match(d.hint.replaceAll(',', ''), new RegExp(`隐藏\\s*${hiddenTotal}(?![\\d,])`)); assert(d.drawn >= ids.length, 'All-mode fit dropped street points'); }
      if (!blue.count) assert.equal(d.canvas.bluePixels, 0, 'Canvas invented county-blue coverage');
    }
  }
  return observed;
}
async function screenshot(name) {
  const image = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(out, name), Buffer.from(image.data, 'base64'), { flag: 'wx' }); return name;
}

function describeSample(p) {
  return { role: null, type: p.type, city: p.city ? { id: p.city.id, name: p.city.name, publishedStreet: p.city.count, partition: p.city.partition || 'flat', unassigned: p.city.counties?.find(c => c.kind === 'unmatched')?.count || 0 } : null,
    county: p.name ? { id: p.county?.id || null, name: p.name, publishedStreet: p.county?.count || 0, catalogHidden: p.county?.displayCounts?.hidden || 0 } : null,
    blueBasis: p.blue.origin, directoryBlueCount: p.blue.countyRows, complete: false, parts: [] };
}
async function waitIdle() {
  await until(async () => { const s = await readState(); if (s?.loadFeedback?.error) throw Error(s.loadFeedback.error); return s?.ready && !s.loading && !s.streetLoading && !s.blueLoading; }, 'settled county UI');
  await twoFrames();
  const s = await readState(); assert(!s.loading && !s.loadFeedback?.error && s.localCount === 0, 'Expected clean, settled published-data view'); return s;
}
async function checkPopup(hidden, countyName) {
  const popup = await dom(() => {
    const b = document.querySelector('#record-rows .record-link'); if (!b || !b.getClientRects().length) throw Error('No visible hidden list record');
    const clicked = b.querySelector('.row-secondary').textContent; b.click();
    const details = document.querySelector('.leaflet-popup #detail-panel'); if (!details || !details.getClientRects().length) throw Error('Record click did not open a real popup');
    const fields = [...details.querySelectorAll('.detail-line')].map(n => [...n.querySelectorAll(':scope > span')].map(s => s.textContent));
    const result = { clicked, selected: window.__BAIDU_WORKBENCH__.getState().selectedPanoid, panoid: fields.find(([k]) => k === 'panoid')?.[1], category: fields.find(([k]) => /来源类型|归档分类/.test(k))?.[1], county: fields.find(([k]) => /县区（OSM/.test(k))?.[1], official: details.querySelector('.detail-actions a[href^="https://map.baidu.com/"]')?.href };
    document.querySelector('.leaflet-popup-close-button')?.click(); return result;
  });
  assert(hidden.includes(popup.clicked) && popup.clicked === popup.selected && popup.clicked === popup.panoid, 'Clicked actual panoid does not belong to selected hidden gzip');
  assert.equal(popup.category, '隐藏'); assert.equal(countyKey(popup.county), countyKey(countyName));
  const url = new URL(popup.official); assert.equal(url.origin, 'https://map.baidu.com'); assert.equal(url.searchParams.get('panoId') || new URLSearchParams(url.hash.slice(1)).get('panoid'), popup.panoid);
  return popup;
}
async function testSample(p, item, db, prefix) {
  const start = network.length, rejectAt = checks.rejectedRequests.length, errorAt = checks.runtimeErrors.length;
  active = prefix + '|' + p.province + '|' + (p.city?.name || '-') + '|' + (p.name || '-');
  const blue = await blueOracle(p, db); item.blueOracle = blue;
  const files = p.county?.files || [];
  const allowPart = i => { activeFiles = new Set(blue.files.map(f => f.file)); if (files[i]) activeFiles.add(files[i] + '.gz'); };
  allowPart(0);
  try {
    item.selection = await dom(chooseDOM, { province: p.province, cityId: p.city?.id, cityName: p.city?.name, id: p.county?.id, name: p.name, multi: files.length > 1, municipal: MUNICIPAL.has(p.province) });
    const choice = item.selection;
    if (!p.name) {
      if (!p.city) { assert(choice.noSelectableCity && /暂无|未发布|无.*发布/.test(choice.cityPrompt), 'No-published-city UI must say so'); }
      else {
        assert.deepEqual(choice.realOptions, [], 'A real county was offered but not exercised');
        if (p.city.partition !== PARTITION) assert(choice.countyDisabled && /无.*县|未分县|无.*归属|选择蓝点县/.test(choice.countyPrompts.join(' ')), 'Flat city has no selectable county; UI must not advertise a county for its street rows');
      }
      item.limitation = p.city ? '目录没有可选真实县；已检查城市/县控件并立即取消整市加载。以下空列表不是县级发布量，未读取整市点。' : '省入口可选；没有可选城市或发布县。空操作不代表当地无街景。';
    } else assert(choice.county && choice.kind === 'all');
    let count = 0, hiddenCount = 0;
    for (let i = 0; i < Math.max(1, files.length); i++) {
      const part = files.length > 1 ? String(i) : 'all';
      if (i > 0) { allowPart(i); await setSelect('shard-filter', part); await setSelect('kind-filter', 'all'); }
      const street = await streetOracle(p, i, db);
      count += street.all.length; hiddenCount += street.hidden.length;
      const s = await waitIdle();
      assert.equal(s.currentCollection, choice.city || p.province); assert.equal(s.blueProvince, p.province);
      if (choice.county) {
        assert.equal(s.county, choice.county.value, 'Async catalog refresh lost the human county selection');
        const uniqueAfter = await dom((value, name) => [...document.getElementById('county-filter').options].filter(o => o.value === value || o.value === 'blue:' + name || o.dataset.countyName?.normalize('NFKC').trim() === name.normalize('NFKC').trim()).map(o => ({ value: o.value, name: o.dataset.countyName || null, disabled: o.disabled })), choice.county.value, choice.county.name);
        assert(uniqueAfter.length === 1 && !uniqueAfter[0].disabled && uniqueAfter[0].value === choice.county.value, 'Settled county picker duplicated, removed or disabled the human option: ' + JSON.stringify(uniqueAfter));
      }
      if (files.length) { assert.equal(s.shard, part); assert.equal(s.loadedCollection, p.city.id); assert.equal(s.loadedSelection, `${p.city.id}:${p.county.id}:${part}`); }
      else { assert.equal(s.visibleCount, 0, 'Unassigned/citywide or stale street rows entered negative scope'); assert(!s.loadedSelection || (choice.county && s.loadedSelection === `${p.city.id}:${choice.county.value}:all`), 'Whole city loaded under a county/no-publication label'); }
      if (p.name && blue.city) { assert.equal(s.blueScope, 'city'); assert.equal(cityKey(s.blueCity), cityKey(blue.city)); assert.equal(s.blueCount, blue.cityRows); }
      else assert.equal(s.blueCount, 0, 'Leaked other city/province blue rows');
      const sample = { part: files.length ? part : null, asset: street.asset, expected: { street: street.all.length, hidden: street.hidden.length, countyBlue: blue.count } };
      item.parts.push(sample);
      await inspectKind('all', street.all, street.hidden.length, blue, sample, { change: false });
      await inspectKind('hidden', street.hidden, street.hidden.length, blue, sample);
      if (!i) item.screenshot = await screenshot(prefix + '-hidden.png');
      if (street.hidden.length) sample.clickedHidden = await checkPopup(street.hidden, p.name);
      if (!street.all.length && choice.county) {
        const note = sample.hidden.ui.empty;
        assert(note.visible && /暂无|无可靠|缺少|未覆盖|未分县|无该县|未收录|未发布/.test(note.list + note.description), 'No-street county must explain its lack of published coverage, not claim success');
      }
      await inspectKind('blue', [], 0, blue, sample);
      if (!i && blue.count) item.blueScreenshot = await screenshot(prefix + '-blue.png');
    }
    assert.equal(count, p.county?.count || 0); assert.equal(hiddenCount, p.county?.displayCounts?.hidden || 0, 'Actual source hidden flags vs county displayCounts');
    item.actualCountyStreet = p.name ? count : null; item.actualCountyHidden = p.name ? hiddenCount : null;
    const expectedFiles = [...files.map(f => f + '.gz'), ...blue.files.map(f => f.file)].sort();
    const point = network.slice(start).filter(r => r.pointPayload);
    assert.deepEqual(point.map(r => r.file).sort(), expectedFiles, 'Unexpected/repeated/missing payloads; no whole-city/province or other county transfers allowed');
    assert(point.every(r => r.status === 200 && r.finished && !r.error), 'Selected payload did not finish successfully');
    assert.equal(checks.rejectedRequests.length, rejectAt, 'Non-selected or foreign network access blocked'); assert.equal(checks.runtimeErrors.length, errorAt, 'Runtime exception during this sample');
    item.complete = true;
  } finally { item.network = network.slice(start).filter(r => r.pointPayload); }
}
async function run(options) {
  const site = await realpath(path.resolve(ROOT, options['--site-root']));
  dataRoot = path.join(site, 'city-viewer', 'data');
  assert(await exists(path.join(site, 'city-viewer', 'index.html')), 'Not a Pages root (must contain city-viewer/index.html)');
  const db = await loadIndexes(), provinces = options['--province'] ? [options['--province']] : REGIONS;
  const plans = provinces.map(province => ({ province, ...plansFor(db, province) }));
  if (options['--plan-only']) { console.log(JSON.stringify(plans.map(p => ({ province: p.province, catalogClassification: LABEL[p.expectedLabel], samples: p.samples.map(describeSample) })), null, 2)); return; }
  out = await freshResult(options, site); checks.site = site; checks.requestedRegions = provinces; checks.catalogStreetTotal = db.street.total; checks.catalogCities = db.street.collections.length;
  await openPage(options, site);
  for (const plan of plans) {
    const number = String(REGIONS.indexOf(plan.province) + 1).padStart(2, '0'), file = `${number}-region.json`;
    const record = { province: plan.province, passed: false, classification: null, catalogClassification: LABEL[plan.expectedLabel], provincePublishedStreet: plan.provinceTotal,
      catalogCities: plan.cityCount, realPopulatedCounties: plan.realPopulatedCounties, realHiddenCounties: plan.realHiddenCounties, file, samples: [] };
    checks.regions.push(record);
    for (const [index, p] of plan.samples.entries()) {
      const item = describeSample(p), prefix = number + (index ? '-extra' : '-primary'); item.role = index ? 'supplementary-negative' : 'primary'; record.samples.push(item);
      try { await testSample(p, item, db, prefix); }
      catch (e) {
        item.error = briefError(e); item.stateOnFailure = await readState().catch(() => null);
        item.failureScreenshot = await screenshot(prefix + '-failed.png').catch(() => null);
        // Recover using the actual cancellation UI. Keep using THIS tab; never
        // reload or replace a failed region with an easier one to get a green run.
        await dom(() => { const b = document.getElementById('loading-cancel'); if (b?.getClientRects().length && !b.disabled) b.click(); }).catch(() => {});
        console.error(`[${plan.province} ${item.role}] ${e.message}`);
      }
    }
    record.passed = record.samples.every(i => i.complete);
    if (record.passed) {
      const main = record.samples[0], measured = main.actualCountyHidden > 0 ? 'hidden' : main.actualCountyStreet > 0 ? 'other' : plan.provinceTotal ? 'unassigned' : 'empty';
      assert.equal(measured, plan.expectedLabel, 'Primary representative did not exercise the best published scope');
      record.classification = LABEL[measured];
    }
    await save(file, record); await save('report.json', checks);
    console.log(`${plan.province}: ${record.passed ? record.classification : 'FAIL'} (${file})`);
  }
  checks.summaries = Object.fromEntries(Object.values(LABEL).map(label => [label, checks.regions.filter(r => r.classification === label).map(r => r.province)]));
  checks.failedRegions = checks.regions.filter(r => !r.passed).map(r => r.province);
  assert(!checks.failedRegions.length && !checks.runtimeErrors.length && !checks.rejectedRequests.length, `Failed regions: ${checks.failedRegions.join(', ') || 'see runtime/network errors'}`);
  checks.passed = true;
}
async function close() {
  if (sock?.readyState === WebSocket.OPEN) await cdp('Browser.close', {}, 2000).catch(() => {});
  const running = () => proc?.pid && proc.exitCode === null && proc.signalCode === null;
  if (running()) await Promise.race([new Promise(r => proc.once('exit', r)), pause(1500)]);
  if (running()) {
    if (process.platform === 'win32') { const k = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); await new Promise(r => { k.once('error', r); k.once('exit', r); }); }
    else proc.kill('SIGKILL');
  }
  sock?.close();
  if (server) { server.server.closeAllConnections(); await server.close(); }
  if (profile && path.dirname(profile) === out && path.basename(profile).startsWith('profile-')) await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
}
try {
  const options = parse(process.argv.slice(2));
  if (options.help) console.log(HELP); else await run(options);
} catch (e) { checks.error = briefError(e); console.error(e.message); process.exitCode = 1; }
finally {
  try { await close(); } catch (e) { checks.cleanupError = briefError(e); process.exitCode = 1; }
  if (out) { checks.finishedAt = new Date().toISOString(); if (process.exitCode) checks.passed = false; checks.network = network; await save('report.json', checks); console.log('Report: ' + path.join(out, 'report.json')); }
}
