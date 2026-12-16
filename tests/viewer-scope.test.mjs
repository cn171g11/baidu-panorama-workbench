import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { isArchiveOnlyCollection } from '../city-viewer/js/archive-only-collections.js';

const province='山东省', city='滨州', id='371600', county='371602', other='370100';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const bounds=[117,37,117,37];
const countyPath=`baidu/${id}/counties/${county}/points-001.json`;
const unmatchedPath=`baidu/${id}/counties/unmatched/points-001.json`;
const pathFor=(id,index=1)=>`baidu/${id}/points-${String(index).padStart(3,'0')}.json`;
const row=(id,sourceType)=>[id,117,37,'路','2024-01-01',null,false,true,'baidu',{sourceType,...(sourceType==='hidden'?{isHidden:true}:{})}];
const pack=rows=>{const plain=Buffer.from(JSON.stringify(rows)),gzip=gzipSync(plain);return {gzip,meta:{count:rows.length,bytes:plain.length,sha256:hash(plain),compressedBytes:gzip.length,compressedSha256:hash(gzip)}};};
const json=value=>new Response(JSON.stringify(value));

function setup(t,search=''){
  class Element {
    constructor(text='',value=''){this.textContent=text;this.value=value;this.options=[];this.dataset={};this.style={setProperty(){}};this.events={};}
    set innerHTML(value){if(value.startsWith('<option'))this.replaceChildren(new Element('', ''));}
    replaceChildren(...children){this.options=children;this.value=children[0]?.value??'';}
    add(option){this.options.push(option);}
    setAttribute(attr,value){this[attr]=value;}
    removeAttribute(attr){delete this[attr];}
    querySelector(){return new Element();}
    querySelectorAll(){return [];}
    append(){}
    getBoundingClientRect(){return {height:100};}
    addEventListener(name,fn){this.events[name]=fn;}
    fire(name){return this.events[name]?.({target:this});}
  }
  const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element('',id==='kind-filter'?'all':''));return elements.get(id);};
  const window={addEventListener(){}};
  const globals={document:{getElementById:get,createElement:()=>new Element(),querySelectorAll:()=>[],addEventListener(){},body:new Element()},window,location:{search},Option:Element};
  for(const [key,value] of Object.entries(globals)){
    const saved=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
    t.after(()=>{if(saved)Object.defineProperty(globalThis,key,saved);else delete globalThis[key];});
  }
  return {get,snapshot:()=>window.__BAIDU_WORKBENCH__?.getState(),has:id=>elements.has(id)};
}

async function until(condition){
  for(let i=0;i<500;i++){const result=condition();if(result)return result;await delay(3);}
  assert.fail('Timed out waiting for viewer state');
}

