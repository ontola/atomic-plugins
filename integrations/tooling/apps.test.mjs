import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_FOLDERS,
  appDependencyDirs,
  appEntries,
  appFolder,
  appVersion,
  blobId,
  check,
  hasExternalModule,
  integrityOf,
  manifestPath,
  manifestUrl,
  modulePath,
  moduleUrl,
  readCatalog,
  root,
  staticProblems,
  terms,
  write,
} from './apps.mjs';
import { parseAppManifest } from './app-manifest.mjs';
import {
  APP_IDS,
  appBase,
  buildCatalog,
  dependencyDirs,
  clearOut,
  explained,
  logProblem,
  markOut,
  readBuilds,
  recordedFor,
  versionProblems,
} from '../../usertest/catalog.mjs';

const TEXT = 'export async function view() {}';

function fixture({
  version = '1.2.3',
  pkgVersion = version,
  text = TEXT,
  committed = TEXT,
} = {}) {
  const base = mkdtempSync(join(tmpdir(), 'atomic-apps-'));
  mkdirSync(join(base, 'integrations/gamma/app'), { recursive: true });
  writeFileSync(
    join(base, 'integrations/gamma/app/build.mjs'),
    `export async function build() { return { text: ${JSON.stringify(text)} }; }\n`,
  );
  writeFileSync(
    join(base, 'integrations/gamma/package.json'),
    JSON.stringify({ name: '@x/gamma', version: pkgVersion }),
  );

  if (committed !== undefined) {
    mkdirSync(join(base, `apps/gamma/${version}`), { recursive: true });
    writeFileSync(join(base, modulePath('gamma', version)), committed);
  }

  writeFileSync(
    join(base, 'integrations/catalog.json'),
    `${JSON.stringify(
      [
        { [terms.shortname]: 'not-an-app' },
        {
          [terms.shortname]: 'gamma',
          [terms.name]: 'Gamma',
          [terms.version]: version,
          [terms.module]: moduleUrl('gamma', version),
          [terms.integrity]: integrityOf(TEXT),
        },
      ],
      null,
      2,
    )}\n`,
  );

  return base;
}

