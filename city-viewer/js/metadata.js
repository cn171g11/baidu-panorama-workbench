import { convertCoordinate } from "./coordinates.js";
import { capturedValue } from "./panoid-time.js";

const PANORAMA_FIELDS = ["panoid", "longitude", "latitude", "road", "captured", "heading", "hasThumb", "hasPano", "provider"];
const FORBIDDEN_KEYS = /^(tencent|qq|qqpano|qqpanoid|tx|腾讯|腾讯街景|svid|rdid|sno|level0|providerSource)$/i;

function fail(message) { throw new Error(message); }
function own(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
function isBaiduProvider(value) { return value === "baidu" || value === "baidu_pano" || value === "百度"; }

function assertPlainBaiduRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) fail("Each row must be an object or nine-field array");
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.test(key) || /tencent|qq|svid|rdid|sno|level0/i.test(key)) fail(`Non-Baidu field is forbidden: ${key}`);
    if (key === "source" || key === "tags") inspectProvenance(record[key], key);
    if (/url|link/i.test(key)) inspectProvenance(record[key], key);
  }
}

function inspectProvenance(value, key = "") {
  if (Array.isArray(value)) { for (const item of value) inspectProvenance(item, key); return; }
  if (!value || typeof value !== "object") {
    if (typeof value === "string" && /^provider$/i.test(key) && value && !isBaiduProvider(value)) fail("Non-Baidu provenance is forbidden");
    if (typeof value === "string" && /^(source|tag|tags|history)$/i.test(key) && value && /tencent|qq|腾讯/i.test(value)) fail("Non-Baidu provenance is forbidden");
    if (typeof value === "string" && /url|link/i.test(key) && /tencent|qq|qq-map\.netlify\.app/i.test(value)) fail("Non-Baidu panorama URLs are forbidden");
    return;
  }
  for (const [childKey, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(childKey) || /tencent|qq|svid|rdid|sno|level0/i.test(childKey)) fail(`Non-Baidu field is forbidden: ${childKey}`);
    inspectProvenance(child, childKey);
  }
}

function isRealIsoDate(value) {
  const [datePart, timePart] = value.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return false;
  return !timePart || !Number.isNaN(Date.parse(value));
}

function normalizeRow(row) {
  if (Array.isArray(row)) {
    if (row.length < 8 || row.length > 10) fail("Panorama arrays must have eight data fields, provider, and optional extras");
    const [panoid, longitude, latitude, road, captured, heading, hasThumb, hasPano, provider, extras] = row;
    if (extras !== undefined && (!extras || typeof extras !== "object" || Array.isArray(extras))) fail("Optional panorama extras must be an object");
    if (extras) assertPlainBaiduRecord(extras);
    return [panoid, longitude, latitude, road, captured, heading, hasThumb, hasPano, provider, ...(extras === undefined ? [] : [extras])];
  }
  assertPlainBaiduRecord(row);
  const panoid = row.panoid ?? row.streetViewId;
  const road = row.road ?? row.streetName ?? "";
  const captured = row.captured ?? row.captureDateTime ?? row.captureDate ?? "";
  for (const [key, value] of [["panoid", panoid], ["longitude", row.longitude], ["latitude", row.latitude], ["road", road], ["captured", captured], ["heading", row.heading ?? null], ["hasThumb", row.hasThumb ?? false], ["hasPano", row.hasPano ?? true], ["provider", row.provider]]) {
    if (value === undefined) fail(`Missing field: ${key}`);
  }
  const extras = row.extras ?? ((row.links !== undefined || row.historical !== undefined || row.timeLine !== undefined || row.verification !== undefined || row.sourceType !== undefined || row.isHidden !== undefined || row.gapId !== undefined || row.x !== undefined || row.y !== undefined) ? { ...(row.links === undefined ? {} : { links: row.links }), ...(row.historical === undefined ? {} : { history: row.historical }), ...(row.timeLine === undefined ? {} : { timeLine: row.timeLine }), ...(row.verification === undefined ? {} : { verification: row.verification }), ...(row.sourceType === undefined ? {} : { sourceType: row.sourceType }), ...(row.isHidden === undefined ? {} : { isHidden: row.isHidden }), ...(row.gapId === undefined ? {} : { gapId: row.gapId }), ...(row.x === undefined ? {} : { x: row.x }), ...(row.y === undefined ? {} : { y: row.y }) } : undefined);
  if (extras !== undefined) assertPlainBaiduRecord(extras);
  const normalized = [panoid, row.longitude, row.latitude, road, captured, row.heading ?? null, row.hasThumb ?? false, row.hasPano ?? true, row.provider];
  if (extras !== undefined) normalized.push(extras);
  return normalized;
}

