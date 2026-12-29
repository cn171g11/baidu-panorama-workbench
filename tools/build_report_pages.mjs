#!/usr/bin/env node
// Build a small GitHub Pages artifact containing only the published data report.
// It deliberately excludes street-view/blue-dot shards and the map application.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateBlueCityManifest } from '../city-viewer/js/blue-city-data.js';
import { categoryFor } from '../city-viewer/js/classification.js';
import { addCaptureSummary, newCaptureSummary } from '../city-viewer/js/panoid-time.js';
import { isArchiveOnlyCollection } from '../city-viewer/js/archive-only-collections.js';
import { streamRows } from './stream_rows.mjs';
import { validateArchiveReportCatalog } from '../city-viewer/js/data-store.js';
import { validateCatalog } from './validate_data.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const EXTERNAL = 'https://cnexploring.cn/streetview?mode=baidu';
const ROUTE_FILES = new Map([
  ['city-viewer/report.html', 'city-viewer/report.html'],
  ['city-viewer/css/app.css', 'city-viewer/css/app.css'],
  ['city-viewer/css/theme.css', 'city-viewer/css/theme.css'],
  ['city-viewer/css/report.css', 'city-viewer/css/report.css'],
  ['city-viewer/js/report.js', 'city-viewer/js/report.js'],
  ['city-viewer/js/data-store.js', 'city-viewer/js/data-store.js'],
  ['city-viewer/js/blue-city-data.js', 'city-viewer/js/blue-city-data.js'],
  ['city-viewer/js/county-data.js', 'city-viewer/js/county-data.js'],
  ['city-viewer/js/transfer.js', 'city-viewer/js/transfer.js'],
  ['city-viewer/js/metadata.js', 'city-viewer/js/metadata.js'],
  ['city-viewer/js/coordinates.js', 'city-viewer/js/coordinates.js'],
  ['city-viewer/js/panoid-time.js', 'city-viewer/js/panoid-time.js'],
  ['city-viewer/js/archive-only-collections.js', 'city-viewer/js/archive-only-collections.js'],
  ['city-viewer/js/local-row-storage.js', 'city-viewer/js/local-row-storage.js'],
  ['config/release-notes.json', 'config/release-notes.json'],
  ['favicon.svg', 'favicon.svg'],
]);
const BLUE_REPORT_OUTPUT = 'city-viewer/data/blue-dots-cities/city-manifest.json';
const CATALOG_OUTPUT = 'city-viewer/data/catalog.json';
const ROOT_REDIRECT = [
  '<!doctype html>', '<html lang="zh-CN">', '<head>',
  '  <meta charset="utf-8">', '  <meta name="viewport" content="width=device-width, initial-scale=1">',
  '  <meta http-equiv="refresh" content="0; url=./city-viewer/report.html">',
  '  <title>百度街景数据报告</title>', '</head>', '<body>',
  '  <p>正在打开 <a href="./city-viewer/report.html">数据报告</a>…</p>',
  '  <script>location.replace(new URL("./city-viewer/report.html", location.href).href);</script>',
  '</body>', '</html>', ''
].join('\n');
const OUTBOUND_REDIRECT = [
  '<!doctype html>', '<html lang="zh-CN">', '<head>',
  '  <meta charset="utf-8">', '  <meta name="viewport" content="width=device-width, initial-scale=1">',
  `  <meta http-equiv="refresh" content="0; url=${EXTERNAL}">`,
  `  <link rel="canonical" href="${EXTERNAL}">`, '  <title>页面已迁移</title>', '</head>', '<body>',
  `  <p>页面已迁移，正在前往 <a href="${EXTERNAL}">外部百度街景站点</a>…</p>`,
  `  <script>location.replace('${EXTERNAL}');</script>`, '</body>', '</html>', ''
].join('\n');
const isInside = (root, file) => {
  const relative = path.relative(root, file);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
export function blueCityReportManifest(summary) {
  assert(summary?.schemaVersion === 1 && summary.coordinateSystem === 'BD09LL' && Array.isArray(summary.rows), 'Invalid source blue-city report summary');
  const stats = summary.stats;
  assert(stats && ['verified', 'nearest', 'unclassified', 'total'].every(key => Number.isSafeInteger(stats[key]) && stats[key] >= 0), 'Invalid blue-city report summary totals');
  assert.equal(stats.verified + stats.nearest + stats.unclassified, stats.total, 'Blue-city report summary sources do not reconcile');
  const groups = new Map();
  for (const row of summary.rows) {
    assert(row && typeof row.province === 'string' && row.province.trim() && typeof row.city === 'string' && row.city.trim() && Number.isSafeInteger(row.total) && row.total >= 0, 'Invalid city/county blue-dot summary row');
    const scope = row.province + '\0' + row.city;
    groups.set(scope, (groups.get(scope) ?? 0) + row.total);
  }
  const attributed = [...groups.values()].reduce((sum, count) => sum + count, 0);
  assert.equal(attributed, stats.verified + stats.nearest, 'Blue-dot city totals differ from boundary-attributed source rows');
  const unscoped = stats.total - attributed;
  assert.equal(unscoped, stats.unclassified, 'Unattributed blue-dot summary does not reconcile');
  if (unscoped) groups.set('未标注省份\0未归属蓝点', unscoped);
  const collections = [...groups.entries()].map(([scope, count]) => {
    const [province, name] = scope.split('\0');
    const key = createHash('sha256').update(scope).digest('hex').slice(0, 16);
    return { key, province, name, count };
  }).sort((a, b) => a.province.localeCompare(b.province, 'zh-CN') || a.name.localeCompare(b.name, 'zh-CN'));
  const manifest = { schemaVersion: 1, provider: 'baidu', displayLabel: '小蓝点 · 城市报告汇总（不含点位分片）', coordinateSystem: 'BD09LL', source: 'report-only-city-county-summary', partition: 'blue-city-report-summary-v1', reportOnly: true, total: stats.total, collections };
  validateBlueCityManifest(manifest);
  return manifest;
}
export async function buildArchiveReportCatalog(root, sourceCatalog, cityIds) {
  const validation=await validateCatalog(path.join(root,'data'));
  assert.equal(validation.catalog.total,sourceCatalog.total,'Validated archive report source total changed');
  assert(sourceCatalog?.schemaVersion === 1 && sourceCatalog.provider === 'baidu' && sourceCatalog.coordinateSystem === 'BD-09' && Array.isArray(sourceCatalog.collections), 'Invalid archive catalog source');
  assert(Array.isArray(cityIds) && cityIds.length === new Set(cityIds).size && cityIds.every(id => /^\d{6}$/.test(id)), 'Invalid report city allowlist');
  const selected = new Set(cityIds), sourceById = new Map(sourceCatalog.collections.map(city => [city.id, city])),verifiedFiles=new Map(validation.files.map(file=>[file.path,file]));
  for (const id of selected) assert(sourceById.has(id) && !isArchiveOnlyCollection({ id }), `Report city is unavailable or archive-only: ${id}`);
  const collections = [];
  for (const source of sourceCatalog.collections.filter(city => selected.has(city.id)).sort((a,b)=>a.id.localeCompare(b.id))) {
    const displayCounts = { regular: 0, hidden: 0, timeMachine: 0, unknown: 0, total: 0 };
    const captureSummary = newCaptureSummary();
    for (const logical of source.files) {
      if (logical !== `baidu/${source.id}/points-${String(source.files.indexOf(logical)+1).padStart(3,'0')}.json`) throw new Error(`Unsafe archive shard path: ${logical}`);
      if(!verifiedFiles.has(logical)||verifiedFiles.get(logical).city!==source.id)throw new Error(`Archive validator omitted report source shard: ${logical}`);
      for await (const { row } of streamRows(path.join(root,'data',...logical.split('/')))) {
        if (row?.[8] !== 'baidu') throw new Error(`Non-Baidu row in report source: ${logical}`);
         const category = categoryFor(row), displayCategory=category==='time-machine'?'timeMachine':category;
         if (!Object.hasOwn(displayCounts, displayCategory)) throw new Error(`Unexpected report category ${category}: ${row[0]}`);
         displayCounts[displayCategory]++;displayCounts.total++;addCaptureSummary(captureSummary,row);
      }
    }
    if (displayCounts.total !== source.count || captureSummary.total !== source.count) throw new Error(`Archive report row count differs: ${source.id}`);
    collections.push({ id: source.id, adcode: source.adcode, name: source.name, province: source.province, coordinateSystem:'BD-09', count:source.count, bounds:source.bounds??null, displayCounts, captureSummary });
  }
  if (collections.length !== selected.size) throw new Error('Report city allowlist did not reconcile');
  const total=collections.reduce((sum,city)=>sum+city.count,0);
  const report={schemaVersion:1,provider:'baidu',coordinateSystem:'BD-09',updatedAt:sourceCatalog.updatedAt??null,reportOnly:true,
    reportScope:{scope:'selected-domestic-archive-primary',sourceArchiveRows:sourceCatalog.total,selectedCities:collections.map(city=>city.id)},total,collections};
  validateArchiveReportCatalog(report);
  return report;
}
async function writeNew(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, { flag: 'wx' });
}
async function walkFiles(root, relative = '') {
  const out = [];
  for (const item of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = path.posix.join(relative.split(path.sep).join('/'), item.name);
    const absolute = path.join(root, child);
    if (item.isSymbolicLink()) throw new Error(`Symlink is not allowed in report artifact: ${child}`);
    if (item.isDirectory()) out.push(...await walkFiles(root, child));
    else if (item.isFile()) out.push(child.split(path.sep).join('/'));
    else throw new Error(`Unexpected file type in report artifact: ${child}`);
  }
  return out.sort();
}

