import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maxPartBytes = 32 * 1024 * 1024;

// .json.gz is the longstanding public URL, including for originally uncompressed province files.
export async function publishProvinceTransfer(source, destination) {
  const readSource = async (name, limit) => {
    const file = path.join(source, name), info = await lstat(file);
    if (!info.isFile() || await realpath(file) !== file || info.size > limit) throw Error('Unsafe province source: ' + name);
    return readFile(file);
  };
  const manifestName = 'parts-manifest.json';
  const manifest = JSON.parse(await readSource(manifestName, 4 * 1024 * 1024));
  if (manifest.schemaVersion !== 1 || manifest.provider !== 'baidu' || !Array.isArray(manifest.parts)) throw Error('Invalid province manifest');
  await mkdir(destination, { recursive: true });
  for (const part of manifest.parts) {
    if (typeof part.file !== 'string' || !/^[a-zA-Z0-9_-]+\.json\.gz$/.test(part.file)) throw Error('Invalid province part filename');
    const original = await readSource(part.file, maxPartBytes);
    if (original.length !== part.bytes || hash(original) !== part.sha256) throw Error('Province source fingerprint mismatch: ' + part.file);
    const alreadyGzip = original[0] === 0x1f && original[1] === 0x8b;
    const plain = alreadyGzip ? gunzipSync(original, { maxOutputLength: maxPartBytes }) : original;
    const transfer = alreadyGzip ? original : gzipSync(plain, { level: 6 });
    const file = path.join(destination, part.file);
    await writeFile(file, transfer, { flag: 'wx' });
    const stored = await readFile(file), decoded = gunzipSync(stored, { maxOutputLength: maxPartBytes });
    if (!stored.equals(transfer) || !decoded.equals(plain)) throw Error('Province gzip round-trip mismatch: ' + part.file);
    Object.assign(part, { bytes: stored.length, sha256: hash(stored), plainBytes: decoded.length, plainSha256: hash(decoded) });
  }
  await writeFile(path.join(destination, manifestName), JSON.stringify(manifest, null, 2) + '\n');
}