const using = async (options, run) => {
  const base = fixture(options);

  try {
    await run(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
};

/** Commits the fixture as it is, standing in for what main has published. */
function commitAsMain(base) {
  const git = (...args) =>
    execFileSync('git', ['-C', base, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '-m',
    'published',
  );

  return 'main';
}

test('integrity is the SRI sha384 of the UTF-8 bytes', () => {
  // printf 'abc' | openssl dgst -sha384 -binary | base64
  assert.equal(
    integrityOf('abc'),
    'sha384-ywB1P0WjXou1oD1pmsZQBycsMqsO3tFjGotgWkP/W+2AhgcroefMI1i67KE0yCWn',
  );
});

test('blobId is the git blob id', () => {
  // printf 'abc' | git hash-object --stdin
  assert.equal(
    blobId(Buffer.from('abc')),
    'f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f',
  );
});

test('the module URL is the committed path on GitHub Pages', () => {
  assert.equal(modulePath('gamma', '1.2.3'), 'apps/gamma/1.2.3/ui.js');
  assert.equal(
    moduleUrl('gamma', '1.2.3'),
    'https://ontola.github.io/atomic-plugins/apps/gamma/1.2.3/ui.js',
  );
});

test('a matching app entry passes check', () =>
  using({}, async base => {
    assert.equal(appEntries(readCatalog(base)).length, 1);
    assert.deepEqual(await check({ base }), []);
  }));

test('an app depends on the lockfiles of its plugin folder and its own folder', () => {
  assert.deepEqual(appDependencyDirs('gamma'), [
    'integrations/gamma',
    'integrations/gamma/app',
  ]);
  assert.deepEqual(appDependencyDirs('moneybird'), [
    'integrations/money',
    'integrations/money/moneybird',
  ]);
  assert.deepEqual(appDependencyDirs('todoist'), [
    'integrations/issue-tracker',
    'integrations/issue-tracker/todoist-app',
  ]);
});

test('check installs a lockfile without node_modules before building, once, unless told not to', () =>
  using({}, async base => {
    writeFileSync(join(base, 'integrations/gamma/pnpm-lock.yaml'), '');
    writeFileSync(join(base, 'integrations/gamma/app/pnpm-lock.yaml'), '');
    mkdirSync(join(base, 'integrations/gamma/app/node_modules'));
    const installed = [];

    const install = cwd => {
      installed.push(cwd);
      mkdirSync(join(cwd, 'node_modules'));

      return { status: 0 };
    };

    assert.deepEqual(await check({ base, install: false }), []);
    assert.deepEqual(installed, []);

    assert.deepEqual(await check({ base, install }), []);
    // Only the folder that had no node_modules; app/ already had one.
    assert.deepEqual(installed, [join(base, 'integrations/gamma')]);

    // Installed now, so a second check leaves it alone.
    assert.deepEqual(await check({ base, install }), []);
    assert.deepEqual(installed, [join(base, 'integrations/gamma')]);
  }));

test('a failed install fails check with pnpm output, before any build', () =>
  using({}, async base => {
    writeFileSync(join(base, 'integrations/gamma/pnpm-lock.yaml'), '');
    await assert.rejects(
      check({
        base,
        install: () => ({ status: 1, stderr: 'ERR_PNPM_OUTDATED_LOCKFILE' }),
      }),
      /pnpm install --frozen-lockfile failed in integrations\/gamma:\nERR_PNPM_OUTDATED_LOCKFILE/,
    );
  }));

test('a fresh build that differs from the committed module fails check', () =>
  using({ text: `${TEXT}\n// changed` }, async base => {
    const [problem] = await check({ base });
    assert.match(problem, /gamma: a fresh build is sha384-.*bump the version/);
  }));

test('the committed module must exist and match the pinned integrity', () =>
  using({ committed: 'tampered' }, async base => {
    const entry = appEntries(readCatalog(base))[0];
    assert.deepEqual(staticProblems(entry, base), [
      `gamma: apps/gamma/1.2.3/ui.js is ${integrityOf('tampered')}, the catalog pins ${integrityOf(TEXT)}`,
    ]);
    rmSync(join(base, 'apps'), { recursive: true });
    assert.match(
      staticProblems(entry, base)[0],
      /apps\/gamma\/1\.2\.3\/ui\.js is not committed; run `node integrations\/tooling\/apps\.mjs write gamma`/,
    );
  }));

test('version must match package.json, and the URL must be the Pages one', () =>
  using({ pkgVersion: '1.2.4' }, async base => {
    const entry = appEntries(readCatalog(base))[0];
    assert.deepEqual(staticProblems(entry, base), [
      'gamma: catalog version 1.2.3 does not match integrations/gamma/package.json 1.2.4',
    ]);
    entry[terms.module] = 'https://cdn.example.com/ui.js';
    assert.deepEqual(staticProblems(entry, base), [
      'gamma: app-module is https://cdn.example.com/ui.js, expected https://ontola.github.io/atomic-plugins/apps/gamma/1.2.3/ui.js',
      'gamma: catalog version 1.2.3 does not match integrations/gamma/package.json 1.2.4',
    ]);
    entry[terms.version] = '../x';
    assert.match(
      staticProblems(entry, base)[0],
      /version \.\.\/x cannot be a URL path segment/,
    );
  }));

test('an app-only folder records its version in app/package.json', () =>
  using({}, async base => {
    rmSync(join(base, 'integrations/gamma/package.json'));
    const entry = appEntries(readCatalog(base))[0];
    assert.match(staticProblems(entry, base)[0], /records a version/);
    writeFileSync(
      join(base, 'integrations/gamma/app/package.json'),
      JSON.stringify({ private: true, version: '1.2.3' }),
    );
    assert.deepEqual(staticProblems(entry, base), []);
  }));

test('an app resolves to integrations/<id>/app/ unless APP_FOLDERS maps it', () => {
  assert.equal(appFolder('gamma'), 'integrations/gamma/app');
  assert.equal(appFolder('moneybird'), 'integrations/money/moneybird');
  assert.equal(appFolder('todoist'), 'integrations/issue-tracker/todoist-app');
  // Only own keys map: no prototype property is taken for a folder.
  assert.equal(appFolder('constructor'), 'integrations/constructor/app');
  assert.ok(Object.isFrozen(APP_FOLDERS));
});

/**
 * The fixture's gamma app moved to where APP_FOLDERS puts moneybird: its
 * build.mjs and a version-only package.json in integrations/money/moneybird/,
 * next to a money/package.json at another version (the importer's), which
 * must never be read for it.
 */
function asMapped(base, version = '1.2.3') {
  const folder = join(base, 'integrations/money/moneybird');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'build.mjs'),
    readFileSync(join(base, 'integrations/gamma/app/build.mjs')),
  );
  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({ private: true, version }),
  );
  writeFileSync(
    join(base, 'integrations/money/package.json'),
    JSON.stringify({ name: '@x/money', version: '9.9.9' }),
  );
  rmSync(join(base, 'integrations/gamma'), { recursive: true });
  const catalog = readCatalog(base);
  catalog[1][terms.shortname] = 'moneybird';
  catalog[1][terms.module] = moduleUrl('moneybird', version);
  writeFileSync(
    join(base, 'integrations/catalog.json'),
    JSON.stringify(catalog, null, 2),
  );
  mkdirSync(join(base, `apps/moneybird/${version}`), { recursive: true });
  writeFileSync(
    join(base, modulePath('moneybird', version)),
    readFileSync(join(base, modulePath('gamma', version))),
  );
  rmSync(join(base, 'apps/gamma'), { recursive: true });
}

test('a mapped app builds from its own folder and versions by its package.json', () =>
  using({}, async base => {
    asMapped(base);
    const entry = appEntries(readCatalog(base))[0];
    assert.deepEqual(staticProblems(entry, base), []);
    assert.deepEqual(await check({ base }), []);

    writeFileSync(
      join(base, 'integrations/money/moneybird/package.json'),
      JSON.stringify({ private: true, version: '1.2.4' }),
    );
    assert.deepEqual(staticProblems(entry, base), [
      'moneybird: catalog version 1.2.3 does not match integrations/money/moneybird/package.json 1.2.4',
    ]);

    // The enclosing plugin's package.json is never a fallback.
    rmSync(join(base, 'integrations/money/moneybird/package.json'));
    rmSync(join(base, 'integrations/money/moneybird/build.mjs'));
    assert.deepEqual(staticProblems(entry, base), [
      'moneybird: integrations/money/moneybird/package.json does not exist to record a version',
      'moneybird: integrations/money/moneybird/build.mjs is missing',
    ]);
  }));

