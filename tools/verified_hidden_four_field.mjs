import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Two policies may be published. The legacy boolean policy is retained only so older
// snapshots and fixtures still validate; the four-field policy is the current rule.
export const LEGACY_POLICY = 'source-isHidden-boolean-v1';
export const FOUR_FIELD_POLICY = 'sdata-four-field-2026-12-06';
export const KNOWN_POLICIES = Object.freeze([LEGACY_POLICY, FOUR_FIELD_POLICY]);

// Read at call time so a rebuilt receipt is never masked by a module-load-time snapshot.
export function loadFourFieldReceipt() {
  return JSON.parse(readFileSync(new URL('../config/reviews/hidden-four-field-audit.json', import.meta.url), 'utf8'));
}

export function verifyFourFieldCitySet(city, ids, expected) {
  const receipt = expected ?? loadFourFieldReceipt();
  if (receipt.state !== 'verified' || receipt.policy !== FOUR_FIELD_POLICY || !/^\d{6}$/.test(city) || !Array.isArray(ids)) {
    throw Error('Unverified four-field hidden receipt or city');
  }
  const spec = receipt.cities[city];
  if (ids.length !== (spec?.count ?? 0)) throw Error('Four-field hidden ID count mismatch: ' + city);
  if (!spec) return true;
  const h = createHash('sha256');
  let last = '';
  for (const id of ids.slice().sort()) {
    if (typeof id !== 'string' || !/^[!-~]+$/.test(id) || id === last) throw Error('Invalid/duplicate four-field hidden ID: ' + city);
    h.update(id + '\n', 'ascii');
    last = id;
  }
  if (h.digest('hex') !== spec.idsSha256) throw Error('Four-field hidden ID fingerprint mismatch: ' + city);
  return true;
}

export const verifiedHiddenFourField = loadFourFieldReceipt();
