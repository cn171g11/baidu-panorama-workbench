import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {publishPages} from '../tools/publish_pages.mjs';
import {buildSite,PUBLIC_MODULES,PROJECT_ROOT} from '../tools/build_site.mjs';
import {convertCoordinate} from '../city-viewer/js/coordinates.js';
import {COUNTY_PARTITION,validateCountyCatalog} from '../city-viewer/js/county-data.js';
import {categoryFor} from '../city-viewer/js/classification.js';
import {newCaptureSummary,addCaptureSummary} from '../city-viewer/js/panoid-time.js';
import {ARCHIVE_ONLY_OVERSEAS_IDS} from '../city-viewer/js/archive-only-collections.js';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const selection={schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['371600','820000'],countyShards:true,hiddenOnly:true,hiddenOnlyCities:['371600','820000']};
const feature=(id,lo,hi,level)=>({type:'Feature',properties:{id,name:id,osmRelationId:id,adminLevel:level,adcode:id},geometry:{type:'Polygon',coordinates:[[[lo,36],[hi,36],[hi,38],[lo,38],[lo,36]]]}});
const row=(id,lng,sourceType,date='')=>[id,...convertCoordinate(lng,37,'WGS84','BD-09'),'fixture road',date,null,false,true,'baidu',{source:'baidu',sourceType,...(sourceType==='hidden'?{isHidden:true}:{}),extra:{keep:id}}];
async function fixture(t,{withNewCity=false}={}){
  const root=await mkdtemp(path.join(os.tmpdir(),'baidu-pages-archive-only-'));t.after(()=>rm(root,{recursive:true}));
  async function put(name,bytes){await mkdir(path.dirname(path.join(root,name)),{recursive:true});await writeFile(path.join(root,name),bytes);}
  await put('package.json',JSON.stringify({version:'1.0.0'}));
  for(const file of ['index.html','city-viewer/index.html','city-viewer/report.html','favicon.svg'])await put(file,'fixture');
  await put('city-viewer/css/app.css','body{}');
  for(const name of PUBLIC_MODULES)await put('city-viewer/js/'+name,'export {};');
  for(const file of ['leaflet.js','leaflet.css','LICENSE'])await put('city-viewer/vendor/leaflet/'+file,await readFile(path.join(PROJECT_ROOT,'city-viewer/vendor/leaflet',file)));
  const batches={
    '371600':[row('domestic-regular',116,'regular','2000-01-01'),row('domestic-unknown',116.1,'unknown'),row('09017800001408011004002175F',116.5,'hidden'),row('domestic-time',117,'time-machine','2025-01-01'),row('domestic-hidden-source',119.5,'hidden','2018-01-01')],
    '820000':[row('empty-domestic',116.2,'regular','2024-01-01')],
    ...(withNewCity?{'469001':[row('new-domestic-hidden',117,'hidden'),row('new-domestic-time',118,'time-machine'),row('new-domestic-regular',119,'regular')]}:{}),
    // Archive-only overseas collections remain locally cataloged but must never be published.
    '191001':[row('overseas-regular',116.7,'regular','2019-01-01'),row('overseas-hidden',116.8,'hidden')],
    '191002':[row('09017800001608211234567890A',117.2,'time-machine')]
  };
  const archives=new Map(),collections=[];
  for(const [id,rows] of Object.entries(batches)){
    const files=[];
    for(let i=0;i<rows.length;i+=2){const logical=`baidu/${id}/points-${String(i/2+1).padStart(3,'0')}.json`,bytes=JSON.stringify(rows.slice(i,i+2))+'\n';files.push(logical);archives.set(logical,bytes);await put('data/'+logical,bytes);}
    collections.push({id,adcode:id,name:id,province:({'371600':'山东省','820000':'澳门','469001':'海南省'})[id]||'克罗地亚',coordinateSystem:'BD-09',count:rows.length,bounds:[Math.min(...rows.map(r=>r[1])),Math.min(...rows.map(r=>r[2])),Math.max(...rows.map(r=>r[1])),Math.max(...rows.map(r=>r[2]))],shardMaxRows:2,files});
  }
  const total=collections.reduce((n,c)=>n+c.count,0);
  const archived=['191001','191002'];
  const members=[['shared.json','multi:371600,820000',3],['no-single-city.json',undefined,3],...(withNewCity?[['new.json','469001',3]]:[]),...archived.map(id=>[id+'.json',id,batches[id].length])];
  const files=members.map(([name,city,n])=>({name,city,bytes:n,sha256:hash(name),rawRecords:n,uniquePanoids:n,exactDuplicates:0,differingDuplicates:0}));
  const importSummary={schemaVersion:1,provider:'baidu',sourceFiles:files.length,rawRecords:total,uniquePanoids:total,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,files};
  const catalogBytes=JSON.stringify({schemaVersion:1,provider:'baidu',coordinateSystem:'BD-09',updatedAt:null,total,collections,importSummary});await put('data/catalog.json',catalogBytes);
  for(const id of ['371600','820000']){
    const geometry=JSON.stringify({type:'FeatureCollection',features:[feature(id==='371600'?'371602':'820001',116,120,6)]})+'\n',parent=JSON.stringify(feature(id,116,119,5))+'\n';
    await put(`config/osm-counties/${id}.geojson`,geometry);await put(`config/osm-counties/${id}.parent.geojson`,parent);
    await put(`config/osm-counties/${id}.json`,JSON.stringify({schemaVersion:1,source:'OpenStreetMap',license:'ODbL-1.0',cityId:id,coordinateSystem:'WGS84',timestamp:'2026-11-14T00:00:00Z',sha256:hash(geometry),bytes:Buffer.byteLength(geometry),parentUsable:true,parentBytes:Buffer.byteLength(parent),parentSha256:hash(parent)}));
  }
  return {root,archives,batches,catalogBytes};
}
async function readPublication(result){
  const data=path.join(result.output,'city-viewer/data');
  const catalog=JSON.parse(await readFile(path.join(data,'catalog.json'),'utf8')),manifest=JSON.parse(await readFile(path.join(data,'asset-manifest.json'),'utf8'));
  const rows=new Map();let plain=0,compressed=0;
  for(const [logical,asset]of Object.entries(manifest.assets)){
    const packed=await readFile(path.join(data,asset.url)),bytes=gunzipSync(packed),records=JSON.parse(bytes);
    assert.equal(hash(packed),asset.compressedSha256);assert.equal(packed.length,asset.compressedBytes);assert.equal(hash(bytes),asset.sha256);assert.equal(bytes.length,asset.bytes);assert.equal(records.length,asset.count);
    rows.set(logical,records);plain+=bytes.length;compressed+=packed.length;
  }
  assert.equal(result.rawDataBytes,plain);assert.equal(result.compressedDataBytes,compressed);
  return {data,catalog,manifest,rows};
}
function verifyAggregates(catalog,rows){
  const time=newCaptureSummary();let count=0;
  for(const city of catalog.collections){
    const records=city.files.flatMap(file=>rows.get(file)||[]),counts={regular:0,hidden:0,timeMachine:0,unknown:0,total:records.length},dates=newCaptureSummary();
    for(const r of records){const type=categoryFor(r);counts[type==='time-machine'?'timeMachine':type]++;addCaptureSummary(dates,r);addCaptureSummary(time,r);assert.equal(r[9].extra.keep,r[0]);}
    assert.deepEqual(city.displayCounts,counts);assert.deepEqual(city.captureSummary,dates);assert.equal(city.count,records.length);count+=records.length;
    if(city.partition===COUNTY_PARTITION)validateCountyCatalog(city);
  }
  assert.deepEqual(catalog.captureSummary,time);assert.equal(catalog.total,count);
}
function assertNoArchiveOnly(catalog,manifest){
  for(const city of catalog.collections)assert(!ARCHIVE_ONLY_OVERSEAS_IDS.has(city.id),`Archive-only collection published: ${city.id}`);
  for(const logical of Object.keys(manifest.assets))assert(!ARCHIVE_ONLY_OVERSEAS_IDS.has(logical.split('/')[1]),`Archive-only shard published: ${logical}`);
  for(const logical of Object.keys(manifest.sources??{}))assert(!ARCHIVE_ONLY_OVERSEAS_IDS.has(logical.split('/')[1]),`Archive-only source published: ${logical}`);
}
test('domestic Pages filters listed cities into county shards and never publishes archive-only overseas collections',async t=>{
  const f=await fixture(t),originalSelection=JSON.stringify(selection),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection});
  const {data,catalog,manifest,rows}=await readPublication(result);verifyAggregates(catalog,rows);assertNoArchiveOnly(catalog,manifest);
  assert.equal(catalog.total,2);
  const city=id=>catalog.collections.find(c=>c.id===id);
  assert.deepEqual(city('371600').partitionSummary,{matched:1,unmatched:1,ambiguous:0,nearest:0,total:2});
  assert.equal(city('820000').count,0);assert.deepEqual(city('820000').files,[]);assert.equal(city('820000').sourceFiles.length,1);
  assert.equal(city('191001'),undefined);assert.equal(city('191002'),undefined);
  for(const id of ARCHIVE_ONLY_OVERSEAS_IDS){
    assert.equal(catalog.publication.cityIds.includes(id),false);
    await assert.rejects(access(path.join(data,'baidu',id)));
  }
  assert.equal(catalog.publication.sourcePanoids,6);
  assert.equal(Object.keys(manifest.sources).length,4);
  assert.equal(await readFile(path.join(f.root,'data/catalog.json'),'utf8'),f.catalogBytes);
  assert.equal(JSON.stringify(selection),originalSelection);
  assert(!(await readdir(result.output)).some(name=>name.startsWith('filtered-')));
});
test('raw source projections keep multi-city and unscoped domestic members; audit stays canonical and aggregate only',async t=>{
  const f=await fixture(t),full=JSON.parse(f.catalogBytes),summary=structuredClone(full.importSummary);
  summary.files[0].exactDuplicates=1;summary.files[0].rawRecords++;summary.rawRecords++;summary.exactDuplicates++;
  summary.files[1].cities={'371600':2,'820000':1};summary.files[1].privateDetail='must stay private';
  summary.files[2].differingDuplicates=2;summary.files[2].rawRecords+=2;summary.rawRecords+=2;summary.differingDuplicates+=2;
  full.importSummary=summary;await writeFile(path.join(f.root,'data/catalog.json'),JSON.stringify(full));
  const source=path.join(f.root,'data/imports/source-summary.json');await mkdir(path.dirname(source),{recursive:true});await writeFile(source,JSON.stringify(summary));
  const group=rows=>({rows,files:0,bySource:{missing:rows},byCategory:{unknown:rows},byStatus:{unknown:rows},byBasis:{'insufficient-evidence':rows},sourceByStatus:{missing:{unknown:rows}}});
  const audit={schemaVersion:3,scope:'canonical-and-input-rows-separate',catalog:{...group(full.total),files:f.archives.size,collections:full.collections.length},uploads:{...group(0),timelineEmpty:0,timelineSingle:0,timelineMultiple:0,timelineMissing:0,movementZero:0,movementPositive:0,movementMissing:0,movementInvalid:0,metadataOnly:0}};
  const auditFile=path.join(f.root,'config/streetview-audit.json');await writeFile(auditFile,JSON.stringify(audit));
  const options={root:f.root,commit:'c'.repeat(40)},result=await buildSite(options),dir=path.join(result.output,'city-viewer/data');
  const cat=JSON.parse(await readFile(path.join(dir,'catalog.json'))),registry=JSON.parse(await readFile(path.join(dir,'imports/source-summary.json')));
  assert.equal(result.total,6);assert.equal(result.inputRecords,7);assert.equal(cat.importSummary.exactDuplicates,1);assert.equal(result.differingDuplicates,0);assert.equal(registry.uniquePanoids,6);
  assert.equal(registry.rawRecords,7);assert.equal(registry.sourceFiles,2);assert(!Object.hasOwn(cat.importSummary,'files'));
  assert.deepEqual(registry.files.map(f=>f.name),['shared.json','no-single-city.json']);assert(!JSON.stringify(registry).includes('privateDetail'));
  assert.deepEqual(JSON.parse(await readFile(path.join(result.output,'config/streetview-audit.json'))),audit);
  await writeFile(auditFile,JSON.stringify({...audit,rowIds:['secret']}));await assert.rejects(buildSite(options),/Unexpected public audit fields/);
  await writeFile(auditFile,JSON.stringify(audit));const mixed=structuredClone(summary);mixed.files[0].city='multi:371600,191001';await writeFile(source,JSON.stringify(mixed));await assert.rejects(buildSite(options),/separate domestic and overseas/);
  const unaccounted=structuredClone(summary);unaccounted.files[1].uniquePanoids--;unaccounted.files[1].rawRecords--;await writeFile(source,JSON.stringify(unaccounted));await assert.rejects(buildSite(options),/does not reconcile/);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'catalog.json'))),cat);
});
test('selecting an archive-only overseas collection fails closed before publishing',async t=>{
  const f=await fixture(t);
  const base={schemaVersion:1,provider:'baidu',mode:'pages-gzip',countyShards:true,hiddenOnly:true};
  await assert.rejects(()=>publishPages({root:f.root,commit:'c'.repeat(40),selection:{...base,cities:['371600','191001']}}),/Archive-only overseas collection selected|non-publishable Pages city: 191001/);
  await assert.rejects(()=>publishPages({root:f.root,commit:'c'.repeat(40),selection:{...base,cities:['191001']}}),/Archive-only overseas collection selected|non-publishable Pages city: 191001/);
  assert.equal(await readFile(path.join(f.root,'data/catalog.json'),'utf8'),f.catalogBytes);
});
test('domestic supplement policy publishes only domestic cities and keeps local archive intact',async t=>{
  const f=await fixture(t,{withNewCity:true});
  const imported=f.batches['469001'];
  imported[0][9].extra.vehicleId='010-5A';
  imported[1][9].extra.vehicleId='010-5B';
  imported[2][9].extra.vehicleId='010-5C';
  for(let i=0;i<imported.length;i+=2){
    const logical=`baidu/469001/points-${String(i/2+1).padStart(3,'0')}.json`,raw=JSON.stringify(imported.slice(i,i+2))+'\n';
    f.archives.set(logical,raw);await writeFile(path.join(f.root,'data',logical),raw);
  }
  const productionPolicy={schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['371600','820000','469001'],countyShards:true,domesticSupplementOnly:true};
  const result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:productionPolicy});
  const {data,catalog,manifest,rows}=await readPublication(result);verifyAggregates(catalog,rows);assertNoArchiveOnly(catalog,manifest);
  const national=JSON.parse(await readFile(path.join(data,'national-catalog.json'),'utf8'));
  assert.equal(national.total,9);assert.equal(national.total,national.publication.sourcePanoids);
  assert.equal(national.total,national.collections.reduce((n,c)=>n+c.count,0));assert.equal(national.publication.hostedPanoids,catalog.total);
  assert.deepEqual(national.collections.map(c=>c.id),catalog.collections.map(c=>c.id));
  assert.equal(national.collections.some(c=>ARCHIVE_ONLY_OVERSEAS_IDS.has(c.id)),false);
  const byId=id=>catalog.collections.find(c=>c.id===id);
  assert.equal(byId('191001'),undefined);
  assert.equal(byId('371600').partition,COUNTY_PARTITION);assert.equal(byId('371600').count,3);
  assert.equal(byId('820000').count,0);
  const flat=byId('469001');assert.equal(flat.partition,undefined);assert.equal(flat.count,2);
  assert.deepEqual(rows.get(flat.files[0]).map(r=>r[9].extra.vehicleId),['010-5A','010-5B']);
  for(const city of catalog.collections){
    assert.equal(city.displayCounts.regular,0);assert.equal(city.displayCounts.unknown,0);
    for(const file of city.files)assert.equal(manifest.assets[file].selection,'hidden-time-machine-and-batch-unknown');
  }
  assert.deepEqual([...catalog.importSummary.domesticSupplementCities].sort(),['371600','469001','820000']);
  for(const [logical,raw] of f.archives)assert.equal(await readFile(path.join(f.root,'data',logical),'utf8'),raw);
  assert.equal(await readFile(path.join(f.root,'data/catalog.json'),'utf8'),f.catalogBytes);
  await mkdir(path.join(f.root,'config/osm-counties'),{recursive:true});
  await writeFile(path.join(f.root,'config/osm-counties/469001.parent.geojson'),'{}');
  await assert.rejects(publishPages({root:f.root,commit:'c'.repeat(40),selection:productionPolicy}),/469001\.json/);
  assert.deepEqual((await readPublication(result)).catalog,catalog,'Partial snapshot must not replace the previous validated artifact');
});
test('legacy hiddenOnly without a list filters all domestic cities and excludes archive-only collections',async t=>{
  const f=await fixture(t),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['all'],hiddenOnly:true,countyShards:false}});
  const {catalog,manifest,rows}=await readPublication(result);verifyAggregates(catalog,rows);assertNoArchiveOnly(catalog,manifest);assert.equal(catalog.total,2);assert.equal(catalog.importSummary.selection,'hidden-only');
  const domestic=catalog.collections.find(c=>c.id==='371600');assert.deepEqual(domestic.files,['baidu/371600/points-001.json']);assert.equal(domestic.sourceFiles.length,3);
  assert([...rows.values()].flat().every(r=>categoryFor(r)==='hidden'));
  assert.deepEqual(rows.get(domestic.files[0]).map(r=>r[0]),['09017800001408011004002175F','domestic-hidden-source']);
  assert.deepEqual(manifest.assets[domestic.files[0]].sourcePaths,domestic.sourceFiles.map(source=>source.path));
  for(const city of catalog.collections){assert.equal(city.files.length,Math.ceil(city.count/city.shardMaxRows));for(const [i,file]of city.files.entries())assert.equal(file,`baidu/${city.id}/points-${String(i+1).padStart(3,'0')}.json`);}
});
test('filtered regular outputs split at declared shardMaxRows while retaining all source descriptors',async t=>{
  const f=await fixture(t),input=f.batches['371600'];Object.assign(input[1][9],{sourceType:'hidden',isHidden:true});
  for(let i=0;i<input.length;i+=2)await writeFile(path.join(f.root,'data/baidu/371600',`points-${String(i/2+1).padStart(3,'0')}.json`),JSON.stringify(input.slice(i,i+2))+'\n');
  const result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['371600'],hiddenOnly:true}});
  const {catalog,rows}=await readPublication(result);verifyAggregates(catalog,rows);assert.equal(catalog.total,3);assert.deepEqual(catalog.collections[0].files,['baidu/371600/points-001.json','baidu/371600/points-002.json']);assert.deepEqual([...rows.values()].map(part=>part.length),[2,1]);assert.equal(catalog.collections[0].sourceFiles.length,3);
});
test('cities all with an explicit hiddenOnlyCities list retains hidden-only semantics without overseas rows',async t=>{
  const f=await fixture(t),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{...selection,cities:['all']}});const {catalog,manifest,rows}=await readPublication(result);verifyAggregates(catalog,rows);assertNoArchiveOnly(catalog,manifest);assert.equal(catalog.total,2);assert.equal(catalog.importSummary.selection,'hidden-only');
});
test('countyShards with hiddenOnly false still partitions all selected rows',async t=>{
  const f=await fixture(t),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['371600'],countyShards:true,hiddenOnly:false}});
  const {catalog,rows}=await readPublication(result);verifyAggregates(catalog,rows);assert.equal(catalog.total,5);assert.equal(catalog.collections[0].partition,COUNTY_PARTITION);assert.equal(catalog.publication.county.regularPanoids,0);
});
test('an empty hiddenOnlyCities list filters no rows and requires no overseas county snapshot',async t=>{
  const f=await fixture(t),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{...selection,hiddenOnlyCities:[]}});
  const {catalog,manifest,rows}=await readPublication(result);verifyAggregates(catalog,rows);assertNoArchiveOnly(catalog,manifest);assert.equal(catalog.total,6);assert.equal(catalog.publication.county.partitionedCities,0);assert.equal(catalog.publication.county.regularPanoids,6);assert.deepEqual(catalog.importSummary.files.map(f=>f.name),['shared.json','no-single-city.json']);assert.equal(catalog.importSummary.sourceFiles,2);assert.equal(catalog.importSummary.rawRecords,6);
});
test('legacy hiddenOnly without a list retains county partitioning for selected domestic cities',async t=>{
  const f=await fixture(t),result=await publishPages({root:f.root,commit:'c'.repeat(40),selection:{schemaVersion:1,provider:'baidu',mode:'pages-gzip',cities:['371600'],countyShards:true,hiddenOnly:true}});
  const {catalog,rows}=await readPublication(result);verifyAggregates(catalog,rows);assert.equal(catalog.total,2);assert.equal(catalog.collections[0].partition,COUNTY_PARTITION);assert.equal(catalog.collections[0].sourceFiles.length,3);
});
test('invalid mixed settings fail before staging or reading source catalog',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'baidu-pages-invalid-'));t.after(()=>rm(root,{recursive:true}));
  const bad=[
    [{hiddenOnly:'true'},/hiddenOnly must be a boolean/],[{countyShards:1},/countyShards must be a boolean/],
    [{hiddenOnlyCities:'371600'},/array of six-digit/],[{hiddenOnlyCities:[371600]},/array of six-digit/],
    [{hiddenOnlyCities:['371600','371600']},/Repeated city ID in hiddenOnlyCities/],
    [{hiddenOnlyCities:['540100']},/must be selected/],[{hiddenOnly:false},/requires hiddenOnly/],
    [{maxPublishedBytes:0},/byte limit/],[{maxPublishedBytes:1000000001},/byte limit/]
  ];
  for(const [patch,error]of bad)await assert.rejects(()=>publishPages({root,selection:{...selection,...patch}}),error);
  assert.deepEqual(await readdir(root),[]);
  await mkdir(path.join(root,'data'));await writeFile(path.join(root,'data/catalog.json'),JSON.stringify({collections:[]}));
  await assert.rejects(()=>publishPages({root,selection:{...selection,cities:['all'],hiddenOnlyCities:['999999']}}),/Unknown hiddenOnlyCities/);
  assert.deepEqual(await readdir(root),['data']);
});
