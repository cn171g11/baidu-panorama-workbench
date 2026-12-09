import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { prepareBoundarySnapshot } from './counties/boundaries.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'config/osm-counties');
const RAW_ROOTS = [
  path.join(ROOT, 'dist/osm-county-raw'),
  path.join(ROOT, 'dist/boundary-fetch-isolated-20261126/dist/osm-county-raw'),
];
const STAGE = path.join(ROOT, 'dist/1209-county-prep');
const args = new Set(process.argv.slice(2));
const writeConfig = args.has('--write');
const stageOnly = args.has('--stage-only');
if (writeConfig && stageOnly) throw new Error('--write and --stage-only are mutually exclusive');
if (args.has('--help')) {
  console.log('Usage: node tools/extend_county_snapshots.mjs [--write|--stage-only]');
  process.exit(0);
}

const APPROVED_ENDPOINTS = new Set([
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const textBytes = text => Buffer.byteLength(text, 'utf8');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const relPath = file => path.relative(ROOT, file).replaceAll('\\', '/');
const isoTimestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value);

function validateSourceReceipt(city, source, rawBytes, parentBytes, raw, parent, fetchReceipt) {
  const rawSha256 = sha256(rawBytes);
  const parentRawSha256 = sha256(parentBytes);
  const rawTimestamp = raw.osm3s?.timestamp_osm_base;
  const parentTimestamp = parent.osm3s?.timestamp_osm_base;
  if (fetchReceipt.city !== city.id) throw new Error(`fetch receipt city mismatch: ${fetchReceipt.city}`);
  if (fetchReceipt.name && fetchReceipt.name !== city.name) throw new Error(`fetch receipt city name mismatch: ${fetchReceipt.name}`);
  if (!APPROVED_ENDPOINTS.has(fetchReceipt.endpoint) || !fetchReceipt.endpoint.startsWith('https://')) throw new Error(`unapproved OSM endpoint: ${fetchReceipt.endpoint}`);
  if (fetchReceipt.sha256 !== rawSha256 || fetchReceipt.bytes !== rawBytes.length) throw new Error('raw fetch receipt fingerprint mismatch');
  if (!isoTimestamp(fetchReceipt.timestamp) || fetchReceipt.timestamp !== rawTimestamp) throw new Error('raw source timestamp missing or mismatched');
  if (!isoTimestamp(parentTimestamp)) throw new Error('parent source timestamp missing');
  if (!String(raw.osm3s?.copyright || '').includes('ODbL') || !String(parent.osm3s?.copyright || '').includes('ODbL')) throw new Error('OSM/ODbL source declaration missing');
  if (fetchReceipt.relations !== undefined && (!Number.isInteger(fetchReceipt.relations) || fetchReceipt.relations < 1)) throw new Error('invalid fetch relation count');
  return { rawSha256, parentRawSha256, rawTimestamp, parentTimestamp };
}
const catalog = readJson(path.join(ROOT, 'data/catalog.json'));
const isDomesticCity = city => {
  const code = Number(city.id);
  return (code >= 110000 && code <= 159999)
    || (code >= 210000 && code <= 239999)
    || (code >= 310000 && code <= 379999)
    || (code >= 410000 && code <= 469999)
    || code === 500000
    || (code >= 510000 && code <= 659999)
    || city.id === '810000' || city.id === '820000';
};
const cities = new Map(catalog.collections.filter(isDomesticCity).map(city => [city.id, city]));
const existing = new Set(fs.readdirSync(CONFIG).filter(name => /^\d{6}\.geojson$/.test(name)).map(name => name.slice(0, 6)));
const externalTask11Ids = new Set(['450100', '460100', '500000', '610100', '640100']);
const externalTask11Present = [...externalTask11Ids].filter(id => existing.has(id));
const historicalExistingCount = existing.size - externalTask11Present.length;

function sourceFor(id) {
  for (const root of RAW_ROOTS) {
    const raw = path.join(root, `${id}.json`);
    const parent = path.join(root, `${id}.parent.json`);
    const fetch = path.join(root, `${id}.fetch.json`);
    if (fs.existsSync(raw) && fs.existsSync(parent) && fs.existsSync(fetch)) return { root, raw, parent, fetch };
  }
  return null;
}

function sourceStatus(id) {
  const statuses = [];
  for (const root of RAW_ROOTS) {
    const raw = fs.existsSync(path.join(root, `${id}.json`));
    const parent = fs.existsSync(path.join(root, `${id}.parent.json`));
    const fetch = fs.existsSync(path.join(root, `${id}.fetch.json`));
    if (raw || parent || fetch) statuses.push({ root: relPath(root), raw, parent, fetch });
  }
  if (!statuses.length) return 'no local county raw/cache';
  if (statuses.some(status => status.raw && !status.parent)) return 'county raw present; parent geometry/receipt missing';
  if (statuses.some(status => status.raw && status.parent && !status.fetch)) return 'raw+parent present; fetch receipt missing';
  return 'local cache incomplete';
}

function makeEntries(city, source) {
  const rawBytes = fs.readFileSync(source.raw);
  const parentBytes = fs.readFileSync(source.parent);
  const fetchBytes = fs.readFileSync(source.fetch);
  const raw = JSON.parse(rawBytes.toString('utf8'));
  const parent = JSON.parse(parentBytes.toString('utf8'));
  const fetchReceipt = JSON.parse(fetchBytes.toString('utf8'));
  const sourceFingerprint = validateSourceReceipt(city, source, rawBytes, parentBytes, raw, parent, fetchReceipt);
  const snapshot = prepareBoundarySnapshot({ city, response: raw, parentResponse: parent });
  const geometryText = JSON.stringify(snapshot.geometry) + '\n';
  const parentText = snapshot.parentGeometry ? JSON.stringify(snapshot.parentGeometry) + '\n' : null;
  const meta = {
    schemaVersion: 1,
    source: 'OpenStreetMap',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    cityId: city.id,
    cityName: city.name,
    coordinateSystem: 'WGS84',
    timestamp: sourceFingerprint.rawTimestamp,
    parentTimestamp: sourceFingerprint.parentTimestamp,
    endpoint: fetchReceipt.endpoint,
    rawSha256: sourceFingerprint.rawSha256,
    parentRawSha256: sourceFingerprint.parentRawSha256,
    sha256: sha256(geometryText),
    bytes: textBytes(geometryText),
    parentBytes: parentText ? textBytes(parentText) : 0,
    parentSha256: parentText ? sha256(parentText) : null,
    countyRelations: snapshot.geometry.features.map(feature => ({
      id: feature.properties.id,
      name: feature.properties.name,
      osmRelationId: feature.properties.osmRelationId,
      adcode: feature.properties.adcode || null,
    })),
    ...snapshot.metaFields,
    matchBasis: 'OSM county admin-centre association + exact county and parent geometry matching WGS84. Historical OSM codes are retained, not official administrative certification.',
    sourceReceipt: {
      provider: 'OpenStreetMap Overpass API',
      endpoint: fetchReceipt.endpoint,
      license: 'ODbL-1.0',
      rawSha256: sourceFingerprint.rawSha256,
      parentRawSha256: sourceFingerprint.parentRawSha256,
      timestamp: sourceFingerprint.rawTimestamp,
      parentTimestamp: sourceFingerprint.parentTimestamp,
      relations: fetchReceipt.relations ?? null,
      offlineCache: true,
    },
  };
  const entries = [
    [`${city.id}.geojson`, geometryText],
    [`${city.id}.json`, JSON.stringify(meta, null, 2) + '\n'],
  ];
  if (parentText) entries.splice(1, 0, [`${city.id}.parent.geojson`, parentText]);
  return { snapshot, meta, entries, source };
}

function safeInstall(file, text) {
  if (fs.existsSync(file)) throw new Error(`Refusing to overwrite existing file: ${relPath(file)}`);
  fs.writeFileSync(file, text, { flag: 'wx' });
}

const candidates = [];
const unavailable = [];
for (const [id, city] of cities) {
  if (existing.has(id)) continue;
  const source = sourceFor(id);
  if (!source) {
    unavailable.push({ id, name: city.name, province: city.province, reason: sourceStatus(id) });
    continue;
  }
  try {
    const result = makeEntries(city, source);
    const { snapshot, meta, entries } = result;
    const totalBytes = entries.reduce((sum, [, text]) => sum + textBytes(text), 0);
    const valid = Boolean(meta.parentUsable && snapshot.geometry.features.length > 0 && snapshot.parentGeometry);
    candidates.push({
      id, name: city.name, province: city.province,
      sourceRoot: relPath(source.root),
      features: snapshot.geometry.features.length,
      parentUsable: meta.parentUsable,
      parentRelationId: meta.parentRelationId,
      rejected: meta.rejected.length,
      excluded: meta.excluded.length,
      idConflicts: meta.idConflicts.length,
      totalBytes,
      entries,
      status: valid ? 'eligible' : 'blocked',
      reason: valid ? null : (!snapshot.parentGeometry ? 'parent geometry unusable' : snapshot.geometry.features.length === 0 ? 'no county features' : 'snapshot validation failed'),
    });
  } catch (error) {
    candidates.push({ id, name: city.name, province: city.province, status: 'blocked', reason: `prepare failed: ${error.message}` });
  }
}

const eligible = candidates.filter(item => item.status === 'eligible');
const blocked = candidates.filter(item => item.status !== 'eligible');
const provinceMap = new Map();
for (const item of eligible) {
  const group = provinceMap.get(item.province) || [];
  group.push(item.id);
  provinceMap.set(item.province, group);
}
const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  mode: writeConfig ? 'write-config' : stageOnly ? 'stage-only' : 'dry-run',
  sourceRoots: RAW_ROOTS.map(relPath),
  historicalExistingCityCount: historicalExistingCount,
  externallyAddedCityIds: externalTask11Present,
  task7PriorEligibleCount: 88,
  currentExistingCityCount: existing.size,
  catalogDomesticCityCount: cities.size,
  eligibleCityCount: eligible.length,
  blockedCityCount: blocked.length,
  unavailableCityCount: unavailable.length,
  newCountyFeatureCount: eligible.reduce((sum, item) => sum + item.features, 0),
  newBytes: eligible.reduce((sum, item) => sum + item.totalBytes, 0),
  byProvince: Object.fromEntries([...provinceMap].sort((a, b) => a[0].localeCompare(b[0])).map(([province, ids]) => [province, { cities: ids.length, ids: ids.sort() }])),
  eligible: eligible.map(({ entries, ...item }) => item),
  blocked: blocked.map(({ entries, ...item }) => item),
  unavailable,
};

