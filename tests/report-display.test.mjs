import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryFor, countCategories } from '../city-viewer/js/classification.js';
import { aggregate, countFor, mergeBlueCities } from '../city-viewer/js/report.js';

test('classification prioritizes source type and explicit visibility evidence', () => {
  assert.equal(categoryFor(["id", 1, 2, "", "", null, false, true, "baidu", { sourceType: 'time-machine', isHidden: true }]), 'hidden');
  assert.equal(categoryFor(["id", 1, 2, "", "", null, false, true, "baidu", { sourceType: 'time-machine', isHidden: false }]), 'time-machine');
  assert.equal(categoryFor({ isHidden: true }), 'hidden'); assert.equal(categoryFor({ sourceType: 'unknown' }), 'unknown'); assert.equal(categoryFor({ timeline: [{ year: 2000 }] }), 'regular');
});
test('source labels and lookalike flags are not literal source markers', () => {
  for (const isHidden of [false, undefined, null, 1, 'true']) {
    assert.equal(categoryFor({sourceType:'hidden', isHidden, hasPano:true, Links:[], TimeLine:[]}), 'unknown');
  }
  assert.equal(categoryFor({id:'H', extras:{id:'other',isHidden:true, sourceType:'hidden'}}), 'unknown');
  assert.equal(categoryFor({id:'H', sourceType:'hidden', links:[{id:'other',isHidden:true}]}), 'unknown');
  assert.equal(categoryFor({isHidden:true, movementCount:5}), 'hidden');
});
test('countCategories returns displayCounts naming', () => { assert.deepEqual(countCategories([{ sourceType: 'hidden', isHidden:true }, { sourceType: 'time-machine' }, {}]), { regular: 1, hidden: 1, timeMachine: 1, unknown: 0, blue: 0, total: 3 }); });
test('report aggregates province totals and preserves display count categories', () => {
  const result = aggregate([{ id:'1', province:'A', name:'One', count:10, displayCounts:{ regular:4, hidden:3, timeMachine:2, unknown:1, total:10 } }, { id:'2', province:'A', name:'Two', count:5, displayCounts:{ regular:5, hidden:0, timeMachine:0, unknown:0, total:5 } }, { id:'3', province:'B', name:'Three', count:2 }]);
  assert.deepEqual(result.total, { regular:11, hidden:3, timeMachine:2, unknown:1, total:17 });
  assert.equal(result.provinces.find(item => item.name === 'A').cities.length, 2); assert.equal(countFor(result.provinces[1].cities[0].item).regular, 2);
});

test('report structure contains cards, collapsible groups, ratio bars, filter and sorting controls', async () => {
  const html = await (await import('node:fs/promises')).readFile(new URL('../city-viewer/report.html', import.meta.url), 'utf8');
  const css = await (await import('node:fs/promises')).readFile(new URL('../city-viewer/css/report.css', import.meta.url), 'utf8');
  const js = await (await import('node:fs/promises')).readFile(new URL('../city-viewer/js/report.js', import.meta.url), 'utf8');
  assert.match(html, /summary-cards/); assert.match(html, /province-groups/); assert.match(html, /report-hidden-only/); assert.match(html, /data-sort="timeMachine"/);
  assert.match(html, /id="overall-bar"><\/div>\s*<section class="report-controls"/);
  assert.doesNotMatch(html, /id="(?:report-coverage|report-time-summary|report-county-summary|blue-dot-osm|entry-audit)"|街景入口证据审查|每个主 ID 在统计中只计一类|县\/区边界来自 OpenStreetMap/);
  assert.match(css, /province-card/); assert.match(css, /ratio-bar/); assert.match(css, /details/);
  assert.match(html, /<button[^>]+id="external-streetview-button"[^>]+type="button"/);
  assert.match(html, /class="button button-primary report-external-cta"/);
  assert.match(html, /data-url="https:\/\/cnexploring\.cn\/streetview\?mode=baidu"/);
  assert.match(js, /window\.open\(externalStreetviewUrl,'_blank','noopener,noreferrer'\)/);
  assert.match(css, /\.topbar \.report-external-cta \{[^}]*min-height:44px/);
  assert.doesNotMatch(html, /href="\.\/"/);
});

test('blue city totals merge by normalized city and preserve blue-only groups',()=>{
 const g=aggregate([{id:'371600',name:'滨州市',province:'山东省',count:5,displayCounts:{regular:0,hidden:5,timeMachine:0,unknown:0,total:5}}]);
 mergeBlueCities(g,{total:7,collections:[{key:'a',province:'山东省',name:'滨州',count:3},{key:'b',province:'山东省',name:'德州',count:4}]});
 assert.deepEqual(g.total,{regular:0,hidden:5,timeMachine:0,unknown:0,total:12,blue:7});
 assert.equal(g.provinces[0].cities[0].counts.total,8);
 assert.equal(g.provinces[0].cities[1].item.blueOnly,true);
 assert.throws(()=>mergeBlueCities(aggregate([]),{total:2,collections:[{province:'X',name:'Y',count:1}]}),/合计/);
});

test('report requires its compact blue-dot city summary instead of silently displaying zero', async () => {
  const js = await (await import('node:fs/promises')).readFile(new URL('../city-viewer/js/report.js', import.meta.url), 'utf8');
  assert.match(js, /loadBlueCityManifest\(\)/);
  assert.doesNotMatch(js, /loadBlueCityManifest\(\)\.catch/);
  assert.match(js, /reportOnly\?null:await optionalManifest\('city-viewer\/data\/blue-dots\/parts-manifest\.json'\)/);
  assert.match(js, /归档街景 \$\{number\(catalog\.total\)\} 条/);
  assert.doesNotMatch(js, /streetview-audit|county-matched-manifest/);
});
