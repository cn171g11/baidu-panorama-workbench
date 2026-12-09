#!/usr/bin/env node
import { readFile, mkdir, writeFile, rename, lstat, realpath, access, rm, readdir, copyFile, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { overlapReview, isOverlapReview, verifyOverlapCity } from './supp23_manual_review.mjs';
import { publishBlueCities } from './blue-dots/city-publication.mjs';
import { reuseBlueCitySnapshot } from './blue_city_snapshot_cache.mjs';
import { publishProvinceTransfer } from './blue-dots/province-transfer.mjs';
import { buildSite, PROJECT_ROOT, sourceMembership } from './build_site.mjs';
import { publishTimeShard } from './publish_time_shard.mjs';
import { publishCountyCity } from './counties/publish.mjs';
import { loadVerifiedParentComponent } from './counties/verified-parent-component.mjs';
import { COUNTY_PARTITION, validateCountyCatalog } from '../city-viewer/js/county-data.js';
import {newCaptureSummary,PANOID_TIME_ENCODING} from '../city-viewer/js/panoid-time.js';
import {categoryFor} from '../city-viewer/js/classification.js';
import {embeddedSourceIsHidden} from '../city-viewer/js/hidden-flag.js';
import { isArchiveOnlyCollection, ARCHIVE_ONLY_OVERSEAS_IDS } from '../city-viewer/js/archive-only-collections.js';
import { verifyHiddenCitySet } from './verified_source_hidden.mjs';
import { verifyFourFieldCitySet } from './verified_hidden_four_field.mjs';
import { validateRows } from '../city-viewer/js/metadata.js';
import { streamRows, fileFingerprint } from './stream_rows.mjs';

// publishTimeShard handles time derivation, not row selection. Stream filtered
// rows into contiguous bounded output parts without changing canonical sources.
async function publishFilteredTimeShards({root,city,sourceFiles,publicData,rowFilter,workFile}) {
  const published=[],maxRows=city.shardMaxRows??180000;let handle=null,count=0,batch='';
  async function finish(){
    await handle.writeFile(batch+'\n]\n');await handle.close();handle=null;batch='';
    const logical=`baidu/${city.id}/points-${String(published.length+1).padStart(3,'0')}.json`;
    const shard=await publishTimeShard({source:workFile,destination:path.join(publicData,logical+'.gz'),verified:{...await fileFingerprint(workFile),count}});
    published.push({logical,...shard});await rm(workFile,{force:false});count=0;
  }
  try {
    for(const verified of sourceFiles){
      const hash=createHash('sha256');let bytes=0,sourceCount=0;
      for await(const {row:input} of streamRows(path.join(root,'data',verified.path),{onChunk(chunk){bytes+=chunk.length;hash.update(chunk);}})) {
        const row=validateRows([input])[0];sourceCount++;if(!rowFilter(row))continue;
        if(!handle){handle=await open(workFile,'wx');await handle.writeFile('[\n');}
        batch+=(count++?',\n':'')+JSON.stringify(row);
        if(batch.length>=64*1024){await handle.writeFile(batch);batch='';}
        if(count===maxRows)await finish();
      }
      if(bytes!==verified.bytes||hash.digest('hex')!==verified.sha256||(verified.count!==undefined&&sourceCount!==verified.count))throw Error('Source changed during filtered publication: '+verified.path);
    }
    if(handle)await finish();
    return published;
  } finally {
    if(handle)await handle.close();
    await rm(workFile,{force:true});
  }
}

function sum(items, key) { return items.reduce((total, item) => total + (Number(item && item[key]) || 0), 0); }
function mergeBounds(a,b) {
  if(!a)return b;
  if(!b)return a;
  return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
}
// Never turn city membership, an archive name or a human-readable tag into a regular-row allowlist.
const METADATA_ONLY_SOURCE_BATCH='baidu-crawler-20261125';
const REVIEW_RECEIPT='reviews/supp23-hidden-overlap.json';
const CITY_ID=/^\d{6}$/;
const TUMUSHUKE='659003';

async function readConfigJSON(root, relative, optional=false) {
  const file=path.join(root,'config',relative);
  let info;
  try { info=await lstat(file); } catch(error) { if(optional&&error.code==='ENOENT')return undefined; throw error; }
  if(!info.isFile()||await realpath(file)!==file)throw Error('Unsafe classification configuration: '+relative);
  return JSON.parse(await readFile(file,'utf8'));
}

export async function readRegularOverrides(root,{optional=false}={}) {
  const manifest=await readConfigJSON(root,'classification-overrides.json',optional);
  const overrides=new Map();
  if(manifest===undefined)return overrides; // isolated fixtures without any override policy
  if(manifest?.schemaVersion!==1||manifest.provider!=='baidu'||!Array.isArray(manifest.overrides)||manifest.reviewReceipt!==REVIEW_RECEIPT)throw Error('Invalid classification override manifest');
  const add=item=>{if(overrides.has(item.city))throw Error('Repeated classification override city: '+item.city);overrides.set(item.city,item);};
  for(const item of manifest.overrides){
    if(item?.city!==TUMUSHUKE||item.kind!=='regular'||item.sourceBatch!==overlapReview.sourceBatch||item.reviewedAt!=='2026-11-25'||typeof item.reviewReason!=='string'||!item.reviewReason.trim()||item.count!==11796)throw Error('Invalid legacy classification override');
    add(item);
  }
  if(!overrides.has(TUMUSHUKE))throw Error('Missing Tumushuke classification override');
  // Read the selected root, not a fallback receipt from another checkout. The row verifier uses
  // the embedded receipt, so both policies must identify exactly the same decision and cities.
  const receipt=await readConfigJSON(root,manifest.reviewReceipt);
  if(!isDeepStrictEqual(receipt,overlapReview)||Object.keys(receipt.cities).length!==20)throw Error('Unexpected classification review receipt');
  let total=0;
  for(const [city,{count,idsSha256}] of Object.entries(receipt.cities)){
    if(!CITY_ID.test(city)||!Number.isSafeInteger(count)||count<1||count>32156||!/^[a-f0-9]{64}$/.test(idsSha256))throw Error('Invalid classification receipt city: '+city);
    add({city,count,reviewId:receipt.reviewId});total+=count;
  }
  if(total!==receipt.total)throw Error('Classification receipt totals do not reconcile');
  return overrides;
}

const SOURCE_HIDDEN_POLICY='source-isHidden-boolean-v1';
const FOUR_FIELD_HIDDEN_POLICY='sdata-four-field-2026-12-06';
const ARCHIVE_ONLY_PATH_PREFIXES=[...ARCHIVE_ONLY_OVERSEAS_IDS].map(id=>`baidu/${id}/`);
// A code-only patch may inherit its own minor release's policy (e.g. 1.11.1).
// A new minor/major or a new import cannot borrow a historical release's receipt.
export function snapshotPolicyDeclaration(notes) {
  const current=notes?.releases?.[0], version=notes?.current?.version;
  if (!current) return undefined;
  if (current.version!==version) throw Error('Source hidden policy and snapshot version disagree');
  const series=version.slice(0,version.lastIndexOf('.')+1);
  return (Object.hasOwn(current,'hiddenPolicy') || current.importCounts?.uniquePanoids>0 ? current : notes.releases.find(r=>r.version.startsWith(series)&&Object.hasOwn(r,'hiddenPolicy')))?.hiddenPolicy;
}
export function sourcePolicyForSnapshot(notes,receipt){
  const policy=snapshotPolicyDeclaration(notes);
  const version=notes?.current?.version;
  const [major,minor]=String(version??'').split('.').map(Number);
  const needsPolicy=major>1||major===1&&minor>=11;
  if(!policy){
    if(needsPolicy)throw Error('Missing source hidden policy declaration for '+version);
    return null;
  }
  if(!needsPolicy)throw Error('Source hidden policy and snapshot version disagree');
  // The four-field audit supersedes the archived boolean label.
  if(policy?.policy===FOUR_FIELD_HIDDEN_POLICY){
    if(receipt?.policy!==policy.policy||receipt?.state!=='verified'||receipt.schemaVersion!==1)throw Error('Unknown or unverified four-field hidden policy');
    if(!Number.isSafeInteger(policy.hiddenCount)||policy.hiddenCount<0||policy.hiddenCount!==receipt.hiddenCount)throw Error('Four-field hidden policy count mismatch');
    if(!/^[a-f0-9]{64}$/.test(policy.idsSha256??'')||policy.idsSha256!==receipt.idsSha256)throw Error('Four-field hidden policy fingerprint mismatch');
    const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
    if(!object(receipt.cities))throw Error('Incomplete four-field hidden receipt');
    let count=0;
    for(const [city,v] of Object.entries(receipt.cities)){
      // A collection may legitimately confirm zero hidden rows (for example the merged overseas
      // group); the total is still checked against hiddenCount below.
      if(!CITY_ID.test(city)||!Number.isSafeInteger(v?.count)||v.count<0||!/^[a-f0-9]{64}$/.test(v.idsSha256))throw Error('Invalid four-field hidden city receipt: '+city);
      count+=v.count;
    }
    if(count!==receipt.hiddenCount)throw Error('Four-field hidden receipt city counts differ from total');
    return receipt;
  }
  if(!policy||policy.policy!==SOURCE_HIDDEN_POLICY||receipt?.policy!==policy.policy||receipt?.state!=='verified'||receipt.schemaVersion!==1)throw Error('Unknown or unverified source hidden policy');
  if(!Number.isSafeInteger(policy.hiddenCount)||policy.hiddenCount<0||policy.hiddenCount!==receipt.hiddenCount)throw Error('Source hidden policy count mismatch');
  if (policy.idsSha256 !== undefined && (!/^[a-f0-9]{64}$/.test(policy.idsSha256) || policy.idsSha256 !== receipt.idsSha256)) {
    throw Error('Source hidden policy fingerprint mismatch');
  }
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  if(!object(receipt.cities)||!object(receipt.crawlerHiddenCounts)||!object(receipt.retainedUnknownIds))throw Error('Incomplete source hidden receipt');
  let count=0;
  for(const [city,v] of Object.entries(receipt.cities)){
    if(!CITY_ID.test(city)||!Number.isSafeInteger(v?.count)||v.count<1||!/^[a-f0-9]{64}$/.test(v.idsSha256))throw Error('Invalid source hidden city receipt: '+city);
    count+=v.count;
  }
  if(count!==receipt.hiddenCount)throw Error('Source hidden receipt city counts differ from total');
  for(const [city,n] of Object.entries(receipt.crawlerHiddenCounts))if(!CITY_ID.test(city)||!Number.isSafeInteger(n)||n<1||n>(receipt.cities[city]?.count??0))throw Error('Invalid crawler hidden count: '+city);
  // Full reconciliation found zero previously published IDs demoted to unknown. No generic override.
  if(Object.keys(receipt.retainedUnknownIds).length)throw Error('Unexpected retained unknown IDs');
  return receipt;
}
export function crawlerAdditions(notes,policy){
  const release=notes.releases.find(r=>r.version==='1.10.0'), counts=new Map();
  if(!Array.isArray(release?.cityAdditions)||!Number.isSafeInteger(release.importCounts?.uniquePanoids))throw Error('Missing 11.25 primary counts');
  for(const {id,added} of release.cityAdditions){
    if(!CITY_ID.test(id)||!Number.isSafeInteger(added)||added<0||counts.has(id))throw Error('Invalid crawler city addition: '+id);
    counts.set(id,added);
  }
  if([...counts.values()].reduce((a,b)=>a+b,0)!==release.importCounts.uniquePanoids)throw Error('Crawler addition totals differ');
  for(const [id,n] of Object.entries(policy.crawlerHiddenCounts))if(n>(counts.get(id)??0))throw Error('Crawler hidden exceeds city additions: '+id);
  return counts;
}
export function supplementaryRow(row,override,policy=null) {
  const category=categoryFor(row), m=row?.[9], x=m?.extra;
  const batch=x?.sourceBatch??m?.sourceBatch;
  const metadataOnly=m?.originalMetadataOnly===true||x?.originalMetadataOnly===true;
  if(batch===METADATA_ONLY_SOURCE_BATCH){
    if(!metadataOnly)return false;
    if(policy?.policy===FOUR_FIELD_HIDDEN_POLICY){
      if(category==='hidden')return m?.sourceType==='hidden'&&m?.isHidden===true;
      return category==='time-machine'||(category==='unknown'&&m?.sourceType==='unknown'&&m?.isHidden!==true);
    }
    const marked=!!policy && embeddedSourceIsHidden(row);
    return marked ? category==='hidden'&&m?.sourceType==='hidden'&&m?.isHidden===true : category==='unknown'&&m?.sourceType==='unknown'&&m?.isHidden!==true;
  }
  if(category==='hidden')return !policy || m?.sourceType==='hidden'&&m.isHidden===true;
  if(category==='time-machine')return true;
  if(category!=='regular'||metadataOnly||!override)return false;
  if(override.reviewId===overlapReview.reviewId)return isOverlapReview(row,override.city);
  return override.city===TUMUSHUKE&&m?.sourceType==='regular'&&!Object.hasOwn(m,'isHidden')&&x?.sourceBatch===override.sourceBatch&&x.sourceZipSha256===overlapReview.sourceZipSha256&&
    x.classificationBasis==='user-confirmed-regular'&&x.classificationReviewedAt===override.reviewedAt&&x.manualReview?.scope!==overlapReview.reviewId;
}
// Count only admitted regular primary rows. Called for a single city across all its shards.
export function reviewedRegularGate(override) {
  const ids=override.reviewId===overlapReview.reviewId?[]:null;
  let count=0;
  return {
    observe(row){
      if(categoryFor(row)!=='regular')return;
      if(++count>override.count)throw Error('Too many reviewed regular rows: '+override.city);
      if(ids)ids.push(row[0]);
    },
    finish(){
      if(ids)verifyOverlapCity(override.city,ids);
      else if(count!==override.count)throw Error('Classification override count mismatch for '+override.city);
    }
  };
}
async function hasCountySnapshot(root,id){
  const folder=path.join(root,'config/osm-counties');
  // Only a wholly absent snapshot may fall back to flat shards. A partial,
  // unreadable or unsafe configured snapshot must still fail integrity checks.
  const candidates=['.json','.geojson','.parent.geojson'].map(suffix=>path.join(folder,id+suffix));
  if(id==='810000') candidates.push(path.join(root,'config/reviews/hk-parent-component.json'));
  for(const file of candidates){
    try{await lstat(file);return true;}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return false;
}
async function cleanupPublication(dist,directory){
  const rel=path.relative(dist,directory);
  if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!/^pages-publication-(?:backup-)?[0-9a-f-]+$/.test(rel))throw Error('Unsafe publication cleanup target');
  try{const info=await lstat(directory);if(info.isSymbolicLink()||!info.isDirectory()||await realpath(directory)!==directory)throw Error('Unsafe publication cleanup directory');}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  await rm(directory,{recursive:true,force:false});
}

export async function publishPages({root=PROJECT_ROOT,output='dist/pages',commit=process.env.GITHUB_SHA||null,selection,blueCityCache}={}) {
  root=path.resolve(root);
  const config=selection||JSON.parse(await readFile(path.join(root,'config/pages-publication.json'),'utf8'));
  if(config.schemaVersion!==1||config.provider!=='baidu'||config.mode!=='pages-gzip')throw Error('Invalid Baidu Pages publication configuration');
  if(!Array.isArray(config.cities)||!config.cities.length)throw Error('Select at least one city or use ["all"] for the entire corpus');
  if(new Set(config.cities).size!==config.cities.length)throw Error('Repeated city ID in Pages publication');
  const all=config.cities.length===1&&config.cities[0]==='all';
  if(!all&&config.cities.some(city=>typeof city!=='string'||!CITY_ID.test(city)))throw Error('Pages city IDs must be six-digit strings');
  for(const key of ['hiddenOnly','countyShards','domesticSupplementOnly'])if(config[key]!==undefined&&typeof config[key]!=='boolean')throw Error(key+' must be a boolean');
  const countySelection=config.countySelection??'supplementary';
  if(!['supplementary','all'].includes(countySelection))throw Error('countySelection must be supplementary or all');
  if(countySelection==='all'&&config.countyShards!==true)throw Error('countySelection=all requires countyShards');
  if(config.countyUnknownNearest!==undefined&&typeof config.countyUnknownNearest!=='boolean')throw Error('countyUnknownNearest must be a boolean');
  if(config.countyUnknownNearest===true&&config.countyShards!==true)throw Error('countyUnknownNearest requires countyShards');
  const allCountyRows=countySelection==='all';
  const supplementOnly=config.domesticSupplementOnly===true;
  if(config.overseasSourceCities!==undefined)throw Error('Archive-only overseas sources cannot be enabled for Pages publication.');
  if(supplementOnly&&(all||allCountyRows||config.hiddenOnly!==undefined||config.hiddenOnlyCities!==undefined))throw Error('domesticSupplementOnly requires an explicit city list without countySelection=all or hiddenOnly settings');
  const notes=supplementOnly&&await readConfigJSON(root,'release-notes.json',!!selection&&root!==PROJECT_ROOT);
  const declaredPolicy=snapshotPolicyDeclaration(notes);
  const policyFile=declaredPolicy?(declaredPolicy.policy===FOUR_FIELD_HIDDEN_POLICY?'reviews/hidden-four-field-audit.json':'reviews/source-hidden-flags.json'):null;
  const sourcePolicy=sourcePolicyForSnapshot(notes,policyFile?await readConfigJSON(root,policyFile):null);
  const fourFieldPolicy=sourcePolicy?.policy===FOUR_FIELD_HIDDEN_POLICY;
  const batchByCity=sourcePolicy&&!fourFieldPolicy?crawlerAdditions(notes,sourcePolicy):null;
  const regularOverrides=await readRegularOverrides(root,{optional:!!selection&&root!==PROJECT_ROOT});
  if(config.hiddenOnlyCities!==undefined){
    if(!Array.isArray(config.hiddenOnlyCities)||config.hiddenOnlyCities.some(city=>typeof city!=='string'||!/^\d{6}$/.test(city)))throw Error('hiddenOnlyCities must be an array of six-digit city IDs');
    if(config.hiddenOnly!==true)throw Error('hiddenOnlyCities requires hiddenOnly: true');
    if(new Set(config.hiddenOnlyCities).size!==config.hiddenOnlyCities.length)throw Error('Repeated city ID in hiddenOnlyCities');
    if(!all&&config.hiddenOnlyCities.some(id=>!config.cities.includes(id)))throw Error('hiddenOnlyCities must be selected for publication');
  }
  const max=config.maxPublishedBytes??900000000;
  if(!Number.isSafeInteger(max)||max<1||max>1000000000)throw Error('Publication byte limit must be at most 1 GB');
  const fullCatalogBytes=await readFile(path.join(root,'data/catalog.json'));
  const fullCatalog=JSON.parse(fullCatalogBytes);
  const canonical=new Map(fullCatalog.collections.map(city=>[city.id,city]));
  if(!all)for(const id of config.cities)if(!canonical.has(id))throw Error('Unknown Pages city: '+id);
  for(const id of config.hiddenOnlyCities||[])if(!canonical.has(id))throw Error('Unknown hiddenOnlyCities city: '+id);
  for(const id of regularOverrides.keys()){
    if(!canonical.has(id))throw Error('Unknown classification override city: '+id);
    if(supplementOnly&&!all&&!config.cities.includes(id))throw Error('Classification override city is not selected: '+id);
  }
  // Overseas street-view collections remain in the local archive but are never copied into Pages.
  const domesticDirectory=fullCatalog.collections.filter(city=>!isArchiveOnlyCollection(city));
  const publishableIds=new Set(domesticDirectory.map(city=>city.id));
  if(!all)for(const id of config.cities)if(!publishableIds.has(id))throw Error('Unknown or non-publishable Pages city: '+id);
  for(const id of config.hiddenOnlyCities||[])if(!publishableIds.has(id))throw Error('Unknown or non-publishable hiddenOnlyCities city: '+id);
  const directory=domesticDirectory;
  const selectedIds=new Set(all?[...publishableIds]:config.cities);
  const selected=directory.filter(city=>selectedIds.has(city.id)).map(city=>({...city,files:[...city.files],displayCounts:{regular:0,hidden:0,timeMachine:0,unknown:0,total:0},captureSummary:newCaptureSummary()}));
  const sourcePaths=new Map(selected.map(city=>[city.id,[...city.files]]));
  const hiddenOnly=config.hiddenOnly===true;
  // Keep legacy explicitly selected fixtures working; the checked-in Pages
  // policy has no exemptions among domestic collections, even when expanded.
  const hiddenOnlyCities=config.hiddenOnlyCities===undefined?null:new Set(config.hiddenOnlyCities);
  const cityHiddenOnly=id=>hiddenOnly&&(hiddenOnlyCities===null||hiddenOnlyCities.has(id));
  const rowFilterFor=id=>cityHiddenOnly(id)?(row=>categoryFor(row)==='hidden'):allCountyRows?null:supplementOnly?(row=>supplementaryRow(row,regularOverrides.get(id),sourcePolicy)):null;
  const selectionFor=id=>cityHiddenOnly(id)?'hidden-only':allCountyRows?'county-all':supplementOnly?(regularOverrides.has(id)?'supplement-with-reviewed-regular-and-batch-unknown':'hidden-time-machine-and-batch-unknown'):'all';
  // First create only the already-whitelisted app and its verified national asset descriptors.
  // An isolated output is used by CLI/CI; the caller uploads only after all checks below succeed.
  const desired=path.resolve(root,output),dist=path.join(root,'dist');
  const relative=path.relative(dist,desired);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Pages publication output must be a project/dist child');
  const {randomUUID}=await import('node:crypto');
  const stage=path.join(dist,'pages-publication-'+randomUUID());
  try{
  const initial=await buildSite({root,output:stage,commit});
  if(!(await readFile(path.join(root,'data/catalog.json'))).equals(fullCatalogBytes))throw Error('Archive catalog changed during publication validation');
  const target=initial.output;
  const blueSource = path.join(root, 'data/blue-dots');
  if (await access(path.join(blueSource, 'parts-manifest.json')).then(() => true, () => false)) {
    await publishProvinceTransfer(blueSource, path.join(target, 'city-viewer/data/blue-dots'));
  }
      const osmBlueSource=path.join(root,'data/blue-dots-osm');if(await access(path.join(osmBlueSource,'county-matched-manifest.json')).then(()=>true,()=>false)){const osmBlueData=path.join(target,'city-viewer/data/blue-dots-osm');await mkdir(osmBlueData,{recursive:true});for(const entry of await readdir(osmBlueSource)){if(entry.endsWith('.json.gz')||entry.endsWith('.json'))await copyFile(path.join(osmBlueSource,entry),path.join(osmBlueData,entry));}}
      const nearestSource=path.join(root,'data/blue-dots-nearest-unverified');if(await access(path.join(nearestSource,'nearest-unverified-manifest.json')).then(()=>true,()=>false)){const nearestData=path.join(target,'city-viewer/data/blue-dots-nearest-unverified');await mkdir(nearestData,{recursive:true});for(const entry of await readdir(nearestSource)){if(entry.endsWith('.json.gz')||entry==='nearest-unverified-manifest.json')await copyFile(path.join(nearestSource,entry),path.join(nearestData,entry));}}
   const publicData=path.join(target,'city-viewer/data');
  let blueCityPublication=null;
   const hasBlueCities=await access(path.join(root,'data/blue-dots/parts-manifest.json')).then(()=>true,()=>false)&&await access(path.join(root,'data/blue-dots-osm/county-matched-manifest.json')).then(()=>true,()=>false);
   if(blueCityCache&&!hasBlueCities)throw Error('Cannot verify a blue cache without both source manifests');
   if(hasBlueCities){
     const output=path.join(publicData,'blue-dots-cities');
     console.log(blueCityCache?'Verifying all blue-city cache inputs and stored outputs...':'Building complete city-scoped blue-dot shards...');
     blueCityPublication=blueCityCache?await reuseBlueCitySnapshot({root,cache:blueCityCache,output}):await publishBlueCities({root,output,workRoot:path.join(dist,'blue-city-work')});
     console.log(`City blue dots: ${blueCityPublication.total} unique points / ${blueCityPublication.collections} cities / ${blueCityPublication.files} shards / ${blueCityPublication.publishedBytes} bytes`);
   }
   const originalManifest=JSON.parse(await readFile(path.join(publicData,'asset-manifest.json'),'utf8'));
  const assets={};let compressedBytes=0;
  const sources={};
  // Register canonical provenance before filtering or replacing city.files.
  for(const city of selected){
    city.sourceFiles=sourcePaths.get(city.id).map(logical=>{
      const verified=originalManifest.assets[logical];
      if(!verified||!verified.sha256||!/^baidu\/\d{6}\/points-\d{3,}\.json$/.test(logical))throw Error('Unverified or unsafe Pages source');
      return {path:logical,bytes:verified.bytes,sha256:verified.sha256};
    });
    for(const source of city.sourceFiles)sources[source.path]=source;
  }
  if((hiddenOnly||supplementOnly)&&!allCountyRows){
    for(const city of selected){
      const cityFilter=rowFilterFor(city.id);
      if(!cityFilter)continue;
      const totals={count:0,bounds:null};
      const hiddenIds=[];let crawlerRows=0,crawlerHidden=0;
      const override=supplementOnly&&regularOverrides.get(city.id);
      const gate=override?reviewedRegularGate(override):null;
      for(const source of city.sourceFiles){
        const hash=createHash('sha256');let bytes=0;
        for await(const {row:input} of streamRows(path.join(root,'data',source.path),{onChunk(chunk){bytes+=chunk.length;hash.update(chunk);}})){
          const row=validateRows([input])[0];if(!cityFilter(row))continue;
          if(sourcePolicy){
            const kind=categoryFor(row), m=row[9];
            if(kind==='hidden'){
              if(hiddenIds.length>=(sourcePolicy.cities[city.id]?.count??0))throw Error('Too many source hidden IDs: '+city.id);
              hiddenIds.push(row[0]);
            }
            if((m?.extra?.sourceBatch??m?.sourceBatch)===METADATA_ONLY_SOURCE_BATCH&&!fourFieldPolicy){crawlerRows++;if(kind==='hidden')crawlerHidden++;}
          }
          totals.bounds=mergeBounds(totals.bounds,[row[1],row[2],row[1],row[2]]);
          totals.count++;
          gate?.observe(row);
        }
        if(bytes!==source.bytes||hash.digest('hex')!==source.sha256)throw Error('Source changed during publication selection: '+source.path);
      }
      gate?.finish();
      if(sourcePolicy){
        if(fourFieldPolicy){
          verifyFourFieldCitySet(city.id,hiddenIds,sourcePolicy);
        }else{
          verifyHiddenCitySet(city.id,hiddenIds,sourcePolicy);
          if(crawlerRows!==(batchByCity.get(city.id)??0)||crawlerHidden!==(sourcePolicy.crawlerHiddenCounts[city.id]??0))throw Error('Published 11.25 primary scope differs: '+city.id);
        }
      }
      city.count=totals.count;city.bounds=totals.bounds;
      city.summary={sourceFiles:totals.count?1:0,rawRecords:totals.count,uniquePanoids:totals.count,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,scope:'published-rows',selection:selectionFor(city.id)};
      if(supplementOnly)delete city.sources;
    }
  }
  for(const city of selected){
     const cityRowFilter=rowFilterFor(city.id);
     const useCounty=config.countyShards===true&&(!hiddenOnly||cityHiddenOnly(city.id))&&(allCountyRows||!supplementOnly||await hasCountySnapshot(root,city.id));
     if(useCounty){
      const folder=path.join(root,'config/osm-counties'),metaPath=path.join(folder,city.id+'.json'),geometryPath=path.join(folder,city.id+'.geojson');
      for(const file of [metaPath,geometryPath])if(await realpath(file)!==file||!(await lstat(file)).isFile())throw Error('Unsafe county boundary snapshot');
      const metadataBytes=await readFile(metaPath),boundaryInfo=JSON.parse(metadataBytes),geometryBytes=await readFile(geometryPath);
      const fingerprint={bytes:geometryBytes.length,sha256:createHash('sha256').update(geometryBytes).digest('hex')};
      if(geometryBytes.length>16*1024*1024||boundaryInfo.schemaVersion!==1||boundaryInfo.source!=='OpenStreetMap'||boundaryInfo.cityId!==city.id||boundaryInfo.coordinateSystem!=='WGS84'||fingerprint.sha256!==boundaryInfo.sha256||fingerprint.bytes!==boundaryInfo.bytes)throw Error('County boundary snapshot integrity mismatch');
      const geometry=JSON.parse(geometryBytes.toString('utf8'));
      // A receipt (if present) is checked irrespective of parentUsable: a changed flag cannot bypass its hashes.
      const parentComponent=await loadVerifiedParentComponent({root,cityId:city.id,boundaryInfo,geometryBytes,metadataBytes});
      let parentGeometry=null;
      if(parentComponent){
        Object.assign(boundaryInfo,parentComponent.publicationFields);
      }else if(boundaryInfo.parentUsable){
        const parentPath=path.join(folder,city.id+'.parent.geojson');
        if(await realpath(parentPath)!==parentPath)throw Error('Unsafe OSM parent boundary');
        const parentBytes=await readFile(parentPath),check={bytes:parentBytes.length,sha256:createHash('sha256').update(parentBytes).digest('hex')};
        if(parentBytes.length>16*1024*1024||check.sha256!==boundaryInfo.parentSha256||check.bytes!==boundaryInfo.parentBytes)throw Error('Parent boundary integrity mismatch');
        parentGeometry=JSON.parse(parentBytes.toString('utf8'));
      }
      const published=await publishCountyCity({root,city:{...city,files:sourcePaths.get(city.id)},verifiedFiles:new Map(city.sourceFiles.map(source=>[source.path,source])),geometry,parentGeometry,parentComponent,requireParent:true,publicData,workRoot:path.join(dist,'county-work'),sourceInfo:boundaryInfo,rowFilter:cityRowFilter,nearestAttribution:!parentComponent&&config.countyUnknownNearest===true});
      Object.assign(city,{partition:COUNTY_PARTITION,files:published.files,counties:published.counties,partitionSummary:published.partitionSummary,boundaryInfo,displayCounts:published.displayCounts,captureSummary:published.captureSummary});
      validateCountyCatalog(city);
      for(const [logical,asset] of Object.entries(published.assets))assets[logical]=supplementOnly?{...asset,selection:selectionFor(city.id)}:asset;
      compressedBytes+=published.compressedBytes;
      continue;
    }
    city.files=[];
    const filtered=cityRowFilter?await publishFilteredTimeShards({root,city,sourceFiles:city.sourceFiles,publicData,rowFilter:cityRowFilter,workFile:path.join(target,'filtered-'+city.id+'.json')}):null;
    const parts=filtered||city.sourceFiles.map(verified=>({verified,logical:verified.path}));
    for(const part of parts){
      const {logical,verified}=part;
      const url=logical+'.gz',destination=path.join(publicData,url);
      const published=filtered?part:await publishTimeShard({source:path.join(root,'data',verified.path),destination,verified});
      city.files.push(logical);
      for(const key of Object.keys(city.displayCounts))city.displayCounts[key]+=published.displayCounts[key];
      for(const key of ['source','panoid','unknown','total'])city.captureSummary[key]+=published.captureSummary[key];
      const {earliest,latest}=published.captureSummary;
      if(earliest&&(!city.captureSummary.earliest||earliest<city.captureSummary.earliest))city.captureSummary.earliest=earliest;
      if(latest&&(!city.captureSummary.latest||latest>city.captureSummary.latest))city.captureSummary.latest=latest;
      assets[logical]={url,storage:'pages',count:published.count,bytes:published.bytes,sha256:published.sha256,compressedBytes:published.compressedBytes,compressedSha256:published.compressedSha256,...(verified?{sourceBytes:verified.bytes,sourceSha256:verified.sha256}:{sourcePaths:sourcePaths.get(city.id),selection:selectionFor(city.id)}),derivation:PANOID_TIME_ENCODING};
      compressedBytes+=published.compressedBytes;
    }
  }
  const captureSummary=newCaptureSummary();
  for(const city of selected){
    if(city.displayCounts.total!==city.count||city.displayCounts.regular+city.displayCounts.hidden+city.displayCounts.timeMachine+city.displayCounts.unknown!==city.count)throw Error('Publication categories do not reconcile for '+city.id);
    if(city.captureSummary.total!==city.count||city.captureSummary.source+city.captureSummary.panoid+city.captureSummary.unknown!==city.count)throw Error('Publication dates do not reconcile for '+city.id);
    for(const key of ['source','panoid','unknown','total'])captureSummary[key]+=city.captureSummary[key];
    if(city.captureSummary.earliest&&(!captureSummary.earliest||city.captureSummary.earliest<captureSummary.earliest))captureSummary.earliest=city.captureSummary.earliest;
    if(city.captureSummary.latest&&(!captureSummary.latest||city.captureSummary.latest>captureSummary.latest))captureSummary.latest=city.captureSummary.latest;
  }
  const allDomestic=selectedIds.size===publishableIds.size;
  const registered=fullCatalog.importSummary?.files||[];
  const membershipKnown=allDomestic||registered.every(file=>{const ids=sourceMembership(file);return ids.length&&(!ids.some(id=>selectedIds.has(id))||ids.every(id=>selectedIds.has(id)));});
  const files=registered.filter(file=>{
    const ids=sourceMembership(file);
    return ids.length?ids.every(id=>selectedIds.has(id)):allDomestic;
  });
  const total=sum(selected,'count');
  const filteredCities=selected.filter(city=>!!rowFilterFor(city.id));
  const completeImportSummary=membershipKnown&&files.length>0&&sum(files,'uniquePanoids')===total&&sum(files,'rawRecords')===total+sum(files,'exactDuplicates')+sum(files,'differingDuplicates')+sum(files,'invalidRecords');
  const summarySelection=allCountyRows?'county-all':supplementOnly?'domestic-reviewed-supplement-and-batch-unknown':filteredCities.length?(filteredCities.length===selected.length?'hidden-only':'mixed-hidden-only'):'published-rows';
  const summary=filteredCities.length||(fullCatalog.importSummary&&!completeImportSummary)?{
    schemaVersion:1,provider:'baidu',scope:'published-rows',sourceFiles:selected.filter(city=>city.count>0).length,rawRecords:total,uniquePanoids:total,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,archiveCoordinateSystem:'BD-09',selection:summarySelection,
    [supplementOnly?'domesticSupplementCities':'hiddenOnlyCities']:filteredCities.map(city=>city.id),note:'Derived published-row counts, not original import provenance; duplicate counts refer only to this unique published snapshot.',
    files:selected.filter(city=>city.count>0).map(city=>({name:(rowFilterFor(city.id)?selectionFor(city.id):'published-rows')+':'+city.id,city:city.id,selection:selectionFor(city.id),rawRecords:city.count,uniquePanoids:city.count,exactDuplicates:0,differingDuplicates:0}))
  }:fullCatalog.importSummary?{
    ...fullCatalog.importSummary,sourceFiles:files.length,rawRecords:sum(files,'rawRecords'),uniquePanoids:total,
    exactDuplicates:sum(files,'exactDuplicates'),differingDuplicates:sum(files,'differingDuplicates'),invalidRecords:sum(files,'invalidRecords'),files,
  }:undefined;
  const partitioned=selected.filter(city=>city.partition===COUNTY_PARTITION);
  const countyPublication=config.countyShards===true?{partition:COUNTY_PARTITION,maxShardRows:25000,partitionedCities:partitioned.length,partitionedPanoids:sum(partitioned,'count'),regularCities:selected.length-partitioned.length,regularPanoids:total-sum(partitioned,'count'),counties:partitioned.reduce((n,city)=>n+(city.counties||[]).filter(county=>county.kind==='county').length,0),citiesWithCountyGeometry:partitioned.filter(city=>(city.counties||[]).some(county=>county.kind==='county')).length,matched:sum(partitioned.map(city=>city.partitionSummary),'matched'),unmatched:sum(partitioned.map(city=>city.partitionSummary),'unmatched'),ambiguous:sum(partitioned.map(city=>city.partitionSummary),'ambiguous'),nearest:sum(partitioned.map(city=>city.partitionSummary),'nearest')}:null;
   if(selected.some(city=>isArchiveOnlyCollection(city)))throw Error('Archive-only overseas collection selected for publication');
  if(countyPublication&&countyPublication.matched+countyPublication.unmatched+countyPublication.ambiguous+countyPublication.nearest!==countyPublication.partitionedPanoids)throw Error('County publication totals do not reconcile');
  const publication={mode:'pages-gzip',hostedCities:selected.length,hostedPanoids:total,sourceCities:directory.length,sourcePanoids:sum(directory,'count'),remainingCities:directory.length-selected.length,cityIds:selected.map(city=>city.id),...(countyPublication?{county:countyPublication}:{})};
  const catalog={...fullCatalog,total,collections:selected,publication,captureSummary};
  if(summary)catalog.importSummary=summary;
  else delete catalog.importSummary;
  await writeFile(path.join(publicData,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
  const nationalPublic={schemaVersion:1,provider:'baidu',coordinateSystem:fullCatalog.coordinateSystem,updatedAt:fullCatalog.updatedAt??null,total:publication.sourcePanoids,publication:{mode:'national-descriptor',hostedCities:selected.length,hostedPanoids:total,sourceCities:directory.length,sourcePanoids:publication.sourcePanoids},collections:directory.map(city=>({id:city.id,adcode:city.adcode,name:city.name,province:city.province,count:city.count,bounds:city.bounds??null,coordinateSystem:'BD-09',hosted:selectedIds.has(city.id)}))};
   const leaks=[];
   for(const c of catalog.collections)if(isArchiveOnlyCollection(c))leaks.push('catalog:'+c.id);
   for(const c of nationalPublic.collections)if(isArchiveOnlyCollection(c))leaks.push('national:'+c.id);
   for(const logical of Object.keys(assets))if(ARCHIVE_ONLY_PATH_PREFIXES.some(prefix=>logical.startsWith(prefix)))leaks.push('asset:'+logical);
   for(const logical of Object.keys(sources))if(ARCHIVE_ONLY_PATH_PREFIXES.some(prefix=>logical.startsWith(prefix)))leaks.push('source:'+logical);
   for(const entry of summary?.files||[])if(isArchiveOnlyCollection({id:entry.city}))leaks.push('import-summary:'+entry.city);
   if(publication.cityIds.some(id=>ARCHIVE_ONLY_OVERSEAS_IDS.has(id)))leaks.push('publication-city');
   if(leaks.length)throw Error('Archive-only overseas data leaked into publication: '+leaks.slice(0,10).join(', '));
  await writeFile(path.join(publicData,'national-catalog.json'),JSON.stringify(nationalPublic,null,2)+'\n');
  await writeFile(path.join(publicData,'asset-manifest.json'),JSON.stringify({schemaVersion:1,provider:'baidu',codec:'gzip',source:'github-pages',revision:initial.commit,sources,assets},null,2)+'\n');
  if(summary){await mkdir(path.join(publicData,'imports'),{recursive:true});await writeFile(path.join(publicData,'imports/source-summary.json'),JSON.stringify({schemaVersion:1,provider:'baidu',...summary},null,2)+'\n');}
  const hostedRaw=sum(Object.values(assets),'bytes');
  const build={...initial,total,collections:selected.length,rawDataBytes:hostedRaw,compressedDataBytes:compressedBytes,publishedDataSource:'github-pages',
    inputRecords:summary?.rawRecords??total,exactDuplicates:summary?.exactDuplicates??0,differingDuplicates:summary?.differingDuplicates??0,
    publication,captureSummary,derivation:PANOID_TIME_ENCODING,sourceDataBytes:sum(Object.values(sources),'bytes'),shards:Object.keys(assets).length};
  if(blueCityPublication)build.blueCityPublication={partition:'blue-city-v1',total:blueCityPublication.total,collections:blueCityPublication.collections,shards:blueCityPublication.files,publishedBytes:blueCityPublication.publishedBytes};
   delete build.output;delete build.publishedBytes;
  await writeFile(path.join(target,'build.json'),JSON.stringify(build,null,2)+'\n');
  const {readdir:readDirForSize,stat}=await import('node:fs/promises');
  async function size(directory){let bytes=0;for(const entry of await readDirForSize(directory,{withFileTypes:true})){const file=path.join(directory,entry.name);bytes+=entry.isDirectory()?await size(file):(await stat(file)).size;}return bytes;}
  const publishedBytes=await size(target);
  if(publishedBytes>max)throw Error('Pages publication exceeds configured size limit. Keep source records and select a smaller batch.');
  await writeFile(path.join(target,'publication.json'),JSON.stringify({...publication,commit:initial.commit,compressedDataBytes:compressedBytes,publishedBytes},null,2)+'\n');
  await mkdir(path.dirname(desired),{recursive:true});
  if(await realpath(path.dirname(desired))!==path.dirname(desired))throw Error('Symlinked publication output denied');
  let old=false;try{await access(desired);old=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  const backup=path.join(dist,'pages-publication-backup-'+randomUUID());
  if(old){if((await lstat(desired)).isSymbolicLink()||!(await lstat(desired)).isDirectory())throw Error('Unsafe existing Pages output');await rename(desired,backup);}
  try{await rename(target,desired);}catch(error){if(old)await rename(backup,desired);throw error;}
  if(old)await cleanupPublication(dist,backup);
  return {...build,publishedBytes,output:desired};
  }finally{await cleanupPublication(dist,stage);}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2), options={}, flags={'--output':'output','--blue-city-cache':'blueCityCache'};
  for(let i=0;i<args.length;i+=2){const key=Object.hasOwn(flags,args[i])&&flags[args[i]],value=args[i+1];if(!key||!value||value.startsWith('--')||Object.hasOwn(options,key)){console.error('Usage: node tools/publish_pages.mjs [--output dist/pages] [--blue-city-cache dist/pages/city-viewer/data/blue-dots-cities]');process.exitCode=1;break;}options[key]=value;}
  if(!process.exitCode)publishPages(options).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error('Pages publication failed: '+error.message);process.exitCode=1;});
}