function validateRow(input, index) {
  let row;
  try { row = normalizeRow(input); } catch (error) { fail(`Row ${index + 1}: ${error.message}`); }
  const [panoid, lng, lat, road, captured, heading, hasThumb, hasPano, provider, extras] = row;
  if (typeof panoid !== "string" || !/^[\x21-\x7e]{1,256}$/.test(panoid)) fail(`Row ${index + 1}: panoid must be a non-empty printable ASCII string of at most 256 characters`);
  if (provider !== undefined && !isBaiduProvider(provider)) fail(`Row ${index + 1}: provider must be Baidu`);
  if (provider === undefined) fail(`Row ${index + 1}: missing provider marker`);
  row[8] = "baidu";
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) fail(`Row ${index + 1}: invalid coordinates`);
  if (typeof road !== "string" || typeof captured !== "string") fail(`Row ${index + 1}: road and captured must be strings`);
  if (captured && (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(captured) || !isRealIsoDate(captured))) fail(`Row ${index + 1}: captured must be an actual ISO date/time`);
  if (heading !== null && (!Number.isFinite(heading) || heading < 0 || heading >= 360)) fail(`Row ${index + 1}: heading must be null or in [0, 360)`);
  if (typeof hasThumb !== "boolean" || typeof hasPano !== "boolean") fail(`Row ${index + 1}: hasThumb and hasPano must be booleans`);
  if (extras !== undefined) {
    inspectProvenance(extras);
    for (const key of Object.keys(extras)) if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) fail(`Unsupported extras field: ${key}`);
    if (extras.district !== undefined && typeof extras.district !== "string") fail("extras.district must be a string");
    if (extras.links !== undefined && !(Array.isArray(extras.links) || (extras.links && typeof extras.links === "object"))) fail("extras.links must be an array or object");
    if (extras.links !== undefined) {
      const serialized = JSON.stringify(extras.links);
      if (serialized.length > 20000 || /tencent|qq\.com|map\.qq/i.test(serialized)) fail("extras.links contains forbidden or excessive content");
    }
    if (extras.history !== undefined && !(Array.isArray(extras.history) || (extras.history && typeof extras.history === "object"))) fail("extras.history must be an array or object");
    if (extras.history !== undefined && JSON.stringify(extras.history).length > 20000) fail("extras.history is too large");
  }
  return row;
}

function validateRows(rows, { seen = new Set(), offset = 0 } = {}) {
  if (!Array.isArray(rows)) fail("Rows must be an array");
  return Array.from(rows, (input, index) => {
    const row = validateRow(input, offset + index);
    if (seen.has(row[0])) fail(`Duplicate panoid in batch: ${row[0]}`);
    seen.add(row[0]);
    return row;
  });
}

function parseCsvLine(line) {
  const fields = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { value += '"'; i++; }
      else if (char === '"') quoted = false;
      else value += char;
    } else if (char === '"') {
      if (value) fail("Invalid CSV quote placement");
      quoted = true;
    } else if (char === ",") { fields.push(value); value = ""; }
    else value += char;
  }
  if (quoted) fail("Unclosed quoted CSV field");
  fields.push(value);
  return fields;
}

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return [];
  const first = parseCsvLine(lines[0]);
  const hasHeader = ["panoid", "streetviewid"].includes(first[0].trim().toLowerCase());
  const columns = hasHeader ? first.map(v => v.trim()) : PANORAMA_FIELDS;
  const rows = (hasHeader ? lines.slice(1) : lines).map((line, index) => {
    const fields = parseCsvLine(line);
    if (fields.length !== columns.length) fail(`CSV row ${index + (hasHeader ? 2 : 1)} has ${fields.length} columns; expected ${columns.length}`);
    const record = Object.fromEntries(columns.map((key, i) => [key, fields[i]]));
    for (const [canonical, aliases] of [["panoid", ["streetViewId"]], ["road", ["streetName"]], ["captured", ["captureDate", "captureDateTime"]]]) {
      const alias = aliases.find(key => record[key] !== undefined);
      if (record[canonical] === undefined && alias) record[canonical] = record[alias];
    }
    if (record.longitude === undefined || record.latitude === undefined || !record.longitude.trim() || !record.latitude.trim()) fail(`CSV row ${index + (hasHeader ? 2 : 1)} has empty coordinates`);
    record.longitude = Number(record.longitude);
    record.latitude = Number(record.latitude);
    if (record.heading === undefined || record.heading === "") record.heading = null;
    else record.heading = Number(record.heading);
    for (const key of ["hasThumb", "hasPano"]) {
      if (record[key] === undefined || record[key] === "") record[key] = key === "hasPano";
      else if (record[key] === "true") record[key] = true;
      else if (record[key] === "false") record[key] = false;
      else fail(`CSV ${key} must be true or false`);
    }
    return record;
  });
  return rows;
}