function mockPublication(t,{alias=false}={}){
  const flat=(id,name,province,files,extra={})=>({id,adcode:id,name,province,coordinateSystem:'BD-09',bounds,count:files.length,files,shardMaxRows:1,...extra});
const catalogCollections=[
    {...flat(id,city,province,[countyPath,unmatchedPath]),partition:'osm-county-wgs84-v1',partitionSummary:{matched:1,unmatched:1,ambiguous:0,total:2},counties:[{id:county,cityId:id,osmRelationId:'777',name:alias?'新名区':'滨城区',coordinateSystem:'BD-09',kind:'county',bounds,count:1,files:[countyPath]},{id:'unmatched',cityId:id,name:'未匹配',coordinateSystem:'BD-09',kind:'unmatched',bounds,count:1,files:[unmatchedPath]}]},
    flat(other,'济南',province,[pathFor(other)]),
    flat('191001','克罗地亚 · 测试','克罗地亚',[pathFor('191001')]),
  ];
  const collections=catalogCollections.filter(c=>!isArchiveOnlyCollection(c));
  const packs=new Map([[countyPath,pack([row('hidden','hidden')])],[unmatchedPath,pack([row('history','time-machine')])],[pathFor(other),pack([row('regular','regular')])]]);
  const assets=Object.fromEntries([...packs].map(([path,{meta}])=>[path,{...meta,url:path+'.gz'}]));
  const blueRow=(panoid,name,countyId)=>[panoid,12345678.9,3456789.01,`${province}|${city}市`,117,37,{source:'OpenStreetMap',match:'matched',province,city:city+'市',county:name,countyId}];
  const key='a'.repeat(16),blueFile=`${key}/points-001.json.gz`,blue=pack([blueRow('fixture-blue',alias?'旧名区':'滨城区','osm-r777')]);
  const requests=[];
  let stallProvince=false,stalledBlue,stalledStreet;
  function hold(request){const response=new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array([0]));},cancel(){request.bodyCancelled=true;}}));return response;}
  t.mock.method(globalThis,'fetch',async (input,{signal})=>{
    const path=String(input).split('/data/').at(-1),request={path,signal};requests.push(request);
    if(path==='catalog.json')return json({schemaVersion:1,provider:'baidu',coordinateSystem:'BD-09',updatedAt:null,total:3,collections});
    if(path==='asset-manifest.json')return json({schemaVersion:1,provider:'baidu',codec:'gzip',source:'github-pages',assets});
    if(path==='blue-dots/parts-manifest.json')return json({schemaVersion:1,coordinateSystem:'BD09MC / BD09LL',total:1,parts:[{province,file:'province.json.gz',rows:1,bytes:blue.gzip.length,sha256:hash(blue.gzip)}]});
    if(path.endsWith('county-matched-manifest.json'))return json({schemaVersion:1,parts:[]});
    if(path.endsWith('national-county-directory.json'))return json({cities:[{province,name:city+'市',counties:[{name:alias?'旧名区':'滨城区',id:'osm-r777'},{name:'无街景县'}]},{province,name:'济南市',counties:[{name:'历下区'}]}]});
    if(path.endsWith('city-manifest.json'))return json({schemaVersion:1,provider:'baidu',source:'github-pages',coordinateSystem:'BD09MC / BD09LL',partition:'blue-city-v1',shardMaxRows:25,total:1,collections:[{key,province,name:city,count:1,bounds,files:[blueFile]}],assets:{[blueFile]:{...blue.meta,url:blueFile}}});
    if(path==='blue-dots/province.json.gz'){
      if(stallProvince){stalledBlue=request;return hold(request);}
      return new Response(blue.gzip);
    }
    if(path===`blue-dots-cities/${blueFile}`)return new Response(blue.gzip);
    if(path===countyPath+'.gz' && stallProvince && !stalledStreet){stalledStreet=request;return hold(request);}
    const payload=packs.get(path.slice(0,-3));assert(payload,`Unexpected request: ${path}`);return new Response(payload.gzip);
  });
  return {requests,stall:()=>{stallProvince=true;},stalled:()=>stalledBlue&&stalledStreet&&{blue:stalledBlue,street:stalledStreet},blueFile};
}