export async function verifyReportPages(output) {
  output = path.resolve(output);
  assert.equal(await realpath(output), output, 'Report artifact must not be a symlink');
  const expected = [...ROUTE_FILES.values(), CATALOG_OUTPUT, BLUE_REPORT_OUTPUT, 'index.html', 'city-viewer/index.html', '404.html', 'build.json'].sort();
  assert.deepEqual(await walkFiles(output), expected, 'Artifact must contain only report dependencies and redirect pages');
  const [rootPage, mapPage, notFound, report, reportJs, catalogText, blueText, notesText] = await Promise.all([
    readFile(path.join(output, 'index.html'), 'utf8'), readFile(path.join(output, 'city-viewer/index.html'), 'utf8'),
    readFile(path.join(output, '404.html'), 'utf8'), readFile(path.join(output, 'city-viewer/report.html'), 'utf8'),
    readFile(path.join(output, 'city-viewer/js/report.js'), 'utf8'), readFile(path.join(output, CATALOG_OUTPUT), 'utf8'),
    readFile(path.join(output, 'city-viewer/data/blue-dots-cities/city-manifest.json'), 'utf8'),
    readFile(path.join(output, 'config/release-notes.json'), 'utf8'),
  ]);
  assert.match(rootPage, /city-viewer\/report\.html/);
  assert(!rootPage.includes(EXTERNAL), 'Root URL should open the retained data report');
  assert(mapPage.includes(EXTERNAL) && notFound.includes(EXTERNAL), 'Legacy map and unknown routes must leave this site');
  const cta = [...report.matchAll(/<button\b[^>]*>/g)].map(match => match[0]).find(tag => tag.includes('id="external-streetview-button"'));
  assert(cta && cta.includes('type="button"') && cta.includes(`data-url="${EXTERNAL}"`), 'Report must include the external street-view button');
  assert(!reportJs.includes('loadCollection'), 'Report-only bundle must not load point shards');
  assert(!reportJs.includes('./?city='), 'Report-only page must not link back to the retired map');
  const catalog = validateArchiveReportCatalog(JSON.parse(catalogText)), blue = validateBlueCityManifest(JSON.parse(blueText)), notes = JSON.parse(notesText);
  assert(catalog.reportOnly && catalog.importSummary===undefined && catalog.collections.every(city=>!city.files), 'Report catalog must omit full source/point files');
  assert(blue.reportOnly === true && !blue.assets && blue.collections.every(city => !city.files), 'Blue-dot report must contain only city summaries');
  assert(notes.schemaVersion === 1 && notes.current && Array.isArray(notes.releases), 'Invalid release notes');
  return { verified: true, report: 'city-viewer/report.html', mapShards: 0, blueDotShards: 0, catalogRows: catalog.total, blueDotRows: blue.total, files: expected.length };
}

