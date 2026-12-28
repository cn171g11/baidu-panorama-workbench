import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { convertCoordinate } from '../city-viewer/js/coordinates.js';
import { prepareCountyMatcher } from '../tools/counties/geometry.mjs';
import { publishCountyCity } from '../tools/counties/publish.mjs';
import { loadVerifiedParentComponent } from '../tools/counties/verified-parent-component.mjs';
import { verifyFourFieldCitySet } from '../tools/verified_hidden_four_field.mjs';

// No ignored dist/ inputs, database, external requests or national build. The only
// source data read are the checked-in HK shard, its review and the four fence files.
const REPO = fileURLToPath(new URL('../', import.meta.url));
const HK = '810000';
const base = 'config/osm-counties/810000';
const files = { metadata: base + '.json', counties: base + '.geojson', parent: base + '.parent.geojson', receipt: 'config/reviews/hk-parent-component.json' };
const pins = {
  metadata: '9663937482abebbb2dbf67f786d7ca95dcb6bf23c9e75e24c188fbd40acf9990',
  counties: '9dd4afa666581c74626aef091645e798b65c829262485e9c060a7ebad7d9182b',
  parent: 'e22b599475b30038549e0ea032c9ab9ac9255f8d930463d1882448250bc63ed8',
  receipt: '27b244ff7eff07c0cca673519a10396ef6b0852a6a44067bac5a6265f07b0ac0',
  component: 'c13de21c6c8998d3a01e5c19239fce736e348eb87372df711db4f0d8c33e9c42',
  hiddenIds: '18c9b8a98dcd2302e7ab000f41f09845202a8734f6fd98e91522295f481fd2d3',
};
const tag = { mode: 'partial-native-component', receiptId: 'hk-r913110-component-11-v1', parentRelationId: '913110', componentIndex: 11 };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const idHash = ids => hash(ids.slice().sort().map(id => id + '\n').join(''));
// Frozen ordered-ID hashes, independently determined for the reviewed cohort.
// A swap between two districts with identical counts must still fail.
const expectedDistricts = [
  ['2558879', '中西區', 2, '431a4fe1d15e687c84a40e6f0c7e0914f83757a3cf1aa4df660b72e7d7d27654'],
  ['2558883', '灣仔區', 1, '46dbaf32b0713848152aaed79a640cca32c68f5f3e70338505428eede6af6df4'],
  ['2670978', '油尖旺區', 1, '664dd272ed4350077b5a086b927eabf8e1aaa88d295bb57a7b3d74bf80e18323'],
  ['2800201', '九龍城區', 3, 'f7937056fa1f4535cb1a8f92406a7460f86957f992a1f460ca04c501a8cf7b58'],
  ['2800276', '觀塘區', 21, 'bb7939cc6992b88f10132a9e184210a752185ec3cf57c1750bf2ea3532ee23fa'],
  ['7351646', '葵青區', 1, 'e2b9380e243aa9b067a46dbf47f2ccdccc3ec88b53f42bccc416f50a01f3c42c'],
  ['8189562', '西貢區', 9, 'f3d59f2ed83d74974aca5a64939769a6dc63b3191cb9f0b4add925bb3cc6d947'],
  ['8191142', '離島區', 10, '1ce1237836d093b547a39e1aa9f7eb8c69c49d5ebf04d056b5c5b955602562cc'],
  ['8368100', '荃灣區', 3, '4e17279a9fc9a92c54cb3b5585b953fd2512f62f9ea7186f0c280132e3f3dc4d'],
  ['8477820', '沙田區', 1, 'c4f924c30ffe567b4f8fd996cf3d7f7d8f8e85574b4c09bb371d422837cbf20c'],
  ['8480494', '屯門區', 5, '109d035027db8b7a49b12b98883d7684bd26549a185c9af2141f3dd87f163ff9'],
  ['8480823', '元朗區', 8, 'c75ef02f5d11252c0987d7f822a137e09e6f643a33748823b0dddaa895cfee68'],
  ['9159733', '北區', 26, '62a40b8b954bfe89bbed1e99462bb521cdce4633f29c9236a3b5520ee7f3591f'],
  ['9159737', '大埔區', 47, '9db0603947c6b8b7d35c96f2dd5410cf21633965c58080e32445116d5591a28a'],
];