test('write builds a mapped app from its own folder', () =>
  using({}, async base => {
    asMapped(base);
    writeFileSync(
      join(base, 'integrations/money/moneybird/build.mjs'),
      "export async function build() { return { text: 'mapped' }; }\n",
    );
    const [written] = await write({ only: 'moneybird', base });
    assert.deepEqual(written, {
      path: 'apps/moneybird/1.2.3/ui.js',
      bytes: 6,
      integrity: integrityOf('mapped'),
    });
    assert.equal(
      readFileSync(join(base, 'apps/moneybird/1.2.3/ui.js'), 'utf8'),
      'mapped',
    );
    assert.deepEqual(await check({ base }), []);
  }));

test('apps/ holds only <id>/<version>/ui.js and app.json', () =>
  using({}, async base => {
    writeFileSync(join(base, 'apps/gamma/notes.txt'), 'x');
    assert.deepEqual(await check({ base }), [
      'apps/gamma/notes.txt: apps/ holds only apps/<id>/<version>/ui.js and app.json (see integrations/README.md, "Publishing a drive app")',
    ]);
  }));

test('write builds into apps/<id>/<version>/ui.js and sets URL and integrity, keeping the rest', () =>
  using(
    {
      version: '2.0.0',
      text: 'export const view = () => 1;',
      committed: undefined,
    },
    async base => {
      const before = readFileSync(
        join(base, 'integrations/catalog.json'),
        'utf8',
      );
      const [written] = await write({ only: 'gamma', base });
      assert.deepEqual(written, {
        path: 'apps/gamma/2.0.0/ui.js',
        bytes: 28,
        integrity: integrityOf('export const view = () => 1;'),
      });
      assert.equal(
        readFileSync(join(base, 'apps/gamma/2.0.0/ui.js'), 'utf8'),
        'export const view = () => 1;',
      );
      const after = readCatalog(base);
      assert.equal(after[1][terms.integrity], written.integrity);
      assert.equal(after[1][terms.module], moduleUrl('gamma', '2.0.0'));
      assert.deepEqual(after[0], JSON.parse(before)[0]);
      assert.deepEqual(await check({ base }), []);
      await assert.rejects(write({ only: 'nope', base }), /not an app entry/);
    },
  ));

test('a published version file may not change or disappear', () =>
  using({}, async base => {
    const main = commitAsMain(base);
    assert.deepEqual(await check({ base, published: main }), []);

    writeFileSync(join(base, 'apps/gamma/1.2.3/ui.js'), `${TEXT} `);
    assert.ok(
      (await check({ base, published: main })).includes(
        `apps/gamma/1.2.3/ui.js is published at ${main} and was changed. Published versions are immutable: restore it and release a new version.`,
      ),
    );

    rmSync(join(base, 'apps'), { recursive: true });
    assert.ok(
      (await check({ base, published: main })).includes(
        `apps/gamma/1.2.3/ui.js is published at ${main} and was deleted. Published versions stay available: restore it.`,
      ),
    );
  }));

const P = 'https://atomicdata.dev/properties/';
const COOKING = 'https://atomicdata.dev/cooking/v1';
const RECIPE = `${COOKING}/class/recipe`;
const MEAL = `${COOKING}/class/meal`;

const TABLE = { name: 'Recipes', rowClass: RECIPE };
const RECIPES = { schemaVersion: 1, tables: { recipes: TABLE } };
const MEALS = {
  schemaVersion: 1,
  tables: { recipes: TABLE, meals: { name: 'Meals', rowClass: MEAL } },
};

/** Adds the types to the repository, as the pull request of an app does. */
const addTerms = (base, columns = [`${COOKING}/property/servings`]) => {
  const folder = join(base, 'ontology/cooking/v1');
  const classOf = subject => ({
    '@id': subject,
    [`${P}isA`]: ['https://atomicdata.dev/classes/Class'],
    [`${P}recommends`]: columns,
  });
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'cooking.json'),
    JSON.stringify([
      classOf(RECIPE),
      classOf(MEAL),
      {
        '@id': `${COOKING}/property/servings`,
        [`${P}datatype`]: 'https://atomicdata.dev/datatypes/integer',
      },
    ]),
  );
};

/** The app's source has `manifest`, as an author would write it. */
const setManifest = (base, manifest) =>
  writeFileSync(
    join(base, 'integrations/gamma/app/app.json'),
    JSON.stringify(manifest),
  );

/** Moves the app to `version`, not released yet. */
const bump = (base, version) => {
  writeFileSync(
    join(base, 'integrations/gamma/package.json'),
    JSON.stringify({ name: '@x/gamma', version }),
  );
  const catalog = readCatalog(base);
  catalog[1][terms.version] = version;
  writeFileSync(
    join(base, 'integrations/catalog.json'),
    JSON.stringify(catalog, null, 2),
  );
};

