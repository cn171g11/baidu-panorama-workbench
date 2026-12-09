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
import {createGunzip} from 'node:zlib';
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
async function main(){
  const [site,revision,output,...extra]=process.argv.slice(2);assert(!extra.length&&/^dist\/[a-zA-Z0-9_-]+$/.test(site)&&/^[0-9a-f]{40}$/.test(revision)&&/^dist\/[\w-]+\.json$/.test(output),'Usage: verify_domestic_snapshot.mjs dist/SITE COMMIT dist/NEW-REPORT.json');
  const dest=path.resolve(root,site),data=path.join(dest,'city-viewer/data');assert.equal(await realpath(dest),dest);
  const entries=['index.html','city-viewer/index.html','city-viewer/report.html','city-viewer/css/theme.css','config/release-notes.json','config/streetview-audit.json',...PUBLIC_MODULES.map(name=>'city-viewer/js/'+name)];
  for(const name of entries){
    const fromGit=execFileSync('git',['show',revision+':'+name],{cwd:root,encoding:'utf8',maxBuffer:4*1024*1024});
    const published=await readFile(path.join(dest,name),'utf8');
    assert.equal(published.replaceAll('\r\n','\n'),fromGit.replaceAll('\r\n','\n'),'Stale or different published module/entry: '+name);
  }
  const [build,catalog,national,manifest,stats,sourceArchive,r8,r9,receipt,notes,publication]=await Promise.all([
    path.join(dest,'build.json'),path.join(data,'catalog.json'),path.join(data,'national-catalog.json'),path.join(data,'asset-manifest.json'),path.join(data,'imports/source-summary.json'),path.join(root,'data/catalog.json'),path.join(root,'data/imports/intake-1208.json'),path.join(root,'data/imports/intake-1209.json'),path.join(root,'config/reviews/hidden-four-field-audit.json'),path.join(dest,'config/release-notes.json'),path.join(dest,'publication.json')].map(json));
  assert.equal(build.commit,revision);assert.equal(manifest.revision,revision);assert.equal(publication.commit,revision);assert.equal(manifest.source,'github-pages');assert.equal(manifest.codec,'gzip');assert.equal(catalog.provider,'baidu');assert.equal(build.publishedDataSource,'github-pages');
  assert.deepEqual(catalog.publication,build.publication);assert.equal(publication.hostedPanoids,build.total);assert.equal(notes.current.version,notes.releases[0].version);assert.equal(notes.releases[0].hiddenPolicy.idsSha256,receipt.idsSha256);
  const allowed=sourceArchive.collections.filter(c=>!isArchiveOnlyCollection(c)),published=new Set(catalog.collections.map(c=>c.id));
  const archiveOnly=sourceArchive.collections.filter(isArchiveOnlyCollection);assert.equal(archiveOnly.length,28);assert.equal(sum(archiveOnly,'count'),97);
  assert.deepEqual(national.collections.map(c=>c.id).sort(),allowed.map(c=>c.id).sort());assert.equal(national.total,sum(allowed,'count'));assert.equal(catalog.publication.sourcePanoids,national.total);assert.equal(catalog.publication.sourceCities,allowed.length);
  const cfg=await json(path.join(root,'config/pages-publication.json'));assert.deepEqual([...published].sort(),cfg.cities.slice().sort());assert.equal(stats.uniquePanoids,build.total);assert.deepEqual(catalog.importSummary,stats);assert(stats.files.every(f=>published.has(f.city)));
  assert.deepEqual([...new Set(Object.keys(manifest.sources).map(k=>k.split('/')[1]))].sort(),[...published].sort());
  const physical=await files(path.join(data,'baidu'),'baidu/');assert.deepEqual(physical.sort(),Object.values(manifest.assets).map(a=>a.url).sort());
  const sourceDescriptors=new Set(),checked=new Set(),total=hist(),recent={zip8:hist(),txt8:hist(),zip9:hist()},h9=[];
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
  const result={verified:true,revision,release:notes.current.version,archiveRows:sourceArchive.total,domesticSourceRows:national.total,hostedCollections:published.size,streetShards:checked.size,counts:total,newIntakePublished:recent,archiveOnly:{retainedCollections:archiveOnly.length,retainedRows:sum(archiveOnly,'count'),publishedRows:0},sizeBytes:publication.publishedBytes};
  await writeFile(path.resolve(root,output),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
