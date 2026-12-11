#!/usr/bin/env node
// Independent local read-back of the actual same-origin street payloads. Blue-point classification
// and online deployment checks are deliberately outside this gate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGunzip,inflateRawSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {PUBLIC_MODULES} from './build_site.mjs';
import {streamRecords} from './audit_uploaded_streetview.mjs';
import {verifyFourFieldCitySet} from './verified_hidden_four_field.mjs';
import {categoryFor} from '../city-viewer/js/classification.js';
import {isArchiveOnlyCollection} from '../city-viewer/js/archive-only-collections.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const json=async f=>JSON.parse(await readFile(f,'utf8'));
const sum=(rows,key)=>rows.reduce((n,r)=>n+r[key],0);
const hist=()=>({regular:0,hidden:0,timeMachine:0,unknown:0,total:0});
const inc=(h,kind)=>{assert(['regular','hidden','time-machine','unknown'].includes(kind));h[kind==='time-machine'?'timeMachine':kind]++;h.total++;};
const hashIds=ids=>createHash('sha256').update(ids.sort().map(id=>id+'\n').join(''),'ascii').digest('hex');
const descendant=(parent,target)=>{const r=path.relative(parent,target);return r!==''&&!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r);};
function meter(max){const h=createHash('sha256');let bytes=0;return {stream:new Transform({transform(chunk,enc,cb){bytes+=chunk.length;if(bytes>max)return cb(Error('Payload exceeds manifest size'));h.update(chunk);cb(null,chunk);}}),result:()=>({bytes,sha256:h.digest('hex')})};}
async function files(dir,prefix=''){
  const result=[];for(const f of await readdir(dir,{withFileTypes:true})){assert(!f.isSymbolicLink());const name=prefix+f.name;if(f.isDirectory())result.push(...await files(path.join(dir,f.name),name+'/'));else{assert(f.isFile());result.push(name);}}return result;
}
const ZIP11='baidu-crawler-20261211', POLICY='sdata-four-field-2026-12-06', SHA=/^[a-f0-9]{64}$/;
const eligible=kind=>kind==='hidden'||kind==='time-machine';
const sha=value=>createHash('sha256').update(value).digest('hex');
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const sourceHash=raw=>sha(JSON.stringify(stable(raw)));
const kindKeys=[['hidden','addedHiddenIdsSha256'],['time-machine','addedTimeMachineIdsSha256']];

// This is a tiny, SHA-pinned local input, never an extraction directory. Keep only a
// source slot and a record digest per ID (not 74k parsed records) during the Pages scan.
export async function indexOriginalZip(file,batch){
  const info=await lstat(file);assert(info.isFile()&&info.size===batch.source.bytes&&info.size<=8*1024*1024,'wrong original ZIP size');
  const zip=await readFile(file);assert.equal(sha(zip),batch.source.sha256,'wrong original ZIP fingerprint');
  const end=zip.lastIndexOf(Buffer.from('504b0506','hex'));assert(end>=0&&end+22<=zip.length);assert.equal(zip.readUInt16LE(end+10),batch.members.length);
  let cursor=zip.readUInt32LE(end+16);const remaining=new Map(batch.members.map(m=>[m.name,m])),index=new Map();
  for(let i=0;i<batch.members.length;i++){
    const p=cursor;assert.equal(zip.readUInt32LE(p),0x02014b50);const n=zip.readUInt16LE(p+28),name=zip.toString('utf8',p+46,p+46+n),entry=remaining.get(name);
    assert(entry,'unknown or repeated ZIP member');remaining.delete(name);cursor+=46+n+zip.readUInt16LE(p+30)+zip.readUInt16LE(p+32);
    const method=zip.readUInt16LE(p+10),offset=zip.readUInt32LE(p+42),packedSize=zip.readUInt32LE(p+20);
    assert([0,8].includes(method)&&entry.bytes>0&&entry.bytes<=12*1024*1024);assert.equal(zip.readUInt32LE(p+24),entry.bytes);
    assert.equal(zip.readUInt32LE(offset),0x04034b50);assert.equal(zip.readUInt16LE(offset+8),method);
    const start=offset+30+zip.readUInt16LE(offset+26)+zip.readUInt16LE(offset+28);assert(start+packedSize<=end);
    const packed=zip.subarray(start,start+packedSize),plain=method?inflateRawSync(packed,{maxOutputLength:entry.bytes}):packed;
    assert.equal(plain.length,entry.bytes);assert.equal(sha(plain),entry.sha256,'wrong member SHA: '+name);
    const records=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));assert(Array.isArray(records));assert.equal(records.length,entry.inputRecords);
    for(const [j,r] of records.entries()){
      assert.match(r.id,/^\d{25}[A-Za-z0-9]{2}$/);assert.equal(r.id,r.panoId);assert.equal(r.id,r.sid);assert.equal(r.isHidden,true);assert.equal(r.source,'baidu');
      assert(!index.has(r.id),'duplicate panoid in original ZIP');index.set(r.id,{name,ordinal:j+1,rawSha256:sourceHash(r)});
    }
  }
  assert.equal(remaining.size,0);assert.equal(cursor,end);assert.equal(index.size,batch.original);assert.equal(hashIds([...index.keys()]),batch.inputIdsSha256);return index;
}

