# Baidu Street View Data Archive

**Independent metadata archive for Baidu Street View only.** The GitHub Pages site now retains a data-only report at <https://cn171g11.github.io/baidu-panorama-workbench/city-viewer/report.html>. The former map/workbench route redirects to <https://cnexploring.cn/streetview?mode=baidu>; the repository keeps the local viewer source code, but Pages no longer hosts map or point shards.

**License: [MIT](LICENSE).** The project's own code, tools, interface and documentation are MIT-licensed; third-party material keeps its own terms (see [License](#license)).

## National corpus (v1.29.0)

- 396 city collections and **23,028,510 unique Baidu panoids**, imported from 931 source/archive entries containing 23,576,967 archived records. The 162 IDs first held outside the city map were later strictly resolved inside SHA-pinned OSM city-parent boundaries and added by a separate correction intake.
- Source coordinate systems are declared per import (the original 281-file corpus was confirmed by the user as **GCJ-02**). Stored coordinates are normalized to BD-09; the original files are not modified.
- 352,145 exact duplicates and 196,312 differing duplicates are counted and deduplicated. Differing duplicates keep both source variants and their memberships in `observations`. The archive reconciles as `23,576,967 = 23,028,510 + 352,145 + 196,312 + 0 invalid`.
- Explicit `imageDate`, `country`, links, heading, pitch, zoom, source and source extras are preserved. Where applicable, a separate display date is derived from the documented panoid encoding without overwriting a source date.
- New crawler batches and explicitly re-audited records use the same-panoid `sdata` four-field policy; a mixed-field verdict stays `unknown` rather than being treated as hidden. Earlier history/observation labels remain in the archive as provenance and are not claimed to be new per-panoid audits. See the [hidden four-field audit receipt](<config/reviews/hidden-four-field-audit.json>).
- No images are downloaded or stored. Panorama links open Baidu's official map viewer.

The data report summarizes the domestic publication allow-list of 367 collections and the independent blue-dot city totals; it does not host point shards. The 28 non-China collections and unmatched source bucket `659900` remain archive-only. Blue-dot counts in the report are city summaries without downloadable point assets. See the [publication policy](<config/pages-publication.json>), [archived blue-dot source](<data/blue-dots-osm/county-matched-manifest.json>), [county coverage rules](<docs/county-shards.md>) and [release notes](<config/release-notes.json>).

## Local verification

Use Node.js 24+ (the CLI and validation index use built-in `node:sqlite`; no npm packages are needed):

```powershell
npm test
npm run validate
node tools/build_report_pages.mjs --output dist/report-preview
```

The Pages release path is the report-only builder above. `npm run build` and `npm run test:browser` / `npm run test:data-browser` remain optional local full-viewer development checks and are not called by the Pages workflow. `npm run test:browser` uses an unpublished temporary empty-data fixture for import isolation, local storage, layout and Tencent-rejection checks. `npm run test:data-browser` verifies real raw-source city loading, SHA-256, source fields, navigation and that the homepage does not download city shards.

## Importing more Baidu metadata

Browser imports stay on this device. Choose the file and its actual source coordinate system, confirm the Baidu source, and select **验证并导入**. Large files are not copied into the preview textarea; imports over 10,000 rows require confirmation. Validation and duplicate detection precede an atomic IndexedDB save. A validation error or cancellation leaves existing rows intact. See [the local data format](<docs/data-format.md>). To add data to the shared catalog instead, stage and verify it with the archive importer before publication.

```powershell
npm run import:directory -- --source "D:\path\baidu-city-files" --output-root dist\import-stage\data --cities config\cities.json --coordinate-system GCJ-02 --index dist\import-stage\index.sqlite
node tools/validate_data.mjs "D:\full\path\to\dist\import-stage\data"
```

The importer is bounded-memory and uses SQLite for global duplicate detection. Use a new empty output directory and an explicit source coordinate system. The source manifest records input basenames, bytes, SHA-256 and record counts; it contains no machine-specific paths. A temporary point-index database remains under ignored `dist/` and is never published.

## Local Baidu metadata scanner

A standalone bounded scanner is available through [the Windows launcher](<百度街景扫描器.bat>) or [the Node.js CLI](<tools/baidu_scan.mjs>) (Node.js 24+, no npm dependencies). It uses independent coarse/fine spatial queues, Baidu `Links` and `Roads.Panos`, gap probes, SQLite checkpoints and a single conservative request gate; timeline IDs remain separate from road topology. It does not download imagery, infer hidden status, overwrite canonical data or publish scans automatically.

```powershell
npm run scan:baidu -- --help
npm run test:scanner
```

See the [Chinese scanner guide](<docs/scanner-guide.md>), [protocol evidence](<docs/scanner-protocol.md>) and [bounded live verification](<docs/scanner-verification.md>). Web metadata access requires an explicit opt-in after checking applicable permissions/terms. HTTP limits or challenges stop requests; this is not a limit-bypass tool or a claim of complete coverage.

## Android APK

An independent Android 8.0+ app is implemented under `android/` and `mobile/`. It bundles only the interface and city catalog: users download a GitHub city, paste a public Google Drive/GitHub HTTPS file link, or import JSON/GZ/single-city ZIP through Android's system file picker. Metadata is streamed into a private city SQLite database, then automatically opened. Failed/cancelled imports do not replace an existing city. Maps query bounded viewport data and paginate records.

- [APK beginner guide](docs/android-guide.md)
- [Build and verification record](docs/android-verification.md)
- [Native interface contract](docs/android-contract.md)

Build with `node tools/prepare_android_assets.mjs` and `tools/build_apk.ps1 -SkipAssets` using a local JDK 17 and Android SDK 35. Output and signing material stay in ignored `dist/`. Retry restarts the file; Drive must be publicly downloadable. Metadata can be used offline; external maps and panorama imagery cannot. The APK has been compiled, aligned, signed and audited, but needs installation testing on a real Android device before broad distribution.

## Layout and privacy

```text
data/catalog.json
 data/baidu/<adcode>/points-001.json
 data/imports/source-summary.json
 data/imports/source-memberships.json
city-viewer/                 # app, report, Leaflet and styles
config/cities.json           # independent public administrative mapping
.github/workflows/pages.yml  # tests, compact Pages deployment and real-data smoke
```

`agent.md` and `history.md` are local-only AI handoff files and remain Git-ignored. Build artifacts and SQLite indexes are also ignored and excluded from Pages. Never use `git add -f` for those files. See [data format](docs/data-format.md) and [architecture](docs/architecture.md) for the schema and validation contract.

## License

This project's own source code, tools, interface and documentation are released under the [MIT License](LICENSE).

The MIT license does not cover, and does not grant any rights to, the following third-party material:

- Baidu Street View panorama metadata and imagery remain subject to Baidu's own terms and applicable law. The project stores metadata only; it downloads no imagery and links to Baidu's official viewer. The license grants no permission to copy, redistribute or reuse Baidu imagery or services.
- OpenStreetMap boundary data (`config/osm-counties/`, `config/scanner-boundaries/`) is **© OpenStreetMap contributors**, licensed under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/); see the [OSM copyright notice](https://www.openstreetmap.org/copyright).
- The bundled Leaflet files under `city-viewer/vendor/leaflet/` keep their own [BSD-2-Clause license](city-viewer/vendor/leaflet/LICENSE).