function parseJsonLines(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); } catch (error) { fail(`JSONL line ${index + 1}: ${error.message}`); }
  });
}

function parseReference(text) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const fields = parseCsvLine(line);
    if (fields.length !== 9) fail(`Reference row ${index + 1} must have exactly nine fields`);
    if (!fields[1].trim() || !fields[2].trim()) fail(`Reference row ${index + 1} has empty coordinates`);
    if (!isBaiduProvider(fields[8])) fail(`Reference row ${index + 1} provider marker must be Baidu`);
    const parseFlag = (value, label, fallback) => {
      if (value === "1" || value === "true") return true;
      if (value === "0" || value === "false") return false;
      if (value === "") return fallback;
      fail(`Reference row ${index + 1} ${label} must be 0/1 or false/true`);
    };
    return [fields[0], Number(fields[1]), Number(fields[2]), fields[3], fields[4], fields[5].trim() ? Number(fields[5]) : null, parseFlag(fields[6], "hasThumb", false), parseFlag(fields[7], "hasPano", true), "baidu"];
  });
}

// In this export schema source is a provider marker (not a file/observation label).
const CUSTOM_BASE_KEYS = new Set(['panoId', 'lng', 'lat', 'heading', 'source', 'provider', 'coordinateSystem', 'links', 'pitch', 'zoom', 'extra']);
function customCoordinateRow(record) {
  if (record.source !== undefined && !isBaiduProvider(record.source)) fail('customCoordinates source must be Baidu');
  const { panoId, lng, lat, heading, source, links, pitch, zoom, extra } = record;
  if (extra !== undefined && (!extra || typeof extra !== 'object' || Array.isArray(extra))) fail('customCoordinates.extra must be an object');
  for (const [key, value] of [['pitch', pitch], ['zoom', zoom]]) {
    if (value != null && !Number.isFinite(value)) fail(`customCoordinates.${key} must be finite or null`);
  }
  const extras = {};
  for (const [key, value] of Object.entries({ source, links, pitch, zoom })) if (value !== undefined) extras[key] = value;
  // Preserve original fields (including the compact date), not just their display forms.
  const rest = { ...extra };
  for (const [key, value] of Object.entries(record)) {
    if (CUSTOM_BASE_KEYS.has(key)) continue;
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) fail(`Unsupported source field: ${key}`);
    if (own(rest, key)) fail(`Ambiguous customCoordinates.extra field: ${key}`);
    rest[key] = value;
  }
  if (heading === 360) rest.originalHeading = 360;
  if (extra !== undefined || Object.keys(rest).length) extras.extra = rest;
  let captured = record.imageDate ?? extra?.imageDate ?? record.date ?? '';
  if (typeof captured === 'string') captured = captured.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  return [panoId, lng, lat, '', captured, heading === 360 ? 0 : heading ?? null, false, true, 'baidu', extras];
}