// Receipts describe all archive owners. The decoded output must contain precisely the eligible
// new PRIMARY IDs in selected cities; an observation on a historical primary is a different set.
export function newIntakeReadback(batch, hostedCities, originalIndex=null) {
  assert.equal(batch.batch,ZIP11);assert.equal(batch.evidence.policy,POLICY);
  const primary=new Set(),slots=new Set(),seenMerged=new Set(),byCity=new Map(),members=new Map(),merges=new Map(),confirmedSlots=[];
  const selected=new Set(hostedCities),added=hist(),mergedPublished=hist();let excludedEligible=0;
  for(const m of batch.members){assert.match(m.sha256,SHA);assert(!members.has(m.name));assert(Number.isSafeInteger(m.inputRecords)&&m.inputRecords>0);members.set(m.name,m);}
  assert.equal(sum(batch.members,'inputRecords'),batch.original);assert.match(batch.confirmedIndex.sha256,SHA);
  assert.equal(batch.confirmedIndex.records,batch.evidence.inputVerdicts.hidden);
  for(const d of batch.mergedObservations){assert(!merges.has(d.panoid));assert(batch.byCity[d.city]);merges.set(d.panoid,d);}
  assert.equal(merges.size,batch.merged);assert.equal(batch.archive.after-batch.archive.before,batch.added);
  assert.equal(batch.archived,batch.added+batch.merged);assert.equal(batch.original,batch.archived+batch.pendingCity);
  assert.equal(sum(Object.values(batch.byCity),'added'),batch.added);assert.equal(sum(Object.values(batch.byCity),'merged'),batch.merged);
  for(const [id,c]of Object.entries(batch.byCity)){
    assert(/^\d{6}$/.test(id));const t=c.typeCounts;for(const key of ['hidden','time-machine','unknown'])assert(Number.isSafeInteger(t[key])&&t[key]>=0);
    assert.equal(t.hidden+t['time-machine']+t.unknown,c.added);assert.equal(c.after-c.before,c.added);
    assert.equal([...merges.values()].filter(d=>d.city===id).length,c.merged);
    for(const [kind,k]of kindKeys){assert.match(c[k],SHA);if(!t[kind])assert.equal(c[k],hashIds([]));if(!selected.has(id))excludedEligible+=t[kind];}
  }
  for(const [kind,k]of kindKeys){assert.match(batch[k],SHA);assert.equal(batch.evidence.addedVerdicts[kind],Object.values(batch.byCity).reduce((n,c)=>n+c.typeCounts[kind],0));}
  function marked(m){return m?.extra?.sourceBatch===ZIP11||m?.extra?.sourceZipSha256===batch.source.sha256||members.has(m?.sourceFile)&&m?.sourceId===m.sourceFile+'@'+members.get(m.sourceFile).sha256;}
  function verifyOccurrence(city,row,kind){
    const id=row[0],m=row[9],x=m.extra,a=x.hiddenAudit,member=members.get(m.sourceFile);
    assert.match(id,/^\d{25}[a-zA-Z0-9]{2}$/);assert(member,'unregistered 12.11 member');assert.equal(m.sourceId,member.name+'@'+member.sha256);
    assert.equal(x.sourceBatch,ZIP11);assert.equal(x.sourceZipSha256,batch.source.sha256);assert.equal(m.cityAssignment.id,city);
    assert(Number.isSafeInteger(x.sourceRecordIndex)&&x.sourceRecordIndex>=1&&x.sourceRecordIndex<=member.inputRecords);
    if(originalIndex){
      const original=originalIndex.get(id);assert(original,'published intake ID absent from original ZIP');
      assert.equal(original.name,member.name);assert.equal(original.ordinal,x.sourceRecordIndex);assert.equal(original.rawSha256,sourceHash(x.originalRecord),'original ZIP record differs');
    }
    const slot=member.name+'\0'+x.sourceRecordIndex;assert(!slots.has(slot),'repeated source occurrence');slots.add(slot);
    assert.equal(x.originalRecord.panoId,id);assert.equal(x.originalRecord.id,id);assert.equal(x.originalRecord.sid,id);assert.equal(x.originalRecord.isHidden,true);
    assert.deepEqual(row.slice(1,3),[x.originalRecord.lng,x.originalRecord.lat]);assert.equal(m.sourceType,kind);assert.equal(m.isHidden,kind==='hidden');
    assert(eligible(kind)&&!x.classificationPending,'ineligible 12.11 occurrence in published payload');assert.match(x.sdataResponseSha256,SHA);
    assert.equal(a?.policy,POLICY);assert.equal(a.providerPresent,true);assert(Object.hasOwn(a,'providerCode'));
    const {Roads,Links,HasTopo,TimeLine}=a.fields;assert([Roads,Links,TimeLine].every(n=>Number.isSafeInteger(n)&&n>=0)&&Number.isFinite(HasTopo));
    const verdict=Roads===0&&Links===0&&HasTopo===0&&TimeLine===1?'hidden':Roads>0&&Links>0&&HasTopo===1&&TimeLine>1?'time-machine':'unknown';
    assert.equal(kind,verdict);assert.equal(a.result,kind==='hidden'?'confirmed':'time-machine');assert.deepEqual(m.verification.sdataFourField,{...a.fields,policy:POLICY});
    if(kind==='hidden')confirmedSlots.push([member.name,x.sourceRecordIndex,id,city]);
  }
  return {
    observe(city,row,countyShard=false){
      const m=row[9],id=row[0],d=merges.get(id),isNew=marked(m);
      if(originalIndex?.has(id)&&!d)assert(isNew,'known 12.11 primary stripped of its provenance');
      if(!d&&!isNew&&!m?.observations?.length)return;
      const obs=(m?.observations??[]).filter(o=>marked(o?.variant?.[9])||members.has(o?.sourceFile)&&o.sourceId===o.sourceFile+'@'+members.get(o.sourceFile).sha256);
      if(d||obs.length){
        assert(d&&d.city===city&&!seenMerged.has(id)&&!marked(m),'unknown, displaced or double-counted intake observation');
        assert.equal(obs.length,1,'the historical primary must retain its exact intake observation');assert(selected.has(city)&&eligible(d.current.category),'ineligible merged primary was published');
        const o=obs[0],v=o.variant;assert.equal(v[0],id);assert.equal(o.sourceId,d.sourceId);assert.equal(o.sourceFile,d.sourceFile);assert.equal(d.sourceId,d.sourceFile+'@'+d.sourceSha256);
        assert.equal(v[9].sourceId,o.sourceId);assert.equal(v[9].extra.sourceRecordIndex,d.sourceRecordIndex);assert.equal(o.rawSha256,d.rawSha256);assert.equal(sourceHash(v[9].extra.originalRecord),d.rawSha256);
        const kind=categoryFor(row);assert.equal(kind,d.current.category);assert.equal(d.sourceVerdict,categoryFor(v));verifyOccurrence(city,v,d.sourceVerdict);
        assert.equal(v[9].extra.sdataResponseSha256,d.sourceResponseSha256);assert.equal(sourceHash(m.extra.originalRecord),d.primaryOriginalRecordSha256);
        // The sole historical 12.11 collision already has an explicit capture date. County
        // publication adds only administrativeArea (possibly preserving an old sourceValue).
        const canonical=structuredClone(row),meta=canonical[9];
        if(countyShard){const area=meta.administrativeArea;assert.equal(area?.cityId,city);if(Object.hasOwn(area,'sourceValue'))meta.administrativeArea=area.sourceValue;else delete meta.administrativeArea;}
        assert.equal(sha(JSON.stringify(canonical)),d.primaryCurrentRowSha256,'published historical primary changed beyond the county derivation');
        seenMerged.add(id);inc(mergedPublished,kind);
      }
      if(!marked(m))return;
      const kind=categoryFor(row);assert(selected.has(city)&&batch.byCity[city],'new primary in an unselected/unregistered city');assert(!d&&!primary.has(id),'repeated or historical ID counted as new');
      verifyOccurrence(city,row,kind);primary.add(id);inc(added,kind);
      const ids=byCity.get(city)??{hidden:[],'time-machine':[]};ids[kind].push(id);byCity.set(city,ids);
    },
    finish(){
      const all={hidden:[],'time-machine':[]};
      for(const [id,c]of Object.entries(batch.byCity))if(selected.has(id))for(const [kind,k]of kindKeys){
        const found=byCity.get(id)?.[kind]??[];assert.equal(found.length,c.typeCounts[kind],id+' published new '+kind+' count');assert.equal(hashIds(found),c[k],id+' published new '+kind+' fingerprint');
        for(const panoid of found)all[kind].push(panoid);
      }
      for(const [kind,k]of kindKeys)if(Object.entries(batch.byCity).every(([id,c])=>selected.has(id)||c.typeCounts[kind]===0))assert.equal(hashIds(all[kind]),batch[k],kind+' combined new fingerprint');
      const expected=[...merges.values()].filter(d=>selected.has(d.city)&&eligible(d.current.category));assert.deepEqual([...seenMerged].sort(),expected.map(d=>d.panoid).sort(),'visible reclassified historical primaries');
      assert(confirmedSlots.length<=batch.confirmedIndex.records);
      const completeHiddenIndex=confirmedSlots.length===batch.confirmedIndex.records;
      if(completeHiddenIndex){
        confirmedSlots.sort(([a,i],[b,j])=>a===b?i-j:a<b?-1:1);
        const h=createHash('sha256');h.update('member\tsourceRecordIndex\tpanoid\tarchiveCity\n');for(const s of confirmedSlots)h.update(s.join('\t')+'\n');
        assert.equal(h.digest('hex'),batch.confirmedIndex.sha256,'published hidden source-member/ordinal index');
      }
      const cityReport=Object.fromEntries(Object.keys(batch.byCity).map(id=>[id,{selected:selected.has(id),hidden:byCity.get(id)?.hidden.length??0,timeMachine:byCity.get(id)?.['time-machine'].length??0}]));
      return {added,byCity:cityReport,originalZipIdsChecked:originalIndex?.size??0,archiveAdded:batch.added,unpublishedIneligibleAdditions:batch.added-added.total-excludedEligible,pendingCity:batch.pendingCity,mergedPublished,merged:[...merges.values()].map(d=>({city:d.city,panoid:d.panoid,previous:d.previous.category,current:d.current.category,hosted:seenMerged.has(d.panoid)})),unhostedEligibleAdditions:excludedEligible,completeHiddenIndex};
    },
  };
}