test('a manifest must be one the host accepts', () => {
  const read = manifest => parseAppManifest(JSON.stringify(manifest));
  const table = (values, key = 'recipes') => ({
    ...RECIPES,
    tables: { [key]: { ...TABLE, ...values } },
  });
  read(MEALS);

  for (const [manifest, expected] of [
    [null, /must be an object/],
    [{ ...RECIPES, schemaVersion: 2 }, /`schemaVersion` 1/],
    [{ ...RECIPES, tables: {} }, /one to 8 `tables`/],
    [table({}, 'constructor'), /invalid table key "constructor"/],
    [table({ name: '' }), /'recipes' needs a name/],
    [table({ rowClass: 'recipe' }), /https URL of a published class/],
    [table({ rowClass: undefined }), /https URL of a published class/],
    [table({ name: 'x'.repeat(65 * 1024) }), /64 KiB/],
  ])
    assert.throws(() => read(manifest), expected);
});

test('the types of a manifest are in the same change, or published', () =>
  using({}, async base => {
    setManifest(base, RECIPES);
    await write({ base });
    const online = new Map();
    const fetchModule = async url =>
      Response.json(online.get(url) ?? {}, {
        status: online.has(url) ? 200 : 404,
      });
    const problems = () => check({ base, fetchModule });

    assert.deepEqual(await problems(), [
      `gamma: app-manifest: table 'recipes': ${RECIPE} is not a published class, and not one in ontology/<domain>/v<N>`,
    ]);
    addTerms(base);
    assert.deepEqual(await problems(), []);

    // It can use terms that are there already, but not a bare hash.
    const due = 'https://atomicdata.dev/task/v1/due-date';
    addTerms(base, [due]);
    assert.match((await problems()).join(), /due-date is not a published prop/);
    online.set(due, { [`${P}datatype`]: 'date' });
    assert.deepEqual(await problems(), []);
    addTerms(base, ['atomic:prop:00']);
    assert.match((await problems()).join(), /atomic:prop:00 is not a publ/);

    // What is on main was checked before, so it needs no network.
    addTerms(base, [due]);
    const main = commitAsMain(base);
    online.clear();
    assert.deepEqual(await check({ base, published: main, fetchModule }), []);
  }));

test('write releases the manifest with the module, and check pins it', () =>
  using({}, async base => {
    addTerms(base);
    const main = commitAsMain(base);
    setManifest(base, MEALS);
    const [unreleased] = await check({ base });
    assert.match(unreleased, /app\.json is not in the catalog; run/);
    // 1.2.3 is out without one, and stays as it is.
    await assert.rejects(
      write({ base, published: main }),
      /published at main with another app\.json, or without one/,
    );

    bump(base, '1.3.0');
    await write({ base, published: main });
    const [, entry] = readCatalog(base);
    assert.equal(entry[terms.manifest], manifestUrl('gamma', '1.3.0'));
    assert.deepEqual(await check({ base, published: main }), []);

    const file = join(base, manifestPath('gamma', '1.3.0'));
    writeFileSync(file, JSON.stringify(RECIPES));
    assert.match((await check({ base }))[0], /the catalog pins sha384-/);
    rmSync(file);
    assert.match((await check({ base }))[0], /app\.json is not committed/);

    setManifest(base, { ...RECIPES, tables: {} });
    await assert.rejects(write({ base }), /one to 8 `tables`/);
  }));

test('a new version keeps the first table of the last', () =>
  using({}, async base => {
    addTerms(base);
    setManifest(base, MEALS);
    await write({ base });
    const main = commitAsMain(base);
    bump(base, '1.3.0');

    const changes = async manifest => {
      setManifest(base, manifest);
      await write({ base, published: main });

      return check({ base, published: main });
    };

    assert.deepEqual(await changes(RECIPES), []);
    const { recipes, meals } = MEALS.tables;
    assert.deepEqual(await changes({ ...MEALS, tables: { meals, recipes } }), [
      `gamma: app-manifest, compared with ${main}: the first table was 'recipes' and is 'meals' here. Keep it first.`,
    ]);

    rmSync(join(base, 'integrations/gamma/app/app.json'));
    await write({ base, published: main });
    assert.match(
      (await check({ base, published: main })).join(),
      /gamma: has an app-manifest at .* and none here/,
    );
  }));

test('an app with its own releases has its manifest there too', () =>
  using({}, async base => {
    addTerms(base);
    const at = version =>
      `https://litewrite.pondersource.com/atomic/litewrite-${version}`;
    const files = new Map();

    const release = (version, manifest) => {
      const text = JSON.stringify(manifest);
      files.set(`${at(version)}.js`, TEXT);
      files.set(`${at(version)}.json`, text);
      writeFileSync(
        join(base, 'integrations/catalog.json'),
        JSON.stringify([
          {
            [terms.shortname]: 'litewrite',
            [terms.version]: version,
            [terms.module]: `${at(version)}.js`,
            [terms.integrity]: integrityOf(TEXT),
            [terms.manifest]: `${at(version)}.json`,
            [terms.manifestIntegrity]: integrityOf(text),
          },
        ]),
      );
    };

    const fetchModule = async url =>
      new Response(files.get(url), {
        status: files.has(url) ? 200 : 404,
        headers: { 'access-control-allow-origin': '*' },
      });

    release('0.1.0', RECIPES);
    assert.deepEqual(await check({ base, fetchModule }), []);
    const main = commitAsMain(base);

    release('0.2.0', {
      ...MEALS,
      tables: { meals: MEALS.tables.meals },
    });
    const [changed] = await check({ base, fetchModule, published: main });
    assert.match(changed, /the first table was 'recipes'/);

    files.set(`${at('0.2.0')}.json`, '{}');
    assert.match(
      (await check({ base, fetchModule }))[0],
      /litewrite: app-manifest: .* the catalog pins/,
    );
    release('0.2.0', { ...RECIPES, tables: {} });
    assert.match(
      (await check({ base, fetchModule }))[0],
      /litewrite: app-manifest: needs one to 8/,
    );
  }));