test('viewer loads full province, aborts both in-flight province bodies on city selection, and has no overseas entry',async t=>{
  const {get,snapshot,has}=setup(t),mock=mockPublication(t);
  const html=await readFile(new URL('../city-viewer/index.html',import.meta.url),'utf8');
  assert.equal((html.match(/>全球（非中国）<\/button>/g)||[]).length,0);
  await import('../city-viewer/js/app.js');
  await until(()=>snapshot()?.ready);
  const provinceFilter=get('province-filter'),cityFilter=get('city-filter'),kind=get('kind-filter');
  assert(!provinceFilter.options.some(option=>option.value==='海外'));
  assert.equal(has('load-global'),false);
  kind.value='regular';provinceFilter.value=province;provinceFilter.fire('change');
  await until(()=>!snapshot().loading&&snapshot().rows===3);
  assert.equal(snapshot().kind,'all');
  assert.equal(snapshot().blueCount,1);
  assert.deepEqual(mock.requests.filter(r=>r.path.startsWith('baidu/')).map(r=>r.path),[countyPath,unmatchedPath,pathFor(other)].map(path=>path+'.gz'));

  await globalThis.window.__blueDotsBridge.load('河北省');
  mock.stall();provinceFilter.fire('change');
  const stalled=await until(mock.stalled),cut=mock.requests.length;
  cityFilter.value=id;cityFilter.fire('change');
  assert(stalled.blue.signal.aborted,'province blue transfer must abort during the change event');
  assert(stalled.street.signal.aborted,'province street transfer must abort during the change event');
  await until(()=>!snapshot().loading&&snapshot().rows===2&&snapshot().blueCount===1);
  assert(stalled.blue.bodyCancelled&&stalled.street.bodyCancelled);
  assert.equal(snapshot().blueScope,'city');
  assert.equal(snapshot().county,'all');
  assert.deepEqual(mock.requests.slice(cut).map(r=>r.path).filter(path=>path.endsWith('.gz')).sort(),[countyPath+'.gz',unmatchedPath+'.gz',`blue-dots-cities/${mock.blueFile}`].sort());
  const counties=get('county-filter');
  const matching=counties.options.filter(option=>option.textContent.startsWith('滨城区'));
  assert.equal(matching.length,1,'A real county appearing in both directories must not have a second blue-only entry');
  assert.equal(matching[0].dataset.countyName,'滨城区');
  counties.value=matching[0].value;counties.fire('change');
  await until(()=>!snapshot().loading&&snapshot().rows===1);
  assert.equal(snapshot().blueMapCount,1);
  kind.value='hidden';kind.fire('change');
  assert.equal(snapshot().rows,1);assert.equal(snapshot().blueMapCount,0);
  assert.equal(get('record-rows').options.length,1);
  counties.value='blue:无街景县';counties.fire('change');
  assert.equal(snapshot().rows,0);assert.equal(snapshot().blueMapCount,0);
  assert.match(get('list-empty').textContent,/县级|分县/);
  cityFilter.value=other;cityFilter.fire('change');
  await until(()=>!snapshot().loading&&snapshot().rows===1);
  const flatStart=mock.requests.length;
  counties.value='blue:历下区';counties.fire('change');
  assert.equal(snapshot().rows,0);assert.equal(snapshot().loadedSelection,null);
  assert(!mock.requests.slice(flatStart).some(r=>r.path.startsWith('baidu/')),'Flat city points without county evidence must not be fetched as county rows');
  assert.match(get('list-empty').textContent,/县级|分县/);
  assert(provinceFilter.options.some(o=>o.value==='台湾省'));
  assert(!mock.requests.some(r=>r.path.includes('191001')||r.path.includes('overseas')));
});

// The legacy county token came from the blue/OSM directory, not the street catalog.
// Its final canonical partition can only become known when that asynchronous directory arrives.
test('a legacy blue county deep link resolves its OSM relation despite a renamed district, without ever downloading the whole city',async t=>{
  const {get,snapshot}=setup(t,'?city='+id+'&county='+encodeURIComponent('blue:旧名区')+'&kind=hidden');
  const mock=mockPublication(t,{alias:true});await import('../city-viewer/js/app.js?county-legacy-osm');
  await until(()=>snapshot()?.ready&&!snapshot().loading&&snapshot().loadedSelection===id+':'+county+':all');
  assert.equal(snapshot().rows,1);assert.equal(snapshot().blueVisibleCount,1);assert.equal(snapshot().kind,'hidden');
  assert.equal(get('county-filter').value,county);assert(!get('county-filter').options.some(o=>o.value==='blue:旧名区'));
  assert.deepEqual(mock.requests.filter(r=>r.path.startsWith('baidu/')).map(r=>r.path),[countyPath+'.gz']);
});
test('a stale county link on a flat city never opens a citywide hidden list',async t=>{
  const {get,snapshot}=setup(t,'?city='+other+'&county=999999&kind=hidden');
  const mock=mockPublication(t);await import('../city-viewer/js/app.js?county-flat-deep-link');
  await until(()=>snapshot()?.ready&&!snapshot().loading&&snapshot().county==='999999');
  assert.equal(snapshot().visibleCount,0);assert.equal(snapshot().loadedSelection,null);
  assert.match(get('list-empty').textContent,/县级.*未收录/);
  assert(!mock.requests.some(r=>r.path.startsWith('baidu/')));
});

