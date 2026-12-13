#!/usr/bin/env node
// Immutable, source-specific intake pins for the user-supplied 12.13 batch.
import { runIntake } from './intakes/four_field_crawler.mjs';

await runIntake({
  batch: 'baidu-crawler-20261213',
  code: '1213',
  zipName: '12.13.zip',
  zipBytes: 8017617,
  memberCount: 24,
  memberMaxBytes: 13 * 1024 ** 2,
  inputCount: 125526,
  expectedMerges: 0,
  memberPattern: /^baidu-090-0012-([A-Z0-9]{2})-crawler-results\.json$/,
  zipSha: '7af516dcd19eacd506b73e73bb9053e625810ba34e7010c75cc1bf85fe034d8b',
  idSha: '681b827fb82c30f432591f89350e49d5417db4924aaf08868b10bc2edcb5922b',
  catalogSha: '6e67acea37846fd17d67ee1f20058846fe50f2796161bfcfa4bd4f1edafd8136',
  baseSignature: 'e1c7f9c8bbe638822dc414eee34f91a3b0d9a7dcc7fde8e24ab4dcdac8899259',
  baseCount: 21689420,
  manifestSha: '95e50503af03a6b0db47660e6897470472bf0a39469262771a6f5e648f79f717',
  decisionsSha: 'f85220a13d22320c4ca9e19f054b2043357231f4f7b6bfc13a1a5309dc9c102d',
  evidenceRoot: 'dist/1213-evidence',
  rawRoots: ['dist/1213-evidence/raw', 'dist/1209-evidence/raw', 'dist/1206-hidden/audit/raw'],
  oldPendingCodes: ['1208', '1209', '1211'],
});
