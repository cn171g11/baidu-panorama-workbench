import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('national Pages deployment overrides the action default ten-minute timeout', async () => {
  const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  const deploy = workflow.slice(workflow.indexOf('\n  deploy:'));
  const actionTimeout = Number(deploy.match(/\n\s+timeout:\s*(\d+)/)?.[1]);
  const jobMinutes = Number(deploy.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  assert.equal(actionTimeout, 600000, 'deploy-pages cannot exceed the documented 10-minute limit');
  assert(actionTimeout < jobMinutes * 60000, 'action timeout must fit within the deploy job');
  assert.match(deploy, /uses: actions\/deploy-pages@v4[\s\S]*with:[\s\S]*timeout:/);
});

test('a new snapshot cannot borrow an earlier minor release four-field receipt', async()=>{
  const {sourcePolicyForSnapshot,supplementaryRow}=await import('../tools/publish_pages.mjs');
  const idsSha256='a'.repeat(64),policy='sdata-four-field-2026-12-06',receipt={schemaVersion:1,state:'verified',policy,hiddenCount:1,idsSha256,cities:{'110000':{count:1,idsSha256}}};
  const previous={version:'1.16.0',hiddenPolicy:{policy,hiddenCount:1,idsSha256}};
  const check=(current,older,r=receipt)=>sourcePolicyForSnapshot({current:{version:current.version},releases:[current,...older]},r);
  assert.throws(()=>check({version:'1.17.0'},[previous]),/Missing.*policy/);
  const active={...previous,version:'1.17.0'};assert.equal(check(active,[previous]),receipt);
  assert.equal(check({version:'1.17.1'},[active,previous]),receipt);
  assert.throws(()=>check({version:'1.17.1',importCounts:{uniquePanoids:1}},[active,previous]),/Missing.*policy/);
  assert.throws(()=>check(active,[previous],{...receipt,idsSha256:'b'.repeat(64)}),/fingerprint/);
  const row=type=>['id',117,32,'','',null,false,true,'baidu',{sourceType:type,isHidden:type==='hidden',originalMetadataOnly:true,extra:{sourceBatch:'baidu-crawler-20261125',originalRecord:{panoId:'id',isHidden:type!=='hidden'}}}];
  for(const type of ['hidden','time-machine','unknown'])assert.equal(supplementaryRow(row(type),null,receipt),true,'Four-field decisions supersede legacy literal flags: '+type);
});

test('the data loader rejects every archive-only descriptor before fetching even a manifest', async t=>{
  const {ARCHIVE_ONLY_OVERSEAS_IDS}=await import('../city-viewer/js/archive-only-collections.js');
  const {loadCollection}=await import('../city-viewer/js/data-store.js');
  const request=t.mock.method(globalThis,'fetch',()=>{throw Error('Unreachable: no fetch permitted');});
  for(const id of ARCHIVE_ONLY_OVERSEAS_IDS){
    const descriptor={id,adcode:id,coordinateSystem:'BD-09',count:1,files:[`baidu/${id}/points-001.json`]};
    await assert.rejects(loadCollection(descriptor),/Archive-only collection/);
  }
  assert.equal(request.mock.callCount(),0);
});

test('checked-in Pages policy cannot serve conventional domestic batches or separate overseas collections', async () => {
  const readJson = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
  const [config, canonical, workflow, buildSite] = await Promise.all([
    readJson('../config/pages-publication.json'), readJson('../data/catalog.json'),
    readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8'), import('../tools/build_site.mjs'),
  ]);
  assert(buildSite.PUBLIC_MODULES.includes('streetview-audit.js'),'Public aggregate audit validator must be copied to Pages');
  assert(buildSite.PUBLIC_MODULES.includes('archive-only-collections.js'),'Viewer archive-only predicate must be copied to Pages');
  const cities = new Map(canonical.collections.map(city => [city.id, city]));
  assert.equal(config.domesticSupplementOnly, true);
  assert.equal(config.countyShards, true);
  assert.equal(config.countySelection, undefined);
  assert.equal(config.countyUnknownNearest, undefined);
  assert(!config.cities.includes('all'));
  assert(config.cities.includes('371600'), 'Existing Binzhou hidden coverage must remain selected');
  assert(config.cities.every(id => cities.has(id)));
  const {ARCHIVE_ONLY_OVERSEAS_IDS}=await import('../city-viewer/js/archive-only-collections.js');
  assert.equal(config.overseasSourceCities,undefined);
  for(const id of ARCHIVE_ONLY_OVERSEAS_IDS){
    assert(cities.has(id),`Archive source ${id} must remain locally cataloged`);
    assert(cities.get(id).files.every(file=>file.startsWith(`baidu/${id}/`)),`Local archive files for ${id} must be retained`);
    assert(!config.cities.includes(id),`Archive-only overseas source ${id} must not be selected for Pages`);
  }
  assert(!/browser_data_check\.mjs[^\n]*--city 191001/.test(workflow));
});