const ROW_KEYS = ['rows', 'points', 'panoramas', 'customCoordinates'];
function importBatch(text, { format, confirmedBaidu = false, coordinateSystem } = {}, skipDuplicates) {
  if (typeof text !== "string") fail("Import content must be text");
  text = text.replace(/^\uFEFF/, "");
  if (!["BD-09", "GCJ-02", "WGS84"].includes(coordinateSystem)) fail("Declare coordinateSystem as BD-09, GCJ-02, or WGS84");
  if (confirmedBaidu !== true) fail("Confirm that the source is Baidu metadata before importing");
  let payload;
  try {
    if (format === "json") payload = JSON.parse(text);
    else if (format === "jsonl") payload = parseJsonLines(text);
    else if (format === "csv") payload = parseCsv(text);
    else if (format === "reference") payload = parseReference(text);
    else fail(`Unsupported import format: ${format}`);
  } catch (error) {
    if (error instanceof SyntaxError) fail(`Invalid ${format.toUpperCase()} syntax: ${error.message}`);
    throw error;
  }
  let records = payload, custom = false;
  if (!Array.isArray(payload)) {
    if (!payload || typeof payload !== 'object') fail('JSON import must be an array or a record envelope');
    const keys = ROW_KEYS.filter(key => own(payload, key));
    if (keys.length !== 1 || !Array.isArray(payload[keys[0]])) fail('JSON import object must contain exactly one rows, points, panoramas or customCoordinates array');
    custom = keys[0] === 'customCoordinates';
    if (payload.provider !== undefined && !isBaiduProvider(payload.provider)) fail('Import provider must be Baidu');
    if (custom && payload.source !== undefined && !isBaiduProvider(payload.source)) fail('customCoordinates source must be Baidu');
    if (payload.coordinateSystem !== undefined && payload.coordinateSystem !== coordinateSystem) fail('Declared import coordinateSystem conflicts with supplied option');
    for (const key of Object.keys(payload)) if (key !== keys[0]) inspectProvenance({ [key]: payload[key] });
    records = payload[keys[0]];
  }
  const ids = new Set(), rows = [];
  let duplicateCount = 0, headingNormalized = 0;
  for (let index = 0; index < records.length; index++) {
    const value = records[index];
    try {
      let input;
      if (!custom && Array.isArray(value)) {
        if (value.length < 8 || value.length > 10) fail('Panorama arrays must have eight data fields, provider, and optional extras');
        if (value[8] !== undefined && !isBaiduProvider(value[8])) fail('provider marker must be Baidu');
        input = value[8] === undefined ? [...value, 'baidu'] : value;
      } else {
        assertPlainBaiduRecord(value);
        if (value.coordinateSystem !== undefined && value.coordinateSystem !== coordinateSystem) fail('coordinateSystem conflicts with supplied option');
        if (value.provider !== undefined && !isBaiduProvider(value.provider)) fail('provider marker must be Baidu');
        if (!custom) inspectProvenance(value); // Also inspect fields that normalization will discard.
        input = custom ? customCoordinateRow(value) : { ...value, provider: 'baidu' };
      }
      const row = validateRow(input, index);
      if (coordinateSystem !== 'BD-09') {
        [row[1], row[2]] = convertCoordinate(row[1], row[2], coordinateSystem, 'BD-09');
        if (Math.abs(row[1]) > 180 || Math.abs(row[2]) > 90) fail('Converted coordinates are out of range');
      }
      // Even a duplicate must pass every validation check; imports are all or nothing.
      if (custom && value.heading === 360) headingNormalized++;
      if (ids.has(row[0])) {
        if (!skipDuplicates) fail(`Duplicate panoid in batch: ${row[0]}`);
        duplicateCount++;
      } else { ids.add(row[0]); rows.push(row); }
    } catch (error) {
      if (/^Row \d+:/.test(error.message)) throw error;
      fail(`Row ${index + 1}: ${error.message}`);
    }
  }
  return { rows, inputCount: records.length, duplicateCount, headingNormalized, payload };
}

function parseImport(text, options) { return importBatch(text, options, false).rows; }
export function parseLocalImport(text, options) { return importBatch(text, options, true); }

function filterRows(rows, { query = "", road = "", date = "" } = {}) {
  const q = String(query).trim().toLocaleLowerCase();
  if (!q && !road && !date) return rows;
  return rows.filter(row => {
    if (road && row[3] !== road) return false;
    const captured = q || date ? capturedValue(row) : '';
    if (date && !captured.startsWith(date)) return false;
    if (!q) return true;
    return `${row[0]} ${row[3]} ${captured} ${row[1]} ${row[2]}`.toLocaleLowerCase().includes(q);
  });
}
function baiduPanoramaUrl(panoid, metadata = {}) {
  if (typeof panoid !== "string" || !panoid.trim()) fail("panoid must be a non-empty string");
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const extras = metadata && typeof metadata === 'object' ? metadata : {};
  const x = extras.x ?? extras.baiduMercatorX, y = extras.y ?? extras.baiduMercatorY;
  const heading = finite(extras.heading) ? ((extras.heading % 360) + 360) % 360 : 0;
  const pitch = finite(extras.pitch) ? Math.max(-90, Math.min(90, extras.pitch)) : 0;
  // Archive zoom is panorama zoom (often 0), NOT the base-map tile zoom.
  // Without BD09MC, the official viewer resolves location from the panoid itself.
  const center = finite(x) && finite(y) && Math.abs(x)<=21000000 && Math.abs(y)<=13000000 ? `@${x},${y},19z` : '';
  const hash = new URLSearchParams({panoid,panotype:'street',heading:String(heading),pitch:String(pitch),l:'19',tn:'B_NORMAL_MAP',sc:'0',newmap:'1',shareurl:'1',pid:panoid});
  return `https://map.baidu.com/${center}#${hash.toString().replaceAll('+','%20')}`;
}
function mergeRows(existing, incoming) {
  const left = validateRows(existing);
  const right = validateRows(incoming);
  const ids = new Set(left.map(row => row[0]));
  for (const row of right) {
    if (ids.has(row[0])) fail(`Duplicate panoid already exists: ${row[0]}`);
    ids.add(row[0]);
  }
  return [...left, ...right];
}

export { baiduPanoramaUrl, filterRows, mergeRows, parseImport, validateRows };