async function fixture(t, receipt = true) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hk-parent-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [key, relative] of Object.entries(files)) {
    const bytes = await readFile(path.join(REPO, relative));
    assert.equal(hash(bytes), pins[key], `Unexpected ${key} source snapshot`);
    if (!receipt && key === 'receipt') continue;
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return root;
}
async function inputs(root) {
  const metadataBytes = await readFile(path.join(root, files.metadata));
  const geometryBytes = await readFile(path.join(root, files.counties));
  return { root, cityId: HK, metadataBytes, geometryBytes, boundaryInfo: JSON.parse(metadataBytes) };
}
const confirmed = row => row[8] === 'baidu' && row[9]?.sourceType === 'hidden' && row[9].isHidden === true && !['baidu-crawler-20261217', 'baidu-supplement-20261228'].includes(row[9]?.extra?.sourceBatch) &&
  row[9].extra?.hiddenAudit?.policy === 'sdata-four-field-2026-12-06' && row[9].extra.hiddenAudit.result === 'confirmed';
async function genuineCohort() {
  const bytes = await readFile(path.join(REPO, 'data/baidu/810000/points-001.json'));
  // Keep this frozen 12.6 reviewed cohort separate from later confirmed-hidden imports.
  const allRows = JSON.parse(bytes), rows = allRows.filter(row => confirmed(row) && !['baidu-crawler-20261217', 'baidu-supplement-20261228'].includes(row[9]?.extra?.sourceBatch)), ids = rows.map(row => row[0]);
  const receipt = JSON.parse(await readFile(path.join(REPO, 'config/reviews/hidden-four-field-audit.json')));
  const allConfirmedIds = allRows.filter(row => row[8] === 'baidu' && row[9]?.sourceType === 'hidden' && row[9].isHidden === true && row[9]?.extra?.hiddenAudit?.policy === 'sdata-four-field-2026-12-06' && row[9].extra.hiddenAudit.result === 'confirmed').map(row => row[0]);
  assert.equal(verifyFourFieldCitySet(HK, allConfirmedIds, receipt), true);
  assert.equal(idHash(ids), pins.hiddenIds);
  return { bytes, rows };
}

// This is the production publisher, streaming the complete city source. A real
// filtered build intentionally has a smaller output count than its source count.
async function publish(cfg, capability, bytes, count, options = {}) {
  const id = options.cityId ?? HK, logical = `baidu/${id}/points-001.json`;
  const source = path.join(cfg.root, 'data', logical);
  await mkdir(path.dirname(source), { recursive: true });
  await writeFile(source, bytes);
  const publicData = path.join(cfg.root, 'dist', options.output ?? 'public');
  const city = { id, adcode: id, count, files: [logical] };
  const result = await publishCountyCity({
    root: cfg.root, city, geometry: options.geometry ?? JSON.parse(cfg.geometryBytes),
    sourceInfo: cfg.boundaryInfo, verifiedFiles: new Map([[logical, { bytes: bytes.length, sha256: hash(bytes) }]]),
    publicData, workRoot: path.join(cfg.root, 'dist/work'), requireParent: options.requireParent ?? true,
    parentGeometry: options.parentGeometry ?? null, parentComponent: capability,
    nearestAttribution: options.nearestAttribution ?? false, rowFilter: options.rowFilter ?? null,
  });
  assert.deepEqual(await readFile(source), bytes, 'Publishing changed the canonical city input');
  return { result, publicData };
}
async function readShards({ result, publicData }) {
  const rows = new Map(), seen = new Set();
  assert.deepEqual(Object.keys(result.assets).sort(), result.files.slice().sort());
  for (const district of result.counties) {
    const group = [];
    for (const [index, file] of district.files.entries()) {
      assert.equal(file, `baidu/${HK}/counties/${district.id}/points-${String(index + 1).padStart(3, '0')}.json`);
      const asset = result.assets[file], gzip = await readFile(path.join(publicData, file + '.gz'));
      assert.equal(asset.url, file + '.gz'); assert.equal(gzip.length, asset.compressedBytes); assert.equal(hash(gzip), asset.compressedSha256);
      const plain = gunzipSync(gzip); assert.equal(plain.length, asset.bytes); assert.equal(hash(plain), asset.sha256);
      const decoded = JSON.parse(plain); assert.equal(decoded.length, asset.count);
      for (const row of decoded) { assert(!seen.has(row[0]), 'Panoid appears in more than one shard'); seen.add(row[0]); group.push(row); }
    }
    assert.equal(group.length, district.count); assert.equal(group.length, district.displayCounts.total);
    if (group.length) rows.set(district.id, group);
  }
  assert.equal(seen.size, result.partitionSummary.total); assert.equal(seen.size, result.displayCounts.total);
  return rows;
}

