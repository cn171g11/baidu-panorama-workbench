import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Pages deploys only the report artifact and does not run the retired viewer build', async () => {
  const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  const builder = await readFile(new URL('../tools/build_report_pages.mjs', import.meta.url), 'utf8');
  const report = await readFile(new URL('../city-viewer/report.html', import.meta.url), 'utf8');
  const notFound = await readFile(new URL('../404.html', import.meta.url), 'utf8');

  assert.match(workflow, /node tools\/build_report_pages\.mjs --output dist\/pages/);
  assert.match(workflow, /browser_report_check\.mjs --site-root dist\/pages --result-dir dist\/report-browser-check --browser \/usr\/bin\/google-chrome/);
  assert(workflow.indexOf('browser_report_check.mjs')>workflow.indexOf('build_report_pages.mjs')&&workflow.indexOf('browser_report_check.mjs')<workflow.indexOf('upload-pages-artifact'),'The runtime report check must run on the generated artifact before upload');
  assert.doesNotMatch(workflow, /npm run build:pages/);
  assert.doesNotMatch(workflow, /tools\/publish_pages\.mjs/);
  assert.match(workflow, /path: dist\/pages/);
  assert.match(builder, /BLUE_REPORT_OUTPUT/);
  assert.match(builder, /validateArchiveReportCatalog/);
  assert.match(builder, /OUTBOUND_REDIRECT/);
  assert.doesNotMatch(builder, /publishPages|publishTimeShard|publishBlueCities/);
  assert.match(report, /https:\/\/cnexploring\.cn\/streetview\?mode=baidu/);
  assert.match(notFound, /https:\/\/cnexploring\.cn\/streetview\?mode=baidu/);
});
