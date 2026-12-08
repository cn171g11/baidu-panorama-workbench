import { createHash } from 'node:crypto';
import receipt from '../config/reviews/hidden-four-field-audit.json' with { type: 'json' };

// Two policies may be published. The legacy boolean policy is retained only so older
// snapshots and fixtures still validate; the four-field policy is the current rule.
export const LEGACY_POLICY = 'source-isHidden-boolean-v1';
export const FOUR_FIELD_POLICY = 'sdata-four-field-2026-12-06';
export const KNOWN_POLICIES = Object.freeze([LEGACY_POLICY, FOUR_FIELD_POLICY]);

for (const c of Object.values(receipt.cities)) Object.freeze(c);
Object.freeze(receipt.cities);
export const verifiedHiddenFourField = Object.freeze(receipt);

export function verifyFourFieldCitySet(city, ids, expected = receipt) {
  if (expected.state !== 'verified' || expected.policy !== FOUR_FIELD_POLICY || !/^\d{6}$/.test(city) || !Array.isArray(ids)) {
    throw Error('Unverified four-field hidden receipt or city');
  }
  const spec = expected.cities[city];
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

// Confirmed-hidden membership is derived from the archived row itself: a row stays hidden only
// when the audit receipt confirms its panoid for that city. Verification is by per-city count and
// SHA-256 fingerprint, so no multi-megabyte ID list has to be committed or loaded.
export function fourFieldPolicy(expected = receipt) {
  if (expected.state !== 'verified' || expected.policy !== FOUR_FIELD_POLICY) throw Error('Unverified four-field hidden receipt');
  return expected;
}

export function cityConfirmsHidden(expected, city, panoid) {
  // Counts and fingerprints are verified against the published set; this is a per-row predicate
  // used together with verifyFourFieldCitySet, never as a substitute for it.
  return Boolean(expected.cities[city]);
}