fs.mkdirSync(STAGE, { recursive: true });
fs.writeFileSync(path.join(STAGE, 'coverage.json'), JSON.stringify(report, null, 2) + '\n');
fs.writeFileSync(path.join(STAGE, 'coverage.md'), [
  '# 2026-12 县界补充覆盖',
  '',
  `- 历史已有城市三件组：${historicalExistingCount}；另有 task-11 外部新增：${externalTask11Present.join('、') || '无'}`,
  `- 本批可离线补齐：${eligible.length} 城，${report.newCountyFeatureCount} 个县级 Feature，${report.newBytes} bytes`,
  '- 本批不重写历史城市，也不计入 task-11 外部新增城市。',
  `- 被阻断：${blocked.length} 城；无完整本地收据：${unavailable.length} 城`,
  '',
  '新增省份与城市：',
  ...Object.entries(report.byProvince).map(([province, value]) => `- ${province}：${value.cities} 城（${value.ids.join('、')}）`),
  '',
  '阻断城市：',
  ...blocked.map(item => `- ${item.province} ${item.id} ${item.name}：${item.reason}`),
  '',
  '无完整本地原件/收据：',
  ...unavailable.map(item => `- ${item.province} ${item.id} ${item.name}：${item.reason}`),
  '',
  '生成规则：只读取本地 Overpass 原件与 fetch 收据，调用 tools/counties/boundaries.mjs 的 prepareBoundarySnapshot；要求独立 WGS84 parent geometry 可用且县级 Feature 非空；不使用 bounds、nearest、代码前缀或 DataV 城市面。',
  '',
].join('\n'));