// Two street points 3 px apart overlap. Probe their centres, thick white rims and
// the pixels just outside the fixed 6 px footprint for every street colour; blue
// dots keep their own fixed smaller white-rimmed marker without overlap conditionals.
test('every street colour shares one white-rimmed marker and blue dots keep their fixed smaller marker',async t=>{
  const {createMap,renderMap,projectForBasemap}=await import('../city-viewer/js/map.js');
  const street=[row('close-A','hidden'),row('close-B','hidden')];street[1][1]+=.0001;
  const blue=[['shared-blue',...street[0].slice(1,9),{blueDot:true}]];
  const left=projectForBasemap(...street[0].slice(1,3),'amap')[0],right=projectForBasemap(...street[1].slice(1,3),'amap')[0];
  let active=[40,43,41.5,36.5,35.5,33.8,46.5,47.5,49.2].map(x=>({x,y:40}));let circles=[];
  const paint=(colour,inside)=>{for(const p of active)if(circles.some(([x,y,r])=>inside(Math.hypot(x-p.x,y-p.y),r)))p.colour=colour;};
  const ctx={setTransform(){},clearRect(){active.forEach(p=>{p.colour=null;});},beginPath(){circles=[];},moveTo(){},arc(x,y,r){circles.push([x,y,r]);},
    fill(){paint(this.fillStyle,(d,r)=>d<=r);},stroke(){paint(this.strokeStyle,(d,r)=>Math.abs(d-r)<=this.lineWidth/2);}};
  const map={setView(){return this;},on(){},getPane:()=>({appendChild(){}}),getSize:()=>({x:100,y:80}),containerPointToLayerPoint:()=>({}),
    getPixelOrigin:()=>({add:()=>({x:0,y:0})}),getZoomScale:()=>1,getCenter:()=>({lng:117,lat:37}),getZoom:()=>15,fitBounds(){},project:([,lng])=>({x:40+3*(lng-left)/(right-left),y:40})};
  class Layer{addTo(m){this.onAdd(m);return this;}static extend(methods){return Object.assign(class extends Layer{}.prototype,methods).constructor;}}
  const before={L:globalThis.L,frame:globalThis.requestAnimationFrame};globalThis.requestAnimationFrame=()=>1;
  globalThis.L={map:()=>map,DomUtil:{create:()=>({style:{},getContext:()=>ctx}),setPosition(){}},Layer,tileLayer:()=>({addTo(){}})};
  t.after(()=>{if(before.L)globalThis.L=before.L;else delete globalThis.L;if(before.frame)globalThis.requestAnimationFrame=before.frame;else delete globalThis.requestAnimationFrame;});
  const state=createMap({classList:{toggle(){}},dispatchEvent(){}});assert(state);
  const sample=(rows,blueRows=[],probeList=[40,43,41.5,36.5,35.5,33.8,46.5,47.5,49.2].map(x=>({x,y:40})))=>{
    active=probeList;renderMap(state,rows,'points',[],blueRows);state.canvasLayer.draw();
    return active.map(p=>p.colour);
  };
  const red='#FF1A1A',white='#fff',blueCentre='#27A9FF';
  const hidden=[red,red,red,red,white,null,red,white,null];
  assert.deepEqual(sample(street),hidden,'Street points render as 4 px cores inside 2 px white rims');
  for(const [kind,colour] of [['regular','#FFD400'],['time-machine','#B47AF0'],['unknown','#00E5FF']]){
    const pair=street.map(([id,lng])=>[id,lng,...row(id,kind).slice(2)]);
    const expected=[colour,colour,colour,colour,white,null,colour,white,null];
    assert.deepEqual(sample(pair),expected,`${kind} uses the exact same marker footprint as hidden`);
  }
  const distantBlue=blue[0].slice();distantBlue[1]+=.001;
  assert.deepEqual(sample(street,[distantBlue]),hidden,'An unrelated blue dot must not change street markers');
  const blueProbes=[40,39,37.5,36.5,35.5,33.8,43.5,47].map(x=>({x,y:40}));
  assert.deepEqual(sample([street[0]],blue,blueProbes),[blueCentre,blueCentre,white,red,white,null,red,null],
    'Coincident blue and hidden dots keep both fixed marker geometries visible without a special case');
  assert.deepEqual(sample(street),hidden,'Filtering out blue dots leaves the same fixed street marker');
});