test('one real HK publication: the 138 reviewed IDs reach exactly fourteen correct county gzip shards', async t => {
  const cfg = await inputs(await fixture(t)), fence = await loadVerifiedParentComponent(cfg);
  const original = JSON.parse(await readFile(path.join(cfg.root, files.parent)));
  assert.equal(cfg.boundaryInfo.parentUsable, false); assert.equal(original.properties.snapshotGeometryUsable, false);
  assert.throws(() => prepareCountyMatcher([original]), /holes 2 and 8/); // The WHOLE native parent is still invalid.
  assert.deepEqual(fence.geometry.geometry, { type: 'Polygon', coordinates: original.geometry.coordinates[11] });
  assert.equal(hash(JSON.stringify(fence.geometry.geometry)), pins.component);
  assert.equal(fence.provenance.receiptSha256, pins.receipt); assert.equal(fence.provenance.fullParentUsable, false);
  assert.deepEqual(fence.provenance.districtsWithoutCentre.slice().sort(), ['8189562', '8191142']);
  const fields = fence.publicationFields;
  assert.deepEqual(fields.partialParent, fence.provenance);
  assert.equal(fields.associations.filter(a => a.status === 'associated').length, 16);
  assert.deepEqual(fields.associations.filter(a => a.status === 'candidate').map(a => a.osmRelationId).sort(), ['8189562', '8191142']);
  assert.deepEqual(cfg.boundaryInfo, JSON.parse(cfg.metadataBytes), 'New evidence may not alter the original failed metadata');

  const { bytes, rows: source } = await genuineCohort(), byId = new Map(source.map(row => [row[0], row]));
  const publication = await publish(cfg, fence, bytes, 138, { rowFilter: confirmed });
  const { result } = publication, groups = await readShards(publication);
  assert.equal(result.counties.filter(d => d.kind === 'county').length, 18);
  assert.deepEqual(result.partitionSummary, { matched: 138, unmatched: 0, ambiguous: 0, nearest: 0, total: 138 });
  assert.deepEqual(result.displayCounts, { regular: 0, hidden: 138, timeMachine: 0, unknown: 0, total: 138 });
  assert.deepEqual([...groups.keys()].sort(), expectedDistricts.map(([rel]) => `osm-r${rel}`).sort());
  for (const [relation, name, count, expectedHash] of expectedDistricts) {
    const id = `osm-r${relation}`, group = groups.get(id);
    assert.equal(group.length, count, name); assert.equal(idHash(group.map(row => row[0])), expectedHash, name);
    assert.equal(result.counties.find(d => d.id === id).displayCounts.hidden, count, name);
    for (const row of group) {
      const input = byId.get(row[0]), area = row[9].administrativeArea;
      assert.deepEqual(row.slice(0, 4), input.slice(0, 4)); // id, original BD-09 location, road
      assert.deepEqual(row.slice(5, 9), input.slice(5, 9)); assert.deepEqual(row[9].extra.hiddenAudit, input[9].extra.hiddenAudit);
      assert(confirmed(row)); assert.equal(area.source, 'OpenStreetMap'); assert.equal(area.level, 'county');
      assert.equal(area.cityId, HK); assert.equal(area.countyId, id); assert.equal(area.countyName, name);
      assert.equal(area.osmRelationId, relation); assert.equal(area.match, 'matched'); assert.equal(area.boundaryDate, cfg.boundaryInfo.timestamp);
      for (const [key, value] of Object.entries(tag)) assert.equal(area.partialParent[key], value);
      assert(!area.nearestBoundary);
    }
  }
});

