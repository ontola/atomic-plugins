import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integrityOf } from './apps.mjs';
import { storedZip } from '../syncables/app/package.mjs';
import {
  check,
  packagePath,
  packageUrl,
  terms,
  write,
  zipPluginJson,
} from './packages.mjs';

/** A package zip whose plugin.json names `version`; `extra` varies the bytes. */
const zip = (version = '0.1.0', extra = '', name = 'delta') =>
  storedZip([
    ['plugin.json', JSON.stringify({ name, version })],
    ['ui.js', `export const view = () => {}; // ${extra}`],
  ]);
const ZIP = zip();

/** A package.mjs that returns `bytes`. */
const script = bytes =>
  `export async function packagePlugin() { return Buffer.from(${JSON.stringify(Buffer.from(bytes).toString('base64'))}, 'base64'); }\n`;

/** A repository with one package entry whose package.mjs returns `bytes`. */
function fixture(bytes = ZIP, version = '0.1.0', entry = {}) {
  const base = mkdtempSync(join(tmpdir(), 'atomic-packages-'));
  mkdirSync(join(base, 'integrations/delta/app'), { recursive: true });
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    script(bytes),
  );
  writeFileSync(
    join(base, 'integrations/catalog.json'),
    JSON.stringify([
      {
        'https://atomicdata.dev/properties/shortname': 'delta',
        [terms.version]: version,
        [terms.package]: 'to be written',
        [terms.integrity]: 'sha384-AAAA',
        ...entry,
      },
    ]),
  );
  execFileSync('git', ['init', '-q'], { cwd: base });

  return base;
}

const git = (base, ...args) =>
  execFileSync('git', args, { cwd: base, encoding: 'utf8' });

test('write builds the zip into its version path and pins it', async () => {
  const base = fixture();
  await write({ base, install: false });
  const [entry] = JSON.parse(
    readFileSync(join(base, 'integrations/catalog.json'), 'utf8'),
  );
  const path = packagePath('delta', '0.1.0');

  assert.equal(path, 'packages/delta/0.1.0/delta.zip');
  assert.deepEqual(readFileSync(join(base, path)), ZIP);
  assert.equal(entry[terms.package], packageUrl('delta', '0.1.0'));
  assert.equal(entry[terms.integrity], integrityOf(ZIP));
  git(base, 'add', '-A');
  assert.deepEqual(await check({ base, install: false }), []);
});

test('check reports a pin that does not match the build', async () => {
  const base = fixture();
  await write({ base, install: false });
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    script(zip('0.1.0', 'changed')),
  );
  git(base, 'add', '-A');
  const problems = await check({ base, install: false });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /a fresh build is/);
});

test('a published version file must not change', async () => {
  const base = fixture();
  await write({ base, install: false });
  git(base, 'add', '-A');
  git(
    base,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-qm',
    'publish',
  );
  writeFileSync(join(base, packagePath('delta', '0.1.0')), 'tampered');

  assert.ok(
    (await check({ base, published: 'HEAD', install: false })).some(p =>
      /is published at HEAD and was changed/.test(p),
    ),
  );
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    script(zip('0.1.0', 'new')),
  );
  await assert.rejects(
    write({ base, published: 'HEAD', install: false }),
    /published at HEAD with different bytes/,
  );
});

test("the zip's plugin.json must carry the entry's name and version", async () => {
  assert.deepEqual(zipPluginJson(ZIP), { name: 'delta', version: '0.1.0' });
  // The catalog bumped to 0.2.0 but package.json still says 0.1.0.
  await assert.rejects(
    write({ base: fixture(ZIP, '0.2.0'), install: false }),
    /plugin.json is version 0.1.0, the catalog entry 0.2.0/,
  );
  await assert.rejects(
    write({ base: fixture(zip('0.1.0', '', 'other')), install: false }),
    /plugin.json names other/,
  );
});

test('an entry is a drive app or a package, with a sha384 pin and a well-formed connector', async () => {
  const base = fixture(ZIP, '0.1.0', {
    [terms.module]: 'https://example.com/ui.js',
    [terms.connector]: { 'platform-class': 'not a url' },
  });
  await write({ base, install: false });
  const [entry] = JSON.parse(
    readFileSync(join(base, 'integrations/catalog.json'), 'utf8'),
  );
  entry[terms.integrity] = 'md5-x';
  writeFileSync(
    join(base, 'integrations/catalog.json'),
    JSON.stringify([entry]),
  );
  git(base, 'add', '-A');
  const problems = (await check({ base, install: false })).join('\n');

  assert.match(problems, /not both/);
  assert.match(problems, /must be a sha384 SRI hash/);
  assert.match(problems, /service-connector needs exactly/);
});