async function main(){
  const [site,revision,output,zip11,...extra]=process.argv.slice(2);assert(!extra.length&&/^dist\/[a-zA-Z0-9_-]+$/.test(site)&&/^[0-9a-f]{40}$/.test(revision)&&/^dist\/[\w-]+\.json$/.test(output),'Usage: verify_domestic_snapshot.mjs dist/SITE COMMIT dist/NEW-REPORT.json [original-12.11.zip]');
  const dest=path.resolve(root,site),data=path.join(dest,'city-viewer/data');assert.equal(await realpath(dest),dest);
  const entries=['index.html','city-viewer/index.html','city-viewer/report.html','city-viewer/css/theme.css','config/release-notes.json','config/streetview-audit.json',...PUBLIC_MODULES.map(name=>'city-viewer/js/'+name)];
  for(const name of entries){
    const fromGit=execFileSync('git',['show',revision+':'+name],{cwd:root,encoding:'utf8',maxBuffer:4*1024*1024});
    const published=await readFile(path.join(dest,name),'utf8');
    assert.equal(published.replaceAll('\r\n','\n'),fromGit.replaceAll('\r\n','\n'),'Stale or different published module/entry: '+name);
  }
  // Read authoritative accounting *at the publication revision*, never a pending checkout’s later intake.
  const gitJson=name=>JSON.parse(execFileSync('git',['show',revision+':'+name],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024}));
  const [build,catalog,national,manifest,stats,notes,publication]=await Promise.all([
    path.join(dest,'build.json'),path.join(data,'catalog.json'),path.join(data,'national-catalog.json'),path.join(data,'asset-manifest.json'),path.join(data,'imports/source-summary.json'),path.join(dest,'config/release-notes.json'),path.join(dest,'publication.json')].map(json));
  const sourceArchive=gitJson('data/catalog.json'),r8=gitJson('data/imports/intake-1208.json'),r9=gitJson('data/imports/intake-1209.json'),receipt=gitJson('config/reviews/hidden-four-field-audit.json');
  const files11=sourceArchive.importSummary.files.filter(f=>f.sourceBatch===ZIP11),declared11=notes.releases.some(r=>r.version==='1.19.0');
  assert.equal(declared11,files11.length>0,'1.19 release and 12.11 registry must agree');
  const r11=declared11?gitJson('data/imports/intake-1211.json'):null;
  if(r11){
    const release=notes.releases.find(r=>r.version==='1.19.0');assert.equal(r11.source.name,'12.11.zip');assert.equal(r11.source.sha256,'c1115ac4c059b0766caa28e2d498f36d4987958a3631a82c3a14f4b7e12abda1');assert.equal(r11.original,74313);
    assert.equal(files11.length,18);assert.equal(r11.members.length,18);
    const registered=files11.map(f=>[f.name,f.bytes,f.sha256,f.inputRecords]);assert(files11.every(f=>f.sourceZipSha256===r11.source.sha256));assert.deepEqual(registered,r11.members.map(f=>[f.name,f.bytes,f.sha256,f.inputRecords]));
    assert.deepEqual(release.cityAdditions.map(({id,added,merged})=>[id,added,merged]).sort(),Object.entries(r11.byCity).map(([id,c])=>[id,c.added,c.merged]).sort());
    assert.equal(release.importCounts.uniquePanoids,r11.added);assert.equal(release.importCounts.existingObservations,r11.merged);
  }
  assert.equal(build.commit,revision);assert.equal(manifest.revision,revision);assert.equal(publication.commit,revision);assert.equal(manifest.source,'github-pages');assert.equal(manifest.codec,'gzip');assert.equal(catalog.provider,'baidu');assert.equal(build.publishedDataSource,'github-pages');
  assert.deepEqual(catalog.publication,build.publication);assert.equal(publication.hostedPanoids,build.total);assert.equal(notes.current.version,notes.releases[0].version);assert.equal(notes.releases[0].hiddenPolicy.idsSha256,receipt.idsSha256);
  const allowed=sourceArchive.collections.filter(c=>!isArchiveOnlyCollection(c)),published=new Set(catalog.collections.map(c=>c.id));
  const archiveOnly=sourceArchive.collections.filter(isArchiveOnlyCollection);assert.equal(archiveOnly.length,28);assert.equal(sum(archiveOnly,'count'),97);
  assert.deepEqual(national.collections.map(c=>c.id).sort(),allowed.map(c=>c.id).sort());assert.equal(national.total,sum(allowed,'count'));assert.equal(catalog.publication.sourcePanoids,national.total);assert.equal(catalog.publication.sourceCities,allowed.length);
  const nationalById=new Map(national.collections.map(c=>[c.id,c]));
  for(const city of allowed){const entry=nationalById.get(city.id);assert.equal(entry.count,city.count,city.id+' national source count');assert.equal(entry.hosted,published.has(city.id),city.id+' hosted flag');}
  const cfg=gitJson('config/pages-publication.json');assert.deepEqual([...published].sort(),cfg.cities.slice().sort());assert.equal(stats.uniquePanoids,build.total);assert.deepEqual(catalog.importSummary,stats);assert(stats.files.every(f=>published.has(f.city)));
  assert.deepEqual([...new Set(Object.keys(manifest.sources).map(k=>k.split('/')[1]))].sort(),[...published].sort());
  const physical=await files(path.join(data,'baidu'),'baidu/');assert.deepEqual(physical.sort(),Object.values(manifest.assets).map(a=>a.url).sort());
  const sourceDescriptors=new Set(),checked=new Set(),total=hist(),recent={zip8:hist(),txt8:hist(),zip9:hist()},h9=[];
  assert.equal(Boolean(zip11),Boolean(r11),'1.19+ snapshot verification requires the original 12.11 ZIP as the fourth argument (and only for snapshots containing that intake)');
  const original11=r11?await indexOriginalZip(zip11,r11):null;
  const gate11=r11?newIntakeReadback(r11,published,original11):null;
  for(const city of catalog.collections){
    assert(!isArchiveOnlyCollection(city));const cityCounts=hist(),hidden=[],c8=hist(),c9=hist(),hidden9=[];
    for(const f of city.sourceFiles){assert.equal(f.path.split('/')[1],city.id);assert.deepEqual(f,manifest.sources[f.path]);sourceDescriptors.add(f.path);}
    for(const logical of city.files){
      assert.equal(logical.split('/')[1],city.id);assert(!checked.has(logical));checked.add(logical);
      assert(/^baidu\/\d{6}\/(?:counties\/[a-zA-Z0-9_-]+\/)?points-\d{3,}\.json$/.test(logical));
      const a=manifest.assets[logical];assert.equal(a.storage,'pages');assert.equal(a.url,logical+'.gz');const f=path.join(data,a.url);assert(descendant(data,f));assert.equal(await realpath(f),f);assert((await lstat(f)).isFile());
      const zipped=meter(a.compressedBytes),plain=meter(a.bytes);let n=0;await pipeline(createReadStream(f),zipped.stream,createGunzip(),plain.stream,async stream=>{
        for await(const row of streamRecords(stream)){
          assert.equal(row[8],'baidu');const kind=categoryFor(row);inc(cityCounts,kind);inc(total,kind);n++;
          if(kind==='hidden'){assert.equal(row[9]?.extra?.hiddenAudit?.result,'confirmed');hidden.push(row[0]);}
          gate11?.observe(city.id,row,logical.includes('/counties/'));
          const x=row[9]?.extra,b=x?.sourceBatch;
          const label=b==='baidu-crawler-20261208'?'zip8':b==='baidu-sdata-list-20261208'?'txt8':b===r9.batch?'zip9':null;
          if(!label)continue; const fields=x.hiddenAudit?.fields;assert(fields&&/^[0-9a-f]{64}$/.test(x.sdataResponseSha256));
          const expected=fields.Roads===0&&fields.Links===0&&fields.HasTopo===0&&fields.TimeLine===1?'hidden':fields.Roads>0&&fields.Links>0&&fields.HasTopo===1&&fields.TimeLine>1?'time-machine':'unknown';
          assert.equal(kind,expected);assert(kind==='hidden'||kind==='time-machine',`Ineligible intake row published: ${row[0]}`);assert.equal(row[9].cityAssignment.id,city.id);
          inc(recent[label],kind);inc(label==='zip9'?c9:c8,kind);if(label==='zip9'&&kind==='hidden'){hidden9.push(row[0]);h9.push(row[0]);}
        }
      });
      assert.equal(n,a.count);assert.deepEqual(zipped.result(),{bytes:a.compressedBytes,sha256:a.compressedSha256});assert.deepEqual(plain.result(),{bytes:a.bytes,sha256:a.sha256});
    }
    verifyFourFieldCitySet(city.id,hidden,receipt);assert.equal(city.count,cityCounts.total);assert.deepEqual(city.displayCounts,cityCounts);
    for(const [r,c,t]of [[r8,c8,'addedTypes'],[r9,c9,'typeCounts']]){assert.equal(c.hidden,r.byCity[city.id]?.[t].hidden??0);assert.equal(c.timeMachine,r.byCity[city.id]?.[t]['time-machine']??0);}
    if(r9.byCity[city.id])assert.equal(hashIds(hidden9),r9.byCity[city.id].addedHiddenIdsSha256);
  }
  assert.deepEqual([...sourceDescriptors].sort(),Object.keys(manifest.sources).sort());assert.deepEqual([...checked].sort(),Object.keys(manifest.assets).sort());assert.equal(total.total,build.total);assert.equal(total.total,catalog.total);assert.equal(build.shards,checked.size);assert.equal(build.collections,published.size);
  assert.equal(hashIds(h9),r9.addedHiddenIdsSha256);for(const [label,types]of [['zip8',r8.zip.classification.added],['txt8',r8.txt.classification.added],['zip9',r9.evidence.archivedVerdicts]]){assert.equal(recent[label].hidden,types.hidden);assert.equal(recent[label].timeMachine,types['time-machine']);}
  const snapshot11=gate11?.finish();if(snapshot11)recent.zip11=snapshot11.added;
  const result={verified:true,revision,release:notes.current.version,archiveRows:sourceArchive.total,domesticSourceRows:national.total,hostedCollections:published.size,streetShards:checked.size,counts:total,newIntakePublished:recent,...(snapshot11?{intake1211:snapshot11}:{}),archiveOnly:{retainedCollections:archiveOnly.length,retainedRows:sum(archiveOnly,'count'),publishedRows:0},sizeBytes:publication.publishedBytes};
  await writeFile(path.resolve(root,output),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