test('without the HK receipt all 138 genuine records survive in the unmatched shard', async t => {
  const cfg = await inputs(await fixture(t, false)), fence = await loadVerifiedParentComponent(cfg);
  assert.equal(fence, null);
  const { bytes } = await genuineCohort();
  const publication = await publish(cfg, fence, bytes, 138, { rowFilter: confirmed });
  assert.deepEqual(publication.result.partitionSummary, { matched: 0, unmatched: 138, ambiguous: 0, nearest: 0, total: 138 });
  const groups = await readShards(publication); assert.deepEqual([...groups.keys()], ['unmatched']);
  const rows = groups.get('unmatched'); assert.equal(idHash(rows.map(row => row[0])), pins.hiddenIds);
  for (const row of rows) {
    const a = row[9].administrativeArea;
    assert(confirmed(row)); assert.equal(a.match, 'unmatched'); assert.equal(a.countyId, null); assert.equal(a.partialParent, undefined);
  }
});

test('opt-in is bound to Hong Kong, all exact source bytes, and the metadata actually used for publication', async t => {
  const root = await fixture(t), cfg = await inputs(root), load = x => loadVerifiedParentComponent({ ...cfg, ...x });
  assert.equal(await load({ cityId: '820000' }), null, 'The HK receipt cannot grant another city a fence');
  for (const key of ['metadataBytes', 'geometryBytes']) {
    await assert.rejects(load({ [key]: Buffer.concat([cfg[key], Buffer.from(' ')]) }), /SHA-256/);
  }
  await assert.rejects(load({ boundaryInfo: { ...cfg.boundaryInfo, parentUsable: true } }), /binding/);
  const receiptPath = path.join(root, files.receipt), original = await readFile(receiptPath);
  await writeFile(receiptPath, JSON.stringify({ ...JSON.parse(original), componentIndex: 0 }));
  await assert.rejects(load({}), /receipt SHA-256/); // A present but wrong receipt is not an absent receipt.
  await writeFile(receiptPath, original);
  const parentPath = path.join(root, files.parent), parent = JSON.parse(await readFile(parentPath));
  parent.geometry.coordinates[0].splice(2, 1); // Leave all #11 coordinates unmodified, remove one hole elsewhere.
  assert.equal(hash(JSON.stringify({ type: 'Polygon', coordinates: parent.geometry.coordinates[11] })), pins.component);
  await writeFile(parentPath, JSON.stringify(parent)); await assert.rejects(load({}), /complete parent SHA-256/);
  await rm(parentPath); await assert.rejects(load({}));
});

