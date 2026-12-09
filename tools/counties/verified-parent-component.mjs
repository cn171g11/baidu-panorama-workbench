// Deliberately not a generic way to use a failed boundary. Only this reviewed receipt
// and the exact WGS84 snapshots it pins can create a partial-fence capability.
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { prepareCountyMatcher } from './geometry.mjs';

const RECEIPT = '27b244ff7eff07c0cca673519a10396ef6b0852a6a44067bac5a6265f07b0ac0';
const CITY = '810000', RELATION = '913110';
const capabilities = new WeakMap();
function freezeGeometry(value) {
  if (value && typeof value==='object') { for(const child of Object.values(value))freezeGeometry(child); Object.freeze(value); }
  return value;
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (ok, message) => { if (!ok) throw Error('Invalid HK partial parent component: ' + message); };
async function readRegular(file, max, optional = false) {
  let stat;
  try { stat = await lstat(file); } catch (error) { if (optional && error.code === 'ENOENT') return null; throw error; }
  check(stat.isFile() && stat.size <= max && await realpath(file) === file, 'unsafe file or size');
  const bytes = await readFile(file); check(bytes.length === stat.size, 'size changed'); return bytes;
}

// Use exact decimal integer arithmetic on this small, fixed HK geometry, without
// snapping or numerical repair. Query coordinates outside the HK envelope never
// enter these helpers. Inputs to the geometry proof have at most 7 decimal places.
const SCALE = 17;
function fixed(n, native) {
  const [whole, frac = ''] = String(n).split('.');
  check(/^\d+$/.test(whole) && /^\d*$/.test(frac) && frac.length <= (native ? 7 : SCALE), 'unrepresentable HK coordinate');
  return BigInt(whole + frac.padEnd(SCALE, '0'));
}
const point = (p, native = false) => [fixed(p[0], native), fixed(p[1], native)];
const orientation = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
const min = (a,b) => a<b?a:b, max = (a,b) => a>b?a:b;
const between = (x,a,b) => min(a,b)<=x && x<=max(a,b);
const on = (p,a,b) => between(p[0],a[0],b[0]) && between(p[1],a[1],b[1]) && orientation(a,b,p)===0n;
function intersects(a,b,c,d) {
  if (max(a[0],b[0])<min(c[0],d[0]) || max(c[0],d[0])<min(a[0],b[0]) || max(a[1],b[1])<min(c[1],d[1]) || max(c[1],d[1])<min(a[1],b[1])) return false;
  return (orientation(a,b,c)*orientation(a,b,d)<0n && orientation(c,d,a)*orientation(c,d,b)<0n) || on(a,c,d) || on(b,c,d) || on(c,a,b) || on(d,a,b);
}
function ring(positions) {
  const points=positions.map(p=>point(p,true));
  const bounds=points.reduce(([x,y,X,Y],[u,v])=>[min(x,u),min(y,v),max(X,u),max(Y,v)], [...points[0],...points[0]]);
  return {points,bounds};
}
// -1 outside, 0 on boundary, 1 inside. Bounds are only an early rejection.
function locate(p,r) {
  const [x,y,X,Y]=r.bounds;
  if (p[0]<x || p[1]<y || p[0]>X || p[1]>Y) return -1;
  let winding=0;
  for (let i=1;i<r.points.length;i++) {
    const a=r.points[i-1], b=r.points[i];
    if (on(p,a,b)) return 0;
    if (a[1]<=p[1] && b[1]>p[1] && orientation(a,b,p)>0n) winding++;
    if (a[1]>p[1] && b[1]<=p[1] && orientation(a,b,p)<0n) winding--;
  }
  return winding ? 1 : -1;
}
function closedShellsDisjoint(a,b) {
  // The individual shells have passed the existing simple-ring validator.
  for (let i=1;i<a.points.length;i++) for (let j=1;j<b.points.length;j++) {
    if (intersects(a.points[i-1],a.points[i],b.points[j-1],b.points[j])) return false;
  }
  return locate(a.points[0],b)===-1 && locate(b.points[0],a)===-1;
}
function inDistrict(p,polygons) {
  let inside=false;
  for(const [outer,...holes] of polygons) {
    const side=locate(p,outer); if(side===0)return false; if(side!==1)continue;
    const excluded=holes.map(h=>locate(p,h)); if(excluded.includes(0))return false;
    if(!excluded.includes(1))inside=true;
  }
  return inside;
}

export function assertVerifiedParentComponent(value, cityId, districtFeatures) {
  check(capabilities.has(value) && cityId === CITY, 'unverified capability or wrong city');
  check(sha(JSON.stringify(districtFeatures))===capabilities.get(value), 'mismatched publishing district geometry');
}
export async function loadVerifiedParentComponent({root,cityId,boundaryInfo,geometryBytes,metadataBytes}) {
  if (cityId !== CITY) return null;
  root=path.resolve(root);
  const receiptBytes=await readRegular(path.join(root,'config/reviews/hk-parent-component.json'),16384,true);
  if (!receiptBytes) return null; // no opt-in: retain the existing whole-parent rejection
  check(sha(receiptBytes)===RECEIPT,'receipt SHA-256');
  const r=JSON.parse(receiptBytes);
  check(r.cityId===CITY && r.parentRelationId===RELATION && r.mode==='partial-native-component' && r.fullParentUsable===false,'identity');
  check(sha(metadataBytes)===r.metadataSha256 && sha(geometryBytes)===r.countyGeometrySha256,'districts/metadata SHA-256');
  check(isDeepStrictEqual(boundaryInfo,JSON.parse(metadataBytes)) && boundaryInfo.cityId===CITY && boundaryInfo.parentRelationId===RELATION && boundaryInfo.parentUsable===false && boundaryInfo.parentGeometryRetainedForAuditOnly===true && boundaryInfo.parentRawSha256===r.parentRawSha256 && boundaryInfo.rawSha256===r.countyRawSha256,'original failed parent/source binding');
  const bytes=await readRegular(path.join(root,'config/osm-counties/810000.parent.geojson'),65536);
  check(sha(bytes)===r.parentGeometrySha256 && bytes.length===boundaryInfo.parentBytes,'complete parent SHA-256/size');
  const original=JSON.parse(bytes), polys=original.geometry.coordinates, index=r.componentIndex;
  check(original.properties.osmRelationId===RELATION && original.properties.snapshotGeometryUsable===false && original.geometry.type==='MultiPolygon' && polys.length===13 && index===11,'unexpected parent');
  const geometry={type:'Feature',properties:{id:'osm-r913110',name:'香港（已核原生组件）',osmRelationId:RELATION,adminLevel:3},geometry:{type:'Polygon',coordinates:polys[index]}};
  check(sha(JSON.stringify(geometry.geometry))===r.componentGeometrySha256 && polys[index].length===1 && polys[index][0].length===r.nativeComponentEdges+1,'component SHA-256/rings');
  check(isDeepStrictEqual(r.deniedComponentIndexes,polys.map((_,i)=>i).filter(i=>i!==index)),'unaccounted component');
  // Whole-parent failure remains authoritative. Never repair it or generalize
  // this rule to other parents. Shells of excluded components are DENIAL masks only.
  prepareCountyMatcher([geometry]);
  const main=ring(polys[index][0]), denied=[];
  for (const i of r.deniedComponentIndexes) {
    const [outer,...holes]=polys[i];
    prepareCountyMatcher([{...geometry,geometry:{type:'Polygon',coordinates:[outer]}}]);
    // Prove each hole is contained by the denial shell without treating #0's touching holes as valid together.
    for(const hole of holes)prepareCountyMatcher([{...geometry,geometry:{type:'Polygon',coordinates:[outer,hole]}}]);
    const mask=ring(outer); check(closedShellsDisjoint(main,mask),'component touches, intersects or contains a denial shell'); denied.push(mask);
  }
  const counties=JSON.parse(geometryBytes), matcher=prepareCountyMatcher(counties), byId=new Map(), missing=[];
  for (const item of r.districts) {
    const id='osm-r'+item.relation, f=counties.features.find(f=>f.properties.id===id);
    const assoc=boundaryInfo.associations.find(a=>a.id===id);
    check(f?.properties.osmRelationId===item.relation && f.properties.adminLevel===6 && !byId.has(id) && assoc?.status==='candidate' && assoc.unresolvedAdminCentres===0 && isDeepStrictEqual(assoc.adminCentreRefs,item.centres.map(c=>c.nodeId)),'district/centre identity');
    const polygons=(f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates).map(p=>p.map(ring));
    for(const centre of item.centres) {
      const p=point(centre.wgs84,true);
      check(locate(p,main)===1 && denied.every(mask=>locate(p,mask)===-1) && matcher.assign(...centre.wgs84).county?.id===id && inDistrict(p,polygons),'centre outside component or its own district');
    }
    if(!item.centres.length)missing.push(item.relation);
    byId.set(id,polygons);
  }
  check(byId.size===counties.features.length && byId.size===18,'incomplete reviewed district set');
  const provenance=Object.freeze({mode:r.mode,receiptId:r.id,receiptSha256:RECEIPT,parentRelationId:RELATION,fullParentUsable:false,componentIndex:index,componentGeometrySha256:r.componentGeometrySha256,parentGeometrySha256:r.parentGeometrySha256,districtsWithoutCentre:Object.freeze(missing)});
  // The exact disjointness and uniqueness checks above are *not* replaced by a
  // city label, panoid, nearest point, or distance to the rejected component.
  const allows=(lng,lat,id)=>{
    if(!byId.has(id) || !Number.isFinite(lng) || !Number.isFinite(lat) || lng<113 || lng>115 || lat<22 || lat>23)return false;
    const p=point([lng,lat]);
    return locate(p,main)===1 && denied.every(mask=>locate(p,mask)===-1) && matcher.assign(lng,lat).county?.id===id && inDistrict(p,byId.get(id));
  };
  const strictSourceNote='香港完整父界未通过校验（parentUsable=false）。仅使用固定 SHA 的原生组件 #11；每点须在组件与唯一区面的严格内部。边界、其它组件及无匹配点不推定归属。这不是香港或区全域覆盖证明。';
  const publicationFields={partialParent:provenance,matchBasis:strictSourceNote,associationBasis:'partial-native-component-and-unique-district',associationCaveat:strictSourceNote,
    associations:structuredClone(boundaryInfo.associations).map(a=>{
      const noCentre=missing.includes(a.osmRelationId);
      return {...a,status:noCentre?'candidate':'associated',basis:noCentre?'no-osm-admin-centre-partial-fence-required':'osm-admin-centre-strictly-in-district-and-partial-parent',
        reason:noCentre?'源关系无显式行政中心，仅采用逐点严格空间匹配。':'源行政中心位于本区及已核验父界组件内部；每个点仍独立匹配。'};
    })};
  const value=Object.freeze({geometry:freezeGeometry(geometry),provenance,publicationFields:freezeGeometry(publicationFields),allows});
  capabilities.set(value,sha(JSON.stringify(counties)));
  return value;
}