export async function buildReportPages({ root = ROOT, output = path.join(root, 'dist', 'report-pages'), commit = process.env.GITHUB_SHA || null } = {}) {
  root = await realpath(root);
  output = path.resolve(output);
  const dist = path.join(root, 'dist');
  await mkdir(dist, { recursive: true });
  assert.equal(await realpath(dist), dist, 'Refusing a symlinked dist directory');
  assert(isInside(dist, output), 'Report output must be a new child of dist');
  assert.equal(path.dirname(output), dist, 'Report output must be a direct child of dist');
  await mkdir(output); // Exclusive: never clear or overwrite prior build artifacts.
  for (const [source, destination] of ROUTE_FILES) {
    const from = path.resolve(root, source), to = path.join(output, ...destination.split('/'));
    assert(isInside(root, from), `Unsafe report source: ${source}`);
    const stat = await lstat(from);
    assert(stat.isFile() && !(await realpath(from) !== from), `Expected a regular source file: ${source}`);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(from, to);
  }
  const fullCatalog=JSON.parse(await readFile(path.join(root,'data/catalog.json'),'utf8'));
  const publication=JSON.parse(await readFile(path.join(root,'config/pages-publication.json'),'utf8'));
  const archiveReport=await buildArchiveReportCatalog(root,fullCatalog,publication.cities);
  await writeNew(path.join(output,CATALOG_OUTPUT),JSON.stringify(archiveReport,null,2)+'\n');
  const blueSummary = JSON.parse(await readFile(path.join(root, 'data/blue-dots-osm/city-county-summary.json'), 'utf8'));
  const blueReport = blueCityReportManifest(blueSummary);
  await writeNew(path.join(output, BLUE_REPORT_OUTPUT), JSON.stringify(blueReport, null, 2) + '\n');
  await writeNew(path.join(output, 'index.html'), ROOT_REDIRECT);
  await writeNew(path.join(output, 'city-viewer/index.html'), OUTBOUND_REDIRECT);
  await writeNew(path.join(output, '404.html'), OUTBOUND_REDIRECT);
  await writeNew(path.join(output, 'build.json'), JSON.stringify({ schemaVersion: 1, commit }, null, 2) + '\n');
  const result = await verifyReportPages(output);
  return { ...result, output };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log('Usage: node tools/build_report_pages.mjs [--output dist/pages]');
    else {
      let output = path.join(ROOT, 'dist', 'report-pages');
      for (let i = 0; i < args.length; i++) {
        assert.equal(args[i], '--output', 'Usage: node tools/build_report_pages.mjs [--output dist/pages]');
        assert(args[i + 1] && !args[i + 1].startsWith('--'), 'Missing --output path');
        output = path.resolve(args[++i]);
      }
      console.log(JSON.stringify(await buildReportPages({ output })));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
