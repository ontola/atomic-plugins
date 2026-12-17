import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integrityOf } from './apps.mjs';
import { check, packagePath, packageUrl, terms, write } from './packages.mjs';

const ZIP = 'PK fake zip bytes';

/** A repository with one package entry whose package.mjs returns `bytes`. */
function fixture(bytes = ZIP, version = '0.1.0') {
  const base = mkdtempSync(join(tmpdir(), 'atomic-packages-'));
  mkdirSync(join(base, 'integrations/delta/app'), { recursive: true });
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    `export async function packagePlugin() { return Buffer.from(${JSON.stringify(bytes)}); }\n`,
  );
  writeFileSync(
    join(base, 'integrations/catalog.json'),
    JSON.stringify([
      {
        'https://atomicdata.dev/properties/shortname': 'delta',
        [terms.version]: version,
        [terms.package]: 'to be written',
        [terms.integrity]: 'sha384-AAAA',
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
  await write({ base });
  const [entry] = JSON.parse(
    readFileSync(join(base, 'integrations/catalog.json'), 'utf8'),
  );
  const path = packagePath('delta', '0.1.0');

  assert.equal(path, 'packages/delta/0.1.0/delta.zip');
  assert.equal(readFileSync(join(base, path), 'utf8'), ZIP);
  assert.equal(entry[terms.package], packageUrl('delta', '0.1.0'));
  assert.equal(entry[terms.integrity], integrityOf(Buffer.from(ZIP)));
  git(base, 'add', '-A');
  assert.deepEqual(await check({ base }), []);
});

test('check reports a pin that does not match the build', async () => {
  const base = fixture();
  await write({ base });
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    'export async function packagePlugin() { return Buffer.from("changed"); }\n',
  );
  git(base, 'add', '-A');
  const problems = await check({ base });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /a fresh build is/);
});

test('a published version file must not change', async () => {
  const base = fixture();
  await write({ base });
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
    (await check({ base, published: 'HEAD' })).some(p =>
      /is published at HEAD and was changed/.test(p),
    ),
  );
  writeFileSync(
    join(base, 'integrations/delta/app/package.mjs'),
    'export async function packagePlugin() { return Buffer.from("new"); }\n',
  );
  await assert.rejects(
    write({ base, published: 'HEAD' }),
    /published at HEAD with different bytes/,
  );
});