test('a branch behind main is told to merge, not to restore what main published since', () =>
  using({}, async base => {
    const git = (...args) =>
      execFileSync('git', ['-C', base, ...args], { stdio: 'pipe' });
    const main = commitAsMain(base);
    // A topic branch parts here; main then publishes four more versions.
    git('checkout', '-q', '-b', 'topic');
    git('checkout', '-q', main);

    for (const version of ['1.3.0', '1.4.0', '2.0.0', '2.1.0']) {
      mkdirSync(join(base, `apps/gamma/${version}`), { recursive: true });
      writeFileSync(join(base, modulePath('gamma', version)), `v${version}`);
    }

    git('add', '-A');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-q',
      '-m',
      'later',
    );
    git('checkout', '-q', 'topic');

    const problems = await check({ base, published: main });
    assert.deepEqual(problems, [
      `4 file(s) published at ${main} are not on this branch, which is behind it (apps/gamma/1.3.0/ui.js, apps/gamma/1.4.0/ui.js, apps/gamma/2.0.0/ui.js, and 1 more): merge ${main} (never restore them by hand)`,
    ]);

    // A file the branch did have, and lost, is still "deleted".
    rmSync(join(base, 'apps/gamma/1.2.3'), { recursive: true });
    assert.ok(
      (await check({ base, published: main })).includes(
        `apps/gamma/1.2.3/ui.js is published at ${main} and was deleted. Published versions stay available: restore it.`,
      ),
    );

    // Merged, the branch is told nothing.
    git('checkout', '-q', '--', 'apps');
    git('merge', '-q', main);
    assert.deepEqual(await check({ base, published: main }), []);
  }));

test('without a merge-base, a missing published file is "deleted" and may mean the branch is behind', () =>
  using({}, async base => {
    const git = (...args) =>
      execFileSync('git', ['-C', base, ...args], { stdio: 'pipe' });
    const main = commitAsMain(base);
    // An unrelated history: no merge-base with main, as in CI's shallow
    // clone where `git merge-base` fails.
    git('checkout', '-q', '--orphan', 'lone');
    rmSync(join(base, 'apps/gamma/1.2.3'), { recursive: true });
    git('add', '-A');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-q',
      '-m',
      'lone',
    );

    assert.ok(
      (await check({ base, published: main })).includes(
        `apps/gamma/1.2.3/ui.js is published at ${main} and was deleted. Published versions stay available: restore it. (This checkout cannot tell whether the branch is behind ${main}: if it is, merge ${main} first instead.)`,
      ),
    );
  }));

test('write refuses to rebuild a published version with different bytes', () =>
  using({}, async base => {
    const main = commitAsMain(base);
    // Same bytes: harmless.
    await write({ only: 'gamma', base, published: main });
    writeFileSync(
      join(base, 'integrations/gamma/app/build.mjs'),
      "export async function build() { return { text: 'changed' }; }\n",
    );
    await assert.rejects(
      write({ only: 'gamma', base, published: main }),
      /apps\/gamma\/1\.2\.3\/ui\.js is published at main with different bytes/,
    );
    assert.equal(
      readFileSync(join(base, 'apps/gamma/1.2.3/ui.js'), 'utf8'),
      TEXT,
    );
  }));

test('a new version beside a published one passes', () =>
  using({}, async base => {
    const main = commitAsMain(base);
    writeFileSync(
      join(base, 'integrations/gamma/package.json'),
      JSON.stringify({ name: '@x/gamma', version: '1.3.0' }),
    );
    const catalog = readCatalog(base);
    catalog[1][terms.version] = '1.3.0';
    writeFileSync(
      join(base, 'integrations/catalog.json'),
      JSON.stringify(catalog),
    );
    writeFileSync(
      join(base, 'integrations/gamma/app/build.mjs'),
      "export async function build() { return { text: 'v1.3' }; }\n",
    );
    await write({ only: 'gamma', base, published: main });
    assert.deepEqual(await check({ base, published: main }), []);
    assert.equal(
      readFileSync(join(base, 'apps/gamma/1.2.3/ui.js'), 'utf8'),
      TEXT,
    );
  }));

