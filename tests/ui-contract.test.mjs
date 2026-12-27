import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFile(path.join(root, file), 'utf8');

test('root route leads to the Baidu-only viewer', async () => {
  const html = await read('index.html');
  assert.match(html, /\.\/city-viewer\//);
  assert.doesNotMatch(html, /tencent|qqpano|qq\.com/i);
});

test('viewer exposes stable accessible controls and local privacy language', async () => {
  const html = await read('city-viewer/index.html');
  for (const id of ['source-state', 'province-filter', 'city-filter', 'county-filter', 'shard-filter', 'load-city', 'search-input', 'road-filter', 'date-filter', 'result-count', 'empty-state', 'record-list', 'record-rows', 'detail-panel', 'open-import', 'import-dialog', 'import-format', 'coordinate-system', 'import-file', 'import-text', 'confirm-baidu', 'confirm-import', 'import-message', 'import-summary', 'import-progress', 'clear-local', 'reload-data', 'export-data']) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`);
  }
  assert.match(html, /不会自动上传/);
  assert.match(html, /百度/);
  assert.match(html, /本地浏览器/);
  assert.match(html, /<label/);
  assert.match(html, /aria-live/);
  assert.doesNotMatch(html, /tencent|qqpano|qq\.com/i);
});

test('app uses metadata and isolated local storage APIs with bounded pagination', async () => {
  const app = await read('city-viewer/js/app.js');
  assert.match(app, /local-import-worker\.js/);
  const worker = await read('city-viewer/js/local-import-worker.js');
  assert.match(worker, /parseLocalImport/);
  assert.match(app, /importSummary/);
  const viewer = await read('city-viewer/index.html');
  assert.match(viewer, /id="catalog-summary"/);
  assert.match(app, /summary\.rawRecords/);
  assert.match(app, /日期未知/);
  assert.match(app, /extras\.pitch/);
  assert.match(app, /extras\.zoom/);
  assert.match(app, /extras\.links/);
  assert.match(app, /captureInfo\(row\)/);
  assert.match(app, /enrichCapturedRow\(row\)/);
  assert.match(app, /saveLocalRows\('local'/);
  assert.match(app, /loadLocalRows\('local'/);
  assert.match(app, /clearLocalRows\('local'/);
  assert.match(app, /const PAGE_SIZE = 50/);
  assert.match(app, /state\.visibleRows\.slice\(start, start \+ PAGE_SIZE\)/);
  assert.match(app, /window\.__BAIDU_WORKBENCH__/);
  assert.match(app, /getState: \(\) => Object\.freeze/);
  assert.match(app, /rows: state\.visibleRows\.length/);
  assert.match(app, /result\.rows/);
  // 重复导入必须如实报 0 新增，且不得重写存储或把全量重复当作新记录。
  assert.match(app, /const \{ merged, additions, localDuplicates \} = mergeLocalRows\(/);
  assert.match(app, /if \(additions\.length\) \{[\s\S]{0,200}saveLocalRows\('local', merged, \{ signal \}\)/);
  assert.match(app, /与本地已有数据重复/);
  assert.match(app, /catch \(error\) \{[\s\S]{0,160}operation\.signal\.aborted \|\| pendingImport\.dismissOnDone[\s\S]{0,80}setMessage\(error\?\.message/);
  assert.match(app, /baiduPanoramaUrl\(row\[0\]/);
  assert.match(app, /loadFeedback\.fail\(token, error\)/);
  assert.match(app, /collectionRequest/);
  assert.match(app, /load-city/);
  assert.match(app, /loadCollection\(collection,options\)/);
  assert.match(app, /syncCounties\(\)/);
  assert.match(app, /selectCountyFiles\(/);
});

test('map uses local Leaflet host dependency and public OSM, never requires tiles for table', async () => {
  const html = await read('city-viewer/index.html');
  const map = await read('city-viewer/js/map.js');
  assert.match(html, /\.\/vendor\/leaflet\/leaflet\.css/);
  assert.match(html, /\.\/vendor\/leaflet\/leaflet\.js/);
  assert.match(html, /leaflet\.js[\s\S]*type="module" src="\.\/js\/app\.js"/);
  assert.match(map, /openstreetmap\.org/);
  assert.match(map, /BD-09/);
  assert.doesNotMatch(map, /tencent|qq\.com/i);
  assert.match(map, /if\s*\(!globalThis\.L/);
  assert.match(map, /CANVAS_THRESHOLD/);
  assert.match(map, /GRID_SIZE/);
  assert.match(map, /bindMapInteractions/);
  assert.match(map, /convertCoordinate/);
});

test('report counts only the published catalog and uses child-path assets', async () => {
  const html = await read('city-viewer/report.html');
  const js = await read('city-viewer/js/report.js');
  assert.match(html, /\.\/css\/app\.css/);
  assert.match(html, /\.\/js\/report\.js/);
  assert.match(html, /id="report-total" data-ready="false"/);
  assert.match(js, /loadCatalog\(\)/);
  assert.match(js, /report-search/);
  assert.match(js, /rawRecords/);
  assert.match(js, /uniquePanoids/);
  assert.match(js, /exactDuplicates/);
  assert.doesNotMatch(js, /loadLocalRows|localStorage/i);
  assert.match(html, /尚无已发布点位/);
  assert.match(html, /id="report-total" data-ready="false"/);
  // The combined street + blue total is published once the blue city manifest is verified.
  assert.match(js, /total\.dataset\.ready\s*=\s*'true'/);
  assert.match(js, /已发布总点位/);
  assert.match(js, /小蓝点/);
});

test('responsive styles cover narrow devices without viewport-scaled type', async () => {
  const css = await read('city-viewer/css/theme.css');
  assert.match(css, /@media \(max-width: 390px\)/);
  assert.match(css, /@media \(max-width: 680px\)/);
  assert.doesNotMatch(css, /font-size:\s*[^;]*vw/i);
  assert.match(css, /min-width:\s*320px/);
});

test('support dialog thanks users, links the repository and shows the reward code', async () => {
  const html = await read('city-viewer/index.html');
  const app = await read('city-viewer/js/app.js');
  assert.match(html, /<dialog id="support-dialog" class="support-dialog" aria-labelledby="support-title"/);
  assert.match(html, /感谢支持/);
  assert.match(html, /href="https:\/\/github\.com\/cn171g11\/baidu-panorama-workbench" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /src="\.\/assets\/reward-qr\.png"/);
  assert.match(html, /alt="[^"]*赞赏[^"]*"/);
  assert.match(html, /class="button button-quiet" value="cancel">以后再说/);
  // 自动展示必须可用 localStorage 记忆，且不在无头/WebDriver 环境弹出（会拦截 CI 的真实鼠标点击）。
  assert.match(app, /SUPPORT_DIALOG_KEY = 'baidu-panorama-workbench:support-dialog:v1'/);
  assert.match(app, /navigator\.webdriver/);
  assert.match(app, /supportDialogDue\(\)/);
  assert.match(app, /dialog\.addEventListener\('close', rememberSupportDialog\)/);
  // 工具栏按钮与团队维护文案：按钮必须能重新打开弹窗，正文不再声称“个人独立维护”。
  assert.match(html, /id="open-support" type="button" aria-haspopup="dialog"/);
  assert.match(html, /支持项目/);
  assert.match(html, /合作团队共同维护/);
  assert.doesNotMatch(html, /个人独立维护|由个人独立维护/);
  assert.match(app, /function showSupportDialog\(\)/);
  assert.match(app, /\$\('open-support'\)\?\.addEventListener\('click'/);
  // 二维码必须随构建发布：图片从 city-viewer/assets 复制，且不能被隐私文件名规则拦下。
  const build = await read('tools/build_site.mjs');
  assert.match(build, /city-viewer\/assets\//);
  assert.match(build, /\\\.\(\?:png\|jpe\?g\|webp\|gif\|svg\)/i);
  const privateName = /(?:^|[._-])(?:agent|history|apikey|credentials?|secrets?|tokens?)(?:[._-]|$)|^\.env/i;
  assert.equal(privateName.test('reward-qr.png'), false, '赞赏二维码不得被隐私文件名规则排除');
  assert.doesNotMatch(html, /tencent|qqpano|qq\.com/i);
});

test('related external site dialog shows once and links safely', async () => {
  const html = await read('city-viewer/index.html');
  const app = await read('city-viewer/js/app.js');
  const css = await read('city-viewer/css/viewer.css');
  assert.match(html, /<dialog id="related-site-dialog" class="related-site-dialog" aria-labelledby="related-site-title" aria-describedby="related-site-description">/);
  assert.match(html, /id="open-related-site" href="https:\/\/cnexploring\.cn\/streetview\?mode=baidu" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /<form method="dialog" class="dialog-actions">[^\n]*留在本站/);
  assert.match(html, /href="https:\/\/cnexploring\.cn\/streetview\?mode=baidu" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /打开外部街景站点/);
  assert.match(app, /RELATED_SITE_DIALOG_KEY = 'baidu-panorama-workbench:related-site-dialog:v1'/);
  assert.match(app, /localStorage\.getItem\(RELATED_SITE_DIALOG_KEY\) !== 'shown'/);
  assert.match(app, /localStorage\.setItem\(RELATED_SITE_DIALOG_KEY, 'shown'\)/);
  assert.match(app, /dialog\.showModal\(\);\s*rememberRelatedSiteDialog\(\)/);
  assert.match(app, /initRelatedSiteDialog\(\);\s*initSupportDialog\(\);/);
  assert.match(app, /navigator\.webdriver/);
  assert.match(app, /function showRelatedSiteDialog\(\)/);
  assert.match(css, /\.related-site-dialog::backdrop/);
  assert.match(css, /@media\(max-width:680px\)/);
});
