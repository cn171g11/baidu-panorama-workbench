import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildReportPages, verifyReportPages } from '../tools/build_report_pages.mjs';

test('report-only Pages artifact keeps report, removes map data, and redirects retired routes', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'report-pages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (rel, text) => {
    const file = path.join(root, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const projectFiles = [
    'city-viewer/report.html','city-viewer/css/app.css','city-viewer/css/theme.css','city-viewer/css/report.css',
    'city-viewer/js/report.js','city-viewer/js/data-store.js','city-viewer/js/blue-city-data.js','city-viewer/js/county-data.js',
    'city-viewer/js/transfer.js','city-viewer/js/metadata.js','city-viewer/js/coordinates.js','city-viewer/js/panoid-time.js',
    'city-viewer/js/archive-only-collections.js','city-viewer/js/local-row-storage.js','favicon.svg',
  ];
  for (const rel of projectFiles) {
    const content = rel === 'city-viewer/report.html' ? await readFile(new URL('../' + rel, import.meta.url), 'utf8') : 'fixture';
    await put(rel, content);
  }
  const rows=[
    ['hidden',1,1,'','',null,false,true,'baidu',{sourceType:'hidden',isHidden:true}],
    ['regular',2,2,'','',null,false,true,'baidu',{sourceType:'regular'}],
    ['unknown',3,3,'','',null,false,true,'baidu',{sourceType:'unknown',isHidden:false}],
    ['time-machine',4,4,'','',null,false,true,'baidu',{sourceType:'time-machine',isHidden:false}],
  ];
  for (const row of rows) if (!row[9].extra) row[9].extra={originalRecord:{panoid:row[0],lng:row[1],lat:row[2]}};
  await put('data/baidu/110000/points-001.json',JSON.stringify(rows));
  await put('data/catalog.json', JSON.stringify({ schemaVersion: 1, provider: 'baidu', coordinateSystem:'BD-09', updatedAt:null, importSummary:{rawRecords:4,uniquePanoids:4,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,sourceFiles:1,files:[]}, total: 4, collections: [{ id:'110000',adcode:'110000',name:'甲市',province:'甲省',coordinateSystem:'BD-09',count:4,bounds:[1,1,4,4],files:['baidu/110000/points-001.json'] }] }));
  await put('config/pages-publication.json',JSON.stringify({schemaVersion:1,provider:'baidu',mode:'pages-gzip',domesticSupplementOnly:true,cities:['110000']}));
  await put('data/blue-dots-osm/city-county-summary.json', JSON.stringify({ schemaVersion: 1, source: 'blue dots merged into street-view counts', coordinateSystem: 'BD09LL', stats: { verified: 4, nearest: 0, unclassified: 2, total: 6 }, rows: [{ province: 'P', city: 'C', total: 4 }] }));
  await put('config/release-notes.json', JSON.stringify({ schemaVersion: 1, current: { version: '1.0.0' }, releases: [] }));
  await mkdir(path.join(root, 'dist'));
  const output = path.join(root, 'dist', 'pages');
  const result = await buildReportPages({ root, output, commit: 'a'.repeat(40) });
  assert.equal(result.verified, true);
  assert.equal(result.mapShards, 0);
  assert.equal(result.blueDotShards, 0);
  assert.equal(result.catalogRows, 4);
  assert.equal(result.blueDotRows, 6);
  assert.equal((await verifyReportPages(output)).verified, true);
  const compact=JSON.parse(await readFile(path.join(output,'city-viewer/data/catalog.json'),'utf8'));
  assert.equal(compact.reportOnly,true);assert.equal(compact.importSummary,undefined);assert.deepEqual(compact.collections[0].displayCounts,{regular:1,hidden:1,timeMachine:1,unknown:1,total:4});assert.equal(compact.collections[0].files,undefined);
  const rootHtml = await readFile(path.join(output, 'index.html'), 'utf8');
  const reportHtml = await readFile(path.join(output, 'city-viewer/report.html'), 'utf8');
  const mapHtml = await readFile(path.join(output, 'city-viewer/index.html'), 'utf8');
  const notFoundHtml = await readFile(path.join(output, '404.html'), 'utf8');
  assert.match(rootHtml, /city-viewer\/report\.html/);
  assert.match(reportHtml, /<button[^>]+id="external-streetview-button"[^>]+type="button"[^>]+data-url="https:\/\/cnexploring\.cn\/streetview\?mode=baidu"/);
  assert.match(reportHtml, /class="button button-primary report-external-cta"/);
  for (const html of [mapHtml, notFoundHtml]) assert.match(html, /https:\/\/cnexploring\.cn\/streetview\?mode=baidu/);
  await writeFile(path.join(output, 'city-viewer/report.html'), reportHtml.replace('<button class="button button-primary report-external-cta"', '<a class="button button-primary report-external-cta"'));
  await assert.rejects(verifyReportPages(output), /external street-view button/);
  await assert.rejects(buildReportPages({ root, output, commit: 'b'.repeat(40) }));
});