test('Litewrite checks its external immutable release and its exact integrity', () =>
  using({}, async base => {
    const url = 'https://litewrite.pondersource.com/atomic/litewrite-0.1.0.js';
    const entry = {
      [terms.shortname]: 'litewrite',
      [terms.version]: '0.1.0',
      [terms.module]: url,
      [terms.integrity]: integrityOf(TEXT),
    };
    writeFileSync(
      join(base, 'integrations/catalog.json'),
      JSON.stringify([entry]),
    );

    const fetchModule = async (target, options) => {
      assert.equal(target, url);
      assert.equal(options.redirect, 'error');

      return new Response(TEXT, {
        headers: { 'access-control-allow-origin': '*' },
      });
    };

    assert.deepEqual(await check({ base, fetchModule }), []);
    const [mismatch] = await check({
      base,
      fetchModule: async () =>
        new Response('changed bytes', {
          headers: { 'access-control-allow-origin': '*' },
        }),
    });
    assert.match(mismatch, /the catalog pins sha384-/);
    assert.match(
      staticProblems(
        { ...entry, [terms.module]: 'https://example.com/ui.js' },
        base,
      )[0],
      /expected https:\/\/litewrite\.pondersource\.com\//,
    );
    await assert.rejects(write({ base, only: 'litewrite' }), /own repository/);
  }));

test('an app built elsewhere but hosted here needs no source, and keeps every other check', () =>
  using({}, async base => {
    // Only the committed module and the catalog entry: no folder, no build.
    rmSync(join(base, 'integrations/gamma'), { recursive: true });
    rmSync(join(base, 'apps/gamma'), { recursive: true });
    const file = join(base, modulePath('learning', '1.2.3'));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, TEXT);
    const catalogFile = join(base, 'integrations/catalog.json');
    const catalog = readCatalog(base);
    catalog[1][terms.shortname] = 'learning';
    catalog[1][terms.module] = moduleUrl('learning', '1.2.3');
    writeFileSync(catalogFile, JSON.stringify(catalog));
    const main = commitAsMain(base);
    assert.deepEqual(await check({ base, published: main }), []);

    // There is nothing to build here, by name or in a run over every app.
    await assert.rejects(write({ base, only: 'learning' }), /own repository/);
    assert.deepEqual(await write({ base }), []);
    assert.deepEqual(readCatalog(base), catalog);

    const [entry] = appEntries(catalog);
    assert.match(
      staticProblems(
        { ...entry, [terms.module]: 'https://example.com/ui.js' },
        base,
      )[0],
      /expected https:\/\/ontola\.github\.io\/atomic-plugins\/apps\/learning\//,
    );

    writeFileSync(file, 'tampered');
    assert.deepEqual(await check({ base, published: main }), [
      `learning: apps/learning/1.2.3/ui.js is ${integrityOf('tampered')}, the catalog pins ${integrityOf(TEXT)}`,
      `apps/learning/1.2.3/ui.js is published at ${main} and was changed. Published versions are immutable: restore it and release a new version.`,
    ]);

    rmSync(file);
    assert.deepEqual(staticProblems(entry, base), [
      "learning: apps/learning/1.2.3/ui.js is not committed; release it from the app's own repository",
    ]);
  }));

test("this repository's app entries are well-formed", () => {
  for (const entry of appEntries(readCatalog(root)))
    assert.deepEqual(staticProblems(entry, root), []);
});

test("appVersion reads an app entry's version from the catalog", () =>
  using({ version: '2.0.1' }, async base => {
    assert.equal(appVersion('gamma', base), '2.0.1');
    // Not a drive app (no app-module), and not in the catalog at all.
    assert.throws(() => appVersion('not-an-app', base), /no drive app entry/);
    assert.throws(() => appVersion('delta', base), /"delta"/);

    const catalog = readCatalog(base);
    delete catalog[1][terms.version];
    writeFileSync(
      join(base, 'integrations/catalog.json'),
      JSON.stringify(catalog),
    );
    assert.throws(() => appVersion('gamma', base), /has no version/);
  }));