// These are exact native polygon edge midpoints, real archive point locations, and
// independently located points in the denied components. They are not bbox assertions.
const probes = [
  ['kwun-tong-inside', [114.21139176130536, 22.325244244423157], '2800276'],
  ['sai-kung-no-centre', [114.27412626410768, 22.28040163475592], '8189562'],
  ['inside-11-with-no-district', [114.078, 22.524], null],
  ['bad-component-0-shell', [114.0669, 22.524], null],
  ['inside-hole-in-denied-shell', [114.06697346, 22.52415045], null],
  ['inside-other-valid-component-1', [114.067926025, 22.5225339], null],
  ['shared-parent-and-yuen-long-edge', [114.0356634, 22.50586105], null],
  ['single-yuen-long-edge', [114.07158855, 22.51805805], null],
  ['ambiguous-central-and-kwai-tsing-edge', [114.1296956, 22.2975422], null],
];
function syntheticRows() {
  return probes.map(([label, xy]) => {
    // Store BD-09 as a genuine shard does. Correct the approximate inverse so a
    // test point intended to be on an edge does not become a point on one side.
    const bd = convertCoordinate(...xy, 'WGS84', 'BD-09');
    for (let i = 0; i < 10; i++) {
      const back = convertCoordinate(...bd, 'BD-09', 'WGS84');
      bd[0] += xy[0] - back[0]; bd[1] += xy[1] - back[1];
    }
    const back = convertCoordinate(...bd, 'BD-09', 'WGS84');
    assert.deepEqual(back, xy, `Boundary fixture must round-trip exactly: ${label}`);
    return [label, ...bd, '', '', null, false, true, 'baidu', { sourceType: 'unknown' }];
  });
}

test('a partial fence requires strict interior in both layers and never assigns the nearest district', async t => {
  const cfg = await inputs(await fixture(t)), fence = await loadVerifiedParentComponent(cfg), geometry = JSON.parse(cfg.geometryBytes);
  const county = prepareCountyMatcher(geometry);
  for (const [label, xy, expected] of probes) {
    const allowed = geometry.features.filter(f => fence.allows(...xy, f.properties.id)).map(f => f.properties.osmRelationId);
    assert.deepEqual(allowed, expected ? [expected] : [], label);
  }
  // Ordinary legacy matching includes edges. The reviewed mode must be stricter.
  assert.equal(county.assign(...probes[7][1]).county.id, 'osm-r8480823');
  assert.equal(county.assign(...probes[8][1]).status, 'ambiguous');
  const rows = syntheticRows(), bytes = Buffer.from(JSON.stringify(rows));
  const publication = await publish(cfg, fence, bytes, rows.length, { nearestAttribution: true });
  assert.deepEqual(publication.result.partitionSummary, { matched: 2, unmatched: 6, ambiguous: 1, nearest: 0, total: 9 });
  const groups = await readShards(publication), unmatched = groups.get('unmatched');
  assert.deepEqual(groups.get('osm-r2800276').map(row => row[0]), [probes[0][0]]);
  assert.deepEqual(groups.get('osm-r8189562').map(row => row[0]), [probes[1][0]]);
  assert.deepEqual(unmatched.map(row => row[0]).sort(), probes.slice(2).map(([label]) => label).sort());
  for (const row of unmatched) {
    const a = row[9].administrativeArea;
    assert.equal(a.countyId, null); assert.equal(a.countyName, null); assert.equal(a.osmRelationId, null);
    assert.equal(a.match, row[0] === probes[8][0] ? 'ambiguous' : 'unmatched'); assert.equal(a.nearestBoundary, undefined);
  }
});

test('the real county publisher rejects a forged capability, a different city, changed district geometry or a conflicting parent', async t => {
  const cfg = await inputs(await fixture(t)), verified = await loadVerifiedParentComponent(cfg);
  const bytes = Buffer.from(JSON.stringify(syntheticRows().slice(0, 1)));
  const run = (fence, opts = {}) => publish(cfg, fence, bytes, 1, opts);
  await assert.rejects(run({ ...verified, allows: () => true }), /unverified capability/);
  await assert.rejects(run(verified, { cityId: '820000' }), /wrong city/);
  await assert.rejects(run(verified, { requireParent: false }), /partial parent fence/);
  await assert.rejects(run(verified, { parentGeometry: JSON.parse(await readFile(path.join(cfg.root, files.parent))) }), /partial parent fence/);
  const changed = JSON.parse(cfg.geometryBytes); changed.features.pop(); // Still valid JSON and geometry.
  await assert.rejects(run(verified, { geometry: changed }), /mismatched publishing district geometry/);
});
