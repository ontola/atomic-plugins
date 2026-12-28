import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const catalogUrl = new URL('./catalog.json', import.meta.url);
const { version, entries } = JSON.parse(await readFile(catalogUrl, 'utf8'));
assert.equal(version, 1);
const seen = new Set();

for (const { id, bundle, releases = [] } of entries) {
  assert(!seen.has(id), `Duplicate view: ${id}`);
  seen.add(id);
  const versions = new Set();
  for (const release of [bundle, ...releases]) {
    assert(
      !versions.has(release.version),
      `Duplicate release: ${id} ${release.version}`,
    );
    versions.add(release.version);
    assert.match(release.version, /^\d+\.\d+\.\d+$/);
    assert.match(release.url, /^\.\/(?:[a-z0-9.-]+\/)*[a-z0-9.-]+\.js$/);
    assert(
      !release.url.split('/').includes('..'),
      `Bundle leaves views/: ${id}`,
    );
    const path = new URL(release.url, catalogUrl);
    const bytes = await readFile(path);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(
      sha256,
      release.sha256,
      `Bundle integrity does not match: ${id}`,
    );
    const result = spawnSync(
      process.execPath,
      ['--check', fileURLToPath(path)],
      {
        stdio: 'inherit',
      },
    );
    assert.equal(result.status, 0, `Bundle does not parse: ${id}`);
  }
}

console.log(`Verified ${seen.size} collection-view bundles`);

const tests = spawnSync(
  process.execPath,
  ['--test', fileURLToPath(new URL('./timeline.test.mjs', catalogUrl))],
  { stdio: 'inherit' },
);
assert.equal(tests.status, 0, 'Timeline tests failed');