test('the lane e2e specs read their app version from the catalog, not a literal', () => {
  const ids = new Set(
    appEntries(readCatalog()).map(entry => entry[terms.shortname]),
  );
  const seen = new Set();

  for (const plugin of readdirSync(join(root, 'integrations'), {
    withFileTypes: true,
  })) {
    if (!plugin.isDirectory()) continue;
    let files;

    try {
      files = readdirSync(join(root, 'integrations', plugin.name, 'e2e'));
    } catch {
      continue;
    }

    for (const file of files.filter(f => f.endsWith('.spec.ts'))) {
      const path = `integrations/${plugin.name}/e2e/${file}`;
      const text = readFileSync(join(root, path), 'utf8');
      assert.doesNotMatch(
        text,
        /const VERSION = ['"`]/,
        `${path} hard-codes its app version; use appVersion(id)`,
      );

      for (const [, id] of text.matchAll(/appVersion\('([^']+)'\)/g)) {
        assert.ok(ids.has(id), `${path}: "${id}" is not a drive app entry`);
        assert.equal(typeof appVersion(id), 'string');
        seen.add(id);
      }
    }
  }

  // External releases run their browser tests in their own repository.
  for (const id of ids) if (hasExternalModule(id)) seen.add(id);

  // Every drive app built in this repository has a spec that checks its version.
  assert.deepEqual([...seen].sort(), [...ids].sort());
});

// The user-testing catalog's builds (usertest/catalog.mjs) live here, in
// CI's tooling unit tests, so that a changed app without a usertest version
// bump fails CI: the droplet would otherwise serve new bytes under an old
// version, which the host's integrity check refuses for new installs.
test('usertest versions: a build that changed under a recorded version is a forgotten bump', () => {
  const recorded = recordedFor([
    { key: 'notion/usertest-9', sha256: 'sha256-old' },
    { key: 'notion-sample/usertest-9-sample-2', sha256: 'sha256-sample' },
    { key: 'calendar/usertest-12', sha256: 'sha256-cal' },
  ]);
  assert.deepEqual(Object.keys(recorded), [
    'calendar/usertest-12',
    'notion-sample/usertest-9-sample-2',
    'notion/usertest-9',
  ]);

  // Unchanged: nothing to report.
  assert.deepEqual(
    versionProblems(
      [
        { key: 'notion/usertest-9', sha256: 'sha256-old' },
        { key: 'calendar/usertest-12', sha256: 'sha256-cal' },
      ],
      recorded,
    ),
    { changed: [], unrecorded: [] },
  );

  // Notion's source changed, its version did not (#417): both its module
  // and its sample's differ from what usertest-9 was recorded with.
  assert.deepEqual(
    versionProblems(
      [
        { key: 'notion/usertest-9', sha256: 'sha256-new' },
        { key: 'notion-sample/usertest-9-sample-2', sha256: 'sha256-new2' },
      ],
      recorded,
    ),
    {
      changed: [
        "notion: the build differs from what usertest-9 was recorded with (usertest/builds.json): bump VERSIONS['notion'] in usertest/catalog.mjs, then run node usertest/catalog.mjs --record",
        "notion-sample: the build differs from what usertest-9-sample-2 was recorded with (usertest/builds.json): bump VERSIONS['notion'] if that app changed, else SAMPLE_VERSION, in usertest/catalog.mjs, then run node usertest/catalog.mjs --record",
      ],
      unrecorded: [],
    },
  );

  // Bumped but not recorded yet.
  assert.deepEqual(
    versionProblems(
      [{ key: 'notion/usertest-10', sha256: 'sha256-new' }],
      recorded,
    ),
    {
      changed: [],
      unrecorded: [
        'notion/usertest-10 is not in usertest/builds.json: run node usertest/catalog.mjs --record',
      ],
    },
  );
});

test("this repository's usertest builds match what their versions were recorded with", async () => {
  const out = mkdtempSync(join(tmpdir(), 'usertest-catalog-'));

  try {
    const { modules } = await buildCatalog(out);
    assert.ok(modules.length > 0);
    assert.deepEqual(versionProblems(modules, readBuilds()), {
      changed: [],
      unrecorded: [],
    });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('usertest: a build that misses a package says to install the plugin dependencies', async () => {
  await assert.rejects(
    explained('notion', async () => {
      throw new Error('Build failed: Could not resolve "syncables/browser"');
    }),
    error =>
      /^usertest: building notion failed on a missing package/.test(
        error.message,
      ) &&
      error.message.includes('pnpm install --frozen-lockfile') &&
      error.message.includes('Could not resolve "syncables/browser"'),
  );
  // Any other failure is passed on as it is.
  await assert.rejects(
    explained('notion', async () => {
      throw new Error('boom');
    }),
    /^Error: boom$/,
  );
  assert.equal(await explained('notion', async () => 7), 7);
});

test("usertest: catalog.mjs installs each app's plugin folders and its lane's shared packages", () => {
  const bases = APP_IDS.map(appBase);
  const invented = dependencyDirs(
    bases.map(id => ({
      id,
      paths: id === bases[0] ? ['devonian/src/**', 'ontology/**'] : [],
    })),
  );
  for (const base of bases)
    for (const dir of [`integrations/${base}`, `integrations/${base}/app`])
      assert.ok(invented.includes(dir), dir);
  // A lane's shared packages, once each.
  assert.equal(invented.filter(d => d === 'devonian').length, 1);

  // This repository's real lanes: every app's folders, nothing outside it.
  const real = dependencyDirs();
  for (const base of bases) assert.ok(real.includes(`integrations/${base}`));
  for (const dir of real)
    assert.ok(
      !dir.startsWith('/') && !dir.split('/').includes('..') && dir !== '',
      dir,
    );
});

test('usertest: catalog.mjs refuses an unlogged build unless --no-log or --record says so', () => {
  const problem = logProblem({}, []);
  assert.match(
    problem,
    /USERTEST_LOG_URL is not set, so calendar would be built/,
  );
  assert.match(problem, /--no-log/);
  assert.equal(logProblem({}, ['--no-log']), undefined);
  assert.equal(logProblem({}, ['--record']), undefined);
  assert.equal(
    logProblem({ USERTEST_LOG_URL: 'https://logs.example/log' }, []),
    undefined,
  );
  // A set but malformed URL is refused before anything is built.
  for (const bad of [
    'logs.example/log',
    'http://logs.example/log',
    'https://logs.example/',
  ])
    assert.match(
      logProblem({ USERTEST_LOG_URL: bad }, ['--no-log']),
      /must look like https:\/\/<host>\/log/,
      bad,
    );
});

test('usertest: catalog.mjs clears out/ first and marks an unlogged build before it builds', () => {
  const out = mkdtempSync(join(tmpdir(), 'usertest-out-'));

  try {
    writeFileSync(join(out, 'catalog.json'), '[]');
    writeFileSync(join(out, 'UNLOGGED'), 'old');
    // What main() does before installing or building: nothing from an
    // earlier build is left, whatever fails next.
    clearOut(out);
    assert.equal(existsSync(join(out, 'catalog.json')), false);
    assert.equal(existsSync(join(out, 'UNLOGGED')), false);
    // Unlogged: marked before any catalog.json is written. Logged: not.
    markOut(out, {});
    assert.equal(existsSync(join(out, 'UNLOGGED')), true);
    clearOut(out);
    markOut(out, { USERTEST_LOG_URL: 'https://logs.example/log' });
    assert.equal(existsSync(join(out, 'UNLOGGED')), false);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('usertest: check-live.mjs: a changed module fails, absent passes, unreachable fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usertest-check-live-'));
  const I = 'https://atomicdata.dev/integrations/properties/';
  const A = 'https://atomicdata.dev/properties/';
  const PATH = 'apps/calendar/usertest-12/ui.js';
  const entry = integrity => ({
    [A + 'shortname']: 'calendar',
    [I + 'app-module']: PATH,
    [I + 'app-module-integrity']: integrity,
  });
  const script = join(root, 'usertest/check-live.mjs');
  const out = join(dir, 'out');
  // Async: the HTTP cases below answer from this process.
  const run = (args, input = '') =>
    new Promise(done => {
      const child = spawn(process.execPath, [script, ...args]);
      let stderr = '';
      child.stderr.on('data', chunk => (stderr += chunk));
      child.on('close', status => done({ status, stderr }));
      child.stdin.end(input);
    });
  const live = json => run(['-', out], json);
  const server = createServer((req, res) => {
    const [status, body] = {
      '/missing': [404, 'Not Found'],
      '/moved': [302, ''],
      '/down': [502, '<html>Bad Gateway</html>'],
      '/html': [200, '<html>maintenance</html>'],
      '/same': [200, JSON.stringify([entry('sha384-unlogged')])],
    }[req.url] ?? [500, ''];
    res.writeHead(status).end(body);
  });

  try {
    mkdirSync(out);
    writeFileSync(
      join(out, 'catalog.json'),
      JSON.stringify([entry('sha384-unlogged')]),
    );
    writeFileSync(
      join(dir, 'same.json'),
      JSON.stringify([entry('sha384-unlogged')]),
    );
    writeFileSync(
      join(dir, 'live.json'),
      JSON.stringify([entry('sha384-logged')]),
    );

    // A module changed under a version the live catalog lists.
    const changed = await run([join(dir, 'live.json'), out]);
    assert.equal(changed.status, 1);
    assert.match(
      changed.stderr,
      /calendar: apps\/calendar\/usertest-12\/ui\.js differs/,
    );
    assert.equal(
      (await live(JSON.stringify([entry('sha384-logged')]))).status,
      1,
    );
    assert.equal((await run([join(dir, 'same.json'), out])).status, 0);

    // Absent passes: deploy.sh's NONE, no file in an existing folder; and
    // `[]` is a real, empty catalog.
    assert.equal((await live('NONE\n')).status, 0);
    assert.equal((await live('[]')).status, 0);
    // Empty input is not absence: deploy.sh says NONE for that, so it is an
    // empty catalog.json on the droplet, or a read gone wrong.
    assert.equal((await live('')).status, 1);
    writeFileSync(join(dir, 'empty.json'), '');
    assert.equal((await run([join(dir, 'empty.json'), out])).status, 1);
    assert.equal(
      (await run([join(dir, 'no-catalog-yet.json'), out])).status,
      0,
    );
    // Unreachable or not a catalog fails: a missing folder (a mistyped path),
    // truncated JSON, an object, an HTML page.
    assert.equal((await run([join(dir, 'typo/catalog.json'), out])).status, 1);
    assert.equal((await live('[{"truncated')).status, 1);
    assert.equal((await live('{}')).status, 1);
    assert.equal((await live('<html>Bad Gateway</html>')).status, 1);

    // Over HTTP: 404 is absent; a 502 or an HTML 200 fails; so does no server.
    await new Promise(ready => server.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await run([`${base}/missing`, out])).status, 0);
    // A redirect is not followed: it fails rather than land on another 404.
    assert.equal((await run([`${base}/moved`, out])).status, 1);
    assert.equal((await run([`${base}/down`, out])).status, 1);
    assert.equal((await run([`${base}/html`, out])).status, 1);
    assert.equal((await run([`${base}/same`, out])).status, 0);
    server.close();
    assert.equal((await run([`${base}/same`, out])).status, 1);

    // --served: a ui.js already on disk that the live catalog no longer lists.
    const served = join(dir, 'srv');
    mkdirSync(join(served, 'apps/calendar/usertest-12'), { recursive: true });
    writeFileSync(join(served, PATH), 'the logged module');
    const onDisk = await run(['-', out, '--served', served], 'NONE');
    assert.equal(onDisk.status, 1);
    assert.match(onDisk.stderr, /differs from the file already served/);
    // A --served folder that does not exist (a typo) fails.
    const typo = await run(
      ['-', out, '--served', join(dir, 'srv-typo')],
      'NONE',
    );
    assert.equal(typo.status, 1);
    assert.match(typo.stderr, /does not exist/);

    // A build made with --no-log is never deployed.
    writeFileSync(join(out, 'UNLOGGED'), 'x');
    const unlogged = await live('NONE');
    assert.equal(unlogged.status, 1);
    assert.match(unlogged.stderr, /--no-log/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