if (stageOnly || writeConfig) {
  const stageDir = path.join(STAGE, 'config', 'osm-counties');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  const staged = eligible.flatMap(item => item.entries.map(([name, text]) => ({ name, text, file: path.join(stageDir, name) })));
  for (const item of staged) safeInstall(item.file, item.text);
  const stageManifest = {
    schemaVersion: 1,
    source: 'tools/extend_county_snapshots.mjs',
    files: Object.fromEntries(staged.map(item => [item.name, {
      bytes: textBytes(item.text),
      sha256: sha256(Buffer.from(item.text, 'utf8')),
    }])),
  };
  fs.writeFileSync(path.join(STAGE, 'stage-manifest.json'), JSON.stringify(stageManifest, null, 2) + '\n');
  for (const item of staged) {
    const actual = fs.readFileSync(item.file);
    const expected = stageManifest.files[item.name];
    if (actual.length !== expected.bytes || sha256(actual) !== expected.sha256) throw new Error(`Staged SHA verification failed: ${item.name}`);
  }
  if (writeConfig) {
    const targets = staged.map(item => ({ ...item, target: path.join(CONFIG, item.name) }));
    for (const item of targets) if (fs.existsSync(item.target)) throw new Error(`Refusing to overwrite existing file: ${relPath(item.target)}`);
    for (const item of targets) safeInstall(item.target, fs.readFileSync(item.file, 'utf8'));
    for (const item of targets) {
      const actual = fs.readFileSync(item.target);
      const expected = stageManifest.files[item.name];
      if (actual.length !== expected.bytes || sha256(actual) !== expected.sha256) throw new Error(`Installed SHA verification failed: ${item.name}`);
    }
  }
}

console.log(JSON.stringify(report, null, 2));
