/**
 * Drive apps in the catalog: check them, and write a new version's module.
 *
 * A catalog.json entry is an installable drive app when it carries
 * `app-module` (the URL of the built ES module for exactly `version`) and
 * `app-module-integrity` (the SRI hash of those bytes). The host downloads the
 * module, refuses it unless the hash matches, and stores it as a new app's
 * entry point (atomic-server `browser/lib/src/catalog-app.ts`). The module is
 * `integrations/<shortname>/app/build.mjs`'s output (or, for an app listed in
 * `APP_FOLDERS`, that folder's `build.mjs`; an app in `HOSTED_APPS` is built
 * in its own repository), committed to this
 * repository at `apps/<shortname>/<version>/ui.js`. GitHub Pages publishes
 * `main` from the repository root (with the root `.nojekyll`, byte for byte),
 * so the catalog points at:
 *
 *   https://ontola.github.io/atomic-plugins/apps/<shortname>/<version>/ui.js
 *
 * An app that declares its tables has a manifest next to its
 * module (`app-manifest.mjs`): `app.json` in the app's folder, committed as
 * `apps/<shortname>/<version>/app.json`, and pinned by the entry in
 * `app-manifest` and `app-manifest-integrity`.
 *
 * Every released version stays at its own URL. A version file that is on
 * `main` is never changed or deleted, which `check --published` enforces; a
 * changed build needs a new version. Pages itself is mutable, which is why
 * the host's integrity check matters: a changed file is refused, not
 * installed.
 *
 *   node integrations/tooling/apps.mjs check [--published <ref>]  # CI
 *   node integrations/tooling/apps.mjs write [<id>]  # build into apps/, set url + integrity
 *
 * `check` compares with `origin/main` by default when that ref exists; CI
 * passes it explicitly on pull requests.
 *
 * Builds need the layout AGENTS.md describes (browser/ from the pinned
 * atomic-server, for esbuild) and `pnpm install` in each app's plugin folder.
 * Locally, a plugin folder or app folder whose pnpm-lock.yaml has no
 * node_modules yet is installed first (`pnpm install --frozen-lockfile`, one
 * line per install, as run-lane.mjs does through deps.mjs); CI installs every
 * lockfile before this script runs, so there it does nothing. `--no-install`
 * skips that and lets the build fail on a missing module instead.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  changedTables,
  missingTypes,
  parseAppManifest,
  repositoryTerms,
} from './app-manifest.mjs';
import { installMissing } from './deps.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const P = 'https://atomicdata.dev/integrations/properties/';

export const terms = {
  shortname: 'https://atomicdata.dev/properties/shortname',
  name: 'https://atomicdata.dev/properties/name',
  description: 'https://atomicdata.dev/properties/description',
  version: `${P}version`,
  module: `${P}app-module`,
  integrity: `${P}app-module-integrity`,
  manifest: `${P}app-manifest`,
  manifestIntegrity: `${P}app-manifest-integrity`,
};

/** Where GitHub Pages serves this repository's `main` (root folder). */
export const PAGES_BASE = 'https://ontola.github.io/atomic-plugins/';

/** The committed module of one app version, relative to the repository root. */
export const modulePath = (id, version) => `apps/${id}/${version}/ui.js`;
export const moduleUrl = (id, version) =>
  `${PAGES_BASE}${modulePath(id, version)}`;

/** The committed manifest of one app version, next to its module. */
export const manifestPath = (id, version) => `apps/${id}/${version}/app.json`;
export const manifestUrl = (id, version) =>
  `${PAGES_BASE}${manifestPath(id, version)}`;

/** `apps/<id>/<version>/ui.js`, maybe its `app.json`, and nothing else lives
 *  under apps/. */
const MODULE_PATH =
  /^apps\/[a-z0-9][a-z0-9-]*\/[0-9A-Za-z][0-9A-Za-z.+-]*\/(?:ui\.js|app\.json)$/;

/** Versioned releases built and tested in each app's source repository. */
const EXTERNAL_MODULE_BASES = Object.freeze({
  litewrite: 'https://litewrite.pondersource.com/atomic/',
  todonna:
    'https://raw.githubusercontent.com/pondersource/todonna/2326c60da93694178bb5eb2c3e14500c2018061c/atomic/',
  inspektor: 'https://inspektor.pondersource.com/atomic/',
  'media-kraken': 'https://media-kraken.pondersource.com/atomic/',
  sharesome: 'https://sharesome.pondersource.com/atomic/',
  umai: 'https://umai.pondersource.com/atomic/',
  focus:
    'https://raw.githubusercontent.com/pondersource/solid-focus/e67e008283ce62338472cdea4f29a590989107e5/atomic/',
  'inbox-rs': 'https://inbox-rs.pondersource.com/atomic/',
  hyperdraft: 'https://hyperdraft.pondersource.com/atomic/',
  savr: 'https://savr.pondersource.com/atomic/',
  marco: 'https://marco.pondersource.com/atomic/',
  'solid-memo':
    'https://raw.githubusercontent.com/pondersource/solid-memo/8307f53dd394dfc64e1a3eaa8f790f44f3e3bc2f/atomic/',
  webmarks: 'https://webmarks.pondersource.com/atomic/',
});

export const hasExternalModule = id => Object.hasOwn(EXTERNAL_MODULE_BASES, id);
const externalModuleUrl = (id, version) =>
  `${EXTERNAL_MODULE_BASES[id]}${id}-${version}.js`;
const externalManifestUrl = (id, version) =>
  `${EXTERNAL_MODULE_BASES[id]}${id}-${version}.json`;

/**
 * Apps built and versioned in their own repository, whose module is committed
 * here under apps/ all the same because that repository cannot serve it. There
 * is no source here to rebuild or to read a version from; the URL, the
 * committed file, its integrity and its immutability are checked as for any
 * other app. The app's own release script writes the file and the entry.
 */
const HOSTED_APPS = new Set(['learning']);

export const isHostedApp = id => HOSTED_APPS.has(id);

export const integrityOf = bytes =>
  `sha384-${createHash('sha384').update(bytes).digest('base64')}`;

export const catalogPath = (base = root) =>
  resolve(base, 'integrations/catalog.json');

export function readCatalog(base = root) {
  return JSON.parse(readFileSync(catalogPath(base), 'utf8'));
}

/** Catalog entries that are drive apps: they carry `app-module`. */
export function appEntries(catalog) {
  return catalog.filter(
    entry =>
      entry &&
      typeof entry === 'object' &&
      typeof entry[terms.module] === 'string',
  );
}

/**
 * The catalog's version of drive app `id` (its shortname), read from
 * `integrations/catalog.json` at call time. The lane e2e specs import it, so
 * a version bump in the catalog needs no spec edit: the host must then show
 * that version, which is what the lane's dev-server serves. Throws for an id
 * that is not a drive app entry, or whose entry has no version, rather than
 * letting a spec compare against `undefined`.
 */
export function appVersion(id, base = root) {
  const entry = appEntries(readCatalog(base)).find(
    candidate => candidate[terms.shortname] === id,
  );
  if (!entry)
    throw new Error(
      `apps: no drive app entry with shortname "${id}" in ${catalogPath(base)}`,
    );
  const version = entry[terms.version];
  if (typeof version !== 'string' || !version)
    throw new Error(`apps: the catalog entry "${id}" has no version`);

  return version;
}

/**
 * Drive apps whose source is not at `integrations/<shortname>/app/`, by
 * catalog shortname: the folder (repository-relative) holding the app's
 * `build.mjs` and a `private` `package.json` with just its version. For an
 * app that lives inside another plugin's folder, such as Moneybird inside
 * `integrations/money/` beside the Bank statements importer, whose own
 * package.json version belongs to that importer, or the Todoist app inside
 * `integrations/issue-tracker/` beside the GitHub issues app at `app/`.
 */
export const APP_FOLDERS = Object.freeze({
  moneybird: 'integrations/money/moneybird',
  todoist: 'integrations/issue-tracker/todoist-app',
});

/** The repository-relative folder holding an app's `build.mjs`. */
export const appFolder = id =>
  Object.hasOwn(APP_FOLDERS, id) ? APP_FOLDERS[id] : `integrations/${id}/app`;

/**
 * Where an app's version is recorded: the plugin folder's package.json (the
 * #12 rule `certify.mjs` also enforces for a sandbox package), or, for a
 * folder that ships only an app and so has no certified package, a
 * `private` `app/package.json` holding just the version. An app in
 * `APP_FOLDERS` records it only in that folder's package.json.
 */
export function versionFile(id, base = root) {
  for (const relativePath of Object.hasOwn(APP_FOLDERS, id)
    ? [`${APP_FOLDERS[id]}/package.json`]
    : [
        `integrations/${id}/package.json`,
        `integrations/${id}/app/package.json`,
      ])
    if (existsSync(resolve(base, relativePath))) return relativePath;

  return undefined;
}

/** Where an entry's `app-manifest` has to be. */
const expectedManifestUrl = (id, version) =>
  hasExternalModule(id)
    ? externalManifestUrl(id, version)
    : manifestUrl(id, version);

/** The `app.json` that an app built here is released with, if it has one. */
function manifestSource(id, base) {
  if (hasExternalModule(id) || isHostedApp(id)) return undefined;
  const file = resolve(base, appFolder(id), 'app.json');

  return existsSync(file) ? readFileSync(file) : undefined;
}

/** What is wrong with an entry's manifest, without downloading anything. */
function manifestProblems(entry, base) {
  const id = entry[terms.shortname];
  const version = entry[terms.version];
  const url = entry[terms.manifest];
  const pinned = entry[terms.manifestIntegrity];
  const source = manifestSource(id, base);
  const fix = isHostedApp(id)
    ? `release it from the app's own repository`
    : `run \`node integrations/tooling/apps.mjs write ${id}\``;

  if (url === undefined && pinned === undefined)
    return source
      ? [`${id}: ${appFolder(id)}/app.json is not in the catalog; ${fix}`]
      : [];
  if (url !== expectedManifestUrl(id, version))
    return [
      `${id}: app-manifest is ${url}, expected ${expectedManifestUrl(id, version)}`,
    ];
  if (!/^sha384-[A-Za-z0-9+/]+={0,2}$/.test(pinned ?? ''))
    return [`${id}: app-manifest-integrity must be a sha384 SRI hash`];
  if (hasExternalModule(id)) return [];

  const path = manifestPath(id, version);
  const file = resolve(base, path);
  if (!existsSync(file)) return [`${id}: ${path} is not committed; ${fix}`];
  const bytes = readFileSync(file);
  if (integrityOf(bytes) !== pinned)
    return [
      `${id}: ${path} is ${integrityOf(bytes)}, the catalog pins ${pinned}`,
    ];
  if (!isHostedApp(id) && !source?.equals(bytes))
    return [
      `${id}: ${path} is not the same as ${appFolder(id)}/app.json. If it is on main, bump the version; then ${fix}`,
    ];

  try {
    parseAppManifest(bytes.toString('utf8'));
  } catch (error) {
    return [`${id}: ${path}: ${error.message}`];
  }

  return [];
}

/**
 * Everything about one app entry that does not need a build: the fields are
 * there, its manifest is one the host accepts when it has one, the version
 * matches the folder's version file (`versionFile`), the
 * URL is the Pages one for that version, the committed module exists and its
 * hash is the pinned integrity, and the app's folder (`appFolder`) has a
 * `build.mjs`. An app in `HOSTED_APPS` has no version file or folder here.
 */
export function staticProblems(entry, base = root) {
  const id = entry[terms.shortname];
  const version = entry[terms.version];
  const problems = [];

  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id))
    return [`app entry has no usable shortname: ${JSON.stringify(id)}`];
  if (typeof version !== 'string' || !version)
    problems.push(`${id}: app entry needs a version`);
  if (!/^sha384-[A-Za-z0-9+/]+={0,2}$/.test(entry[terms.integrity] ?? ''))
    problems.push(`${id}: app-module-integrity must be a sha384 SRI hash`);

  if (typeof version === 'string' && version)
    problems.push(...manifestProblems(entry, base));

  if (hasExternalModule(id)) {
    if (typeof version === 'string' && version) {
      if (!MODULE_PATH.test(modulePath(id, version)))
        problems.push(`${id}: version ${version} cannot be a URL path segment`);
      else if (entry[terms.module] !== externalModuleUrl(id, version))
        problems.push(
          `${id}: app-module is ${entry[terms.module]}, expected ${externalModuleUrl(id, version)}`,
        );
    }

    return problems;
  }

  if (version && !MODULE_PATH.test(modulePath(id, version)))
    problems.push(`${id}: version ${version} cannot be a URL path segment`);
  else if (version) {
    if (entry[terms.module] !== moduleUrl(id, version))
      problems.push(
        `${id}: app-module is ${entry[terms.module]}, expected ${moduleUrl(id, version)}`,
      );
    const committed = resolve(base, modulePath(id, version));
    const actual = existsSync(committed)
      ? integrityOf(readFileSync(committed))
      : undefined;
    if (!actual)
      problems.push(
        `${id}: ${modulePath(id, version)} is not committed; ${
          isHostedApp(id)
            ? `release it from the app's own repository`
            : `run \`node integrations/tooling/apps.mjs write ${id}\``
        }`,
      );
    else if (actual !== entry[terms.integrity])
      problems.push(
        `${id}: ${modulePath(id, version)} is ${actual}, the catalog pins ${entry[terms.integrity]}`,
      );
  }

  if (isHostedApp(id)) return problems;

  const file = versionFile(id, base);

  if (!file)
    problems.push(
      Object.hasOwn(APP_FOLDERS, id)
        ? `${id}: ${APP_FOLDERS[id]}/package.json does not exist to record a version`
        : `${id}: neither integrations/${id}/package.json nor integrations/${id}/app/package.json records a version`,
    );
  else {
    const pkg = JSON.parse(readFileSync(resolve(base, file), 'utf8'));
    if (pkg.version !== version)
      problems.push(
        `${id}: catalog version ${version} does not match ${file} ${pkg.version}`,
      );
  }

  if (!existsSync(resolve(base, appFolder(id), 'build.mjs')))
    problems.push(`${id}: ${appFolder(id)}/build.mjs is missing`);

  return problems;
}

/**
 * The folders whose lockfile an app's build may need: its plugin folder
 * (notion, pets: `integrations/<id>/pnpm-lock.yaml`) and its own folder
 * (issue-tracker: `integrations/issue-tracker/app/pnpm-lock.yaml`). The
 * same folders CI's "Install plugin npm dependencies" step covers for apps.
 */
export const appDependencyDirs = id => {
  const folder = appFolder(id);
  const plugin = folder.split('/').slice(0, 2).join('/');

  return [...new Set([plugin, folder])];
};

/**
 * Installs the app's missing dependencies first (see deps.mjs). `install`
 * is `true` (run pnpm), `false` (skip), or a function standing in for pnpm
 * (tests). Returns the folders installed.
 */
export function installAppDeps(id, base = root, install = true) {
  if (install === false) return [];

  return installMissing(appDependencyDirs(id), {
    base,
    ...(typeof install === 'function' ? { install } : {}),
    log: message => console.info(`apps: ${message}`),
  });
}

/** The app's module, built in memory by its own build.mjs. */
export async function buildApp(id, base = root, { install = true } = {}) {
  installAppDeps(id, base, install);
  const file = resolve(base, appFolder(id), 'build.mjs');
  // Keyed by content, so a changed build.mjs is not served from the module
  // cache within one process.
  const version = createHash('sha1').update(readFileSync(file)).digest('hex');
  const { build } = await import(`${pathToFileURL(file).href}?${version}`);
  const { text } = await build();
  const bytes = Buffer.from(text, 'utf8');

  return { bytes, integrity: integrityOf(bytes) };
}

/** Every file under apps/, as repository-relative paths with `/`. */
export function committedModules(base = root) {
  const dir = resolve(base, 'apps');
  const found = [];

  const walk = at => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(relative(base, full).split(sep).join('/'));
    }
  };

  if (existsSync(dir)) walk(dir);

  return found.sort();
}

export const git = (base, args) =>
  execFileSync('git', ['-C', base, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** Whether `ref` names a commit in the repository at `base`. */
export function hasRef(ref, base = root) {
  try {
    git(base, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);

    return true;
  } catch {
    return false;
  }
}

/** The files under `prefix` (apps/, packages/) at `ref`: path -> git blob id. */
export function publishedFiles(ref, base = root, prefix = 'apps/') {
  const published = new Map();

  for (const line of git(base, ['ls-tree', '-r', '-z', ref, '--', prefix])
    .split('\0')
    .filter(Boolean)) {
    const [meta, path] = line.split('\t');
    published.set(path, meta.split(' ')[2]);
  }

  return published;
}

/** The files under apps/ at `ref`, as a map from path to git blob id. */
export const publishedModules = (ref, base = root) =>
  publishedFiles(ref, base, 'apps/');

/** A file's git blob id, as `git hash-object` computes it (no filters). */
export const blobId = bytes =>
  createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');

/**
 * The commit where this branch and `ref` parted, or undefined when there is
 * none (no HEAD yet, or unrelated histories).
 */
export function mergeBaseWith(ref, base = root) {
  try {
    return git(base, ['merge-base', 'HEAD', ref]).trim();
  } catch {
    return undefined;
  }
}

/** Whether `base` is a shallow clone (CI's checkout is). */
export function isShallow(base = root) {
  try {
    return (
      git(base, ['rev-parse', '--is-shallow-repository']).trim() === 'true'
    );
  } catch {
    return false;
  }
}

/**
 * The one line for published files missing here because the branch is
 * behind `ref`, naming the first few.
 */
export function behindLine(ref, paths) {
  const shown = paths.slice(0, 3).join(', ');
  const more = paths.length > 3 ? `, and ${paths.length - 3} more` : '';

  return `${paths.length} file(s) published at ${ref} are not on this branch, which is behind it (${shown}${more}): merge ${ref} (never restore them by hand)`;
}

/** Whether `path` exists in the tree of commit `treeish`. */
export function inTree(treeish, path, base = root) {
  try {
    git(base, ['cat-file', '-e', `${treeish}:${path}`]);

    return true;
  } catch {
    return false;
  }
}

/**
 * Published version files that the working tree changed or deleted. A
 * published file's URL is what installed apps recorded; its bytes must stay.
 * A file `ref` published after this branch parted from it is missing here
 * because the branch is behind, not because anyone deleted it: those are
 * reported together as "behind", with the merge as the fix, since restoring
 * them by hand is what the immutability rule must never provoke.
 */
// These apps were retired from the repository together with all releases.
const RETIRED_APPS = new Set([
  'google-keep',
  'google-keep-view',
  'google-tasks',
  'notion',
  'timesheets',
]);

export function publishedProblems(ref, base = root) {
  return publishedFileProblems(ref, base, {
    prefix: 'apps/',
    retired: path => {
      const id = path.split('/')[1];

      return (
        RETIRED_APPS.has(id) &&
        !existsSync(resolve(base, 'apps', id)) &&
        !appEntries(readCatalog(base)).some(
          entry => entry[terms.shortname] === id,
        )
      );
    },
  });
}

/**
 * `publishedProblems` for any folder of version files (apps/, packages/):
 * `retired(path)` says a deleted file was retired on purpose.
 */
export function publishedFileProblems(
  ref,
  base = root,
  { prefix, retired = () => false },
) {
  const problems = [];
  const mergeBase = mergeBaseWith(ref, base);
  // Behind only when the branch point is not `ref` itself.
  // A shallow clone counts as having none: its merge-base may stop short of
  // the real one, so it cannot tell "behind" from "deleted" either.
  const shallow = isShallow(base);
  const behindRef =
    !shallow &&
    mergeBase !== undefined &&
    mergeBase !== git(base, ['rev-parse', `${ref}^{commit}`]).trim();
  const behind = [];
  // Without a merge-base (unrelated histories, or a shallow clone such as
  // CI's, where `git merge-base` fails or may stop short), a file main
  // published since cannot be told from one this branch lost: say both.
  const unsure =
    mergeBase === undefined || shallow
      ? ` (This ${shallow ? 'shallow clone' : 'checkout'} cannot tell whether the branch is behind ${ref}: if it is, merge ${ref} first instead.)`
      : '';

  for (const [path, blob] of publishedFiles(ref, base, prefix)) {
    const file = resolve(base, path);
    if (!existsSync(file)) {
      if (retired(path)) continue;

      if (behindRef && !inTree(mergeBase, path, base)) behind.push(path);
      else
        problems.push(
          `${path} is published at ${ref} and was deleted. Published versions stay available: restore it.${unsure}`,
        );
    } else if (blobId(readFileSync(file)) !== blob)
      problems.push(
        `${path} is published at ${ref} and was changed. Published versions are immutable: restore it and release a new version.`,
      );
  }

  if (behind.length) problems.push(behindLine(ref, behind));

  return problems;
}

/** The app entries of the catalog at `ref`, by shortname. */
function publishedEntries(ref, base) {
  const path = 'integrations/catalog.json';
  if (!ref || !inTree(ref, path, base)) return new Map();

  return new Map(
    appEntries(JSON.parse(git(base, ['show', `${ref}:${path}`]))).map(entry => [
      entry[terms.shortname],
      entry,
    ]),
  );
}

/**
 * What a manifest changed since the catalog at `ref` that no update may
 * change (`changedTables`). The manifests are read from this repository, or
 * downloaded when the app publishes them itself.
 */
export async function manifestChanges(ref, base = root, fetchModule = fetch) {
  const published = publishedEntries(ref, base);
  const problems = [];

  const read = async (entry, treeish) => {
    const id = entry[terms.shortname];
    if (hasExternalModule(id))
      return fetchExternal(manifestOf(entry), fetchModule);
    const file = manifestPath(id, entry[terms.version]);

    return treeish
      ? git(base, ['show', `${treeish}:${file}`])
      : readFileSync(resolve(base, file), 'utf8');
  };

  for (const entry of appEntries(readCatalog(base))) {
    const id = entry[terms.shortname];
    const before = published.get(id);
    if (!before?.[terms.manifest]) continue;

    if (!entry[terms.manifest]) {
      problems.push(
        `${id}: has an app-manifest at ${ref} and none here. A new install would get one table without columns. Keep the manifest.`,
      );
      continue;
    }

    if (before[terms.manifestIntegrity] === entry[terms.manifestIntegrity])
      continue;

    try {
      const then = parseAppManifest(await read(before, ref));
      const now = parseAppManifest(await read(entry));
      problems.push(
        ...changedTables(then, now).map(
          change => `${id}: app-manifest, compared with ${ref}: ${change}.`,
        ),
      );
    } catch (error) {
      problems.push(
        `${id}: could not compare app-manifest with ${ref}: ${error.message}`,
      );
    }
  }

  return problems;
}

const moduleOf = entry => ({
  url: entry[terms.module],
  integrity: entry[terms.integrity],
  limit: 4 * 1024 * 1024,
  limitName: "Atomic's 4 MiB bundle limit",
});
const manifestOf = entry => ({
  url: entry[terms.manifest],
  integrity: entry[terms.manifestIntegrity],
  limit: 64 * 1024,
  limitName: "Atomic's 64 KiB manifest limit",
});

/** Downloads a published file without following a redirect to another origin,
 *  and throws unless it is the one the catalog pins. */
async function fetchExternal({ url, integrity, limit, limitName }, get) {
  let response;
  let text;

  try {
    response = await get(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { Origin: 'https://atomic.place' },
    });
    text = response.ok ? await response.text() : '';
  } catch (error) {
    throw new Error(`could not fetch ${url}: ${error.message}`, {
      cause: error,
    });
  }

  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  if (response.headers.get('access-control-allow-origin') !== '*')
    throw new Error(`${url} must allow downloads from any Atomic host`);
  if (Buffer.byteLength(text) > limit)
    throw new Error(`${url} exceeds ${limitName}`);
  const actual = integrityOf(text);
  if (actual !== integrity)
    throw new Error(`${url} is ${actual}, the catalog pins ${integrity}`);

  return text;
}

/** What of the types in an entry's manifest is not published, nor will be by
 *  merging this. */
async function typeProblems(entry, text, base, fetchModule) {
  const missing = await missingTypes(
    parseAppManifest(text),
    repositoryTerms(base),
    fetchModule,
  );

  return missing.map(
    problem => `${entry[terms.shortname]}: app-manifest: ${problem}`,
  );
}

/** Check the published release of an app that hosts its own files, and the
 *  types in its manifest when `newTypes`. */
async function checkExternalRelease(entry, base, fetchModule, newTypes) {
  const id = entry[terms.shortname];
  const problems = [];

  try {
    await fetchExternal(moduleOf(entry), fetchModule);
  } catch (error) {
    problems.push(`${id}: ${error.message}`);
  }

  if (entry[terms.manifest] === undefined) return problems;

  try {
    const text = await fetchExternal(manifestOf(entry), fetchModule);
    if (newTypes)
      problems.push(...(await typeProblems(entry, text, base, fetchModule)));
  } catch (error) {
    problems.push(`${id}: app-manifest: ${error.message}`);
  }

  return problems;
}

/**
 * All problems with the apps: per entry, `staticProblems` and a fresh build
 * that must equal the committed module (not for `HOSTED_APPS`); the shape of everything under apps/;
 * and, when `published` names a ref, that none of its version files changed
 * and no manifest changed what an update may not change.
 */
export async function check({
  base = root,
  published,
  install = true,
  fetchModule = fetch,
} = {}) {
  const problems = [];
  const before = publishedEntries(published, base);

  for (const entry of appEntries(readCatalog(base))) {
    const found = staticProblems(entry, base);
    problems.push(...found);
    if (found.length) continue;
    const id = entry[terms.shortname];
    // A published type never changes, so those of a manifest that is on main
    // were checked before. Asking again would fail every pull request while
    // atomicdata.dev is down.
    const newTypes =
      entry[terms.manifestIntegrity] !==
      before.get(id)?.[terms.manifestIntegrity];

    if (hasExternalModule(id)) {
      problems.push(
        ...(await checkExternalRelease(entry, base, fetchModule, newTypes)),
      );
      continue;
    }

    if (entry[terms.manifest] && newTypes) {
      const file = manifestPath(id, entry[terms.version]);
      const text = readFileSync(resolve(base, file), 'utf8');
      problems.push(...(await typeProblems(entry, text, base, fetchModule)));
    }

    if (isHostedApp(id)) continue;

    const path = modulePath(id, entry[terms.version]);
    const { integrity } = await buildApp(id, base, { install });
    if (integrity !== entry[terms.integrity])
      problems.push(
        `${id}: a fresh build is ${integrity}, ${path} and the catalog pin ${entry[terms.integrity]}. ` +
          `If ${path} is not on main yet, run \`node integrations/tooling/apps.mjs write ${id}\`. ` +
          `If it is, it is immutable: bump the version in ${versionFile(id, base)} and catalog.json, then write.`,
      );
  }

  for (const path of committedModules(base))
    if (!MODULE_PATH.test(path))
      problems.push(
        `${path}: apps/ holds only apps/<id>/<version>/ui.js and app.json (see integrations/README.md, "Publishing a drive app")`,
      );

  if (published)
    problems.push(
      ...publishedProblems(published, base),
      ...(await manifestChanges(published, base, fetchModule)),
    );

  return problems;
}

/**
 * Builds each app entry (or only `only`) into `apps/<id>/<version>/ui.js` and
 * sets its URL and integrity. Refuses to change a version file that is
 * already published at `published`, before writing anything.
 */
export async function write({
  only,
  base = root,
  published,
  install = true,
} = {}) {
  if (hasExternalModule(only) || isHostedApp(only))
    throw new Error(`${only} is published from its own repository`);

  const catalog = readCatalog(base);
  const onMain = published ? publishedModules(published, base) : new Map();
  const builds = [];

  for (const entry of appEntries(catalog)) {
    const id = entry[terms.shortname];
    if (hasExternalModule(id) || isHostedApp(id) || (only && id !== only))
      continue;
    const version = entry[terms.version];
    const path = modulePath(id, version);
    if (!MODULE_PATH.test(path))
      throw new Error(`${id}: version ${version} cannot be a URL path segment`);
    const built = await buildApp(id, base, { install });
    const blob = onMain.get(path);
    if (blob && blob !== blobId(built.bytes))
      throw new Error(
        `${id}: ${path} is published at ${published} with different bytes. ` +
          `Bump the version in ${versionFile(id, base)} and catalog.json first.`,
      );
    const manifest = manifestSource(id, base);
    const manifestFile = manifestPath(id, version);
    if (manifest) parseAppManifest(manifest.toString('utf8'));
    // Also a version that was published without one: its files are complete.
    if (blob && onMain.get(manifestFile) !== (manifest && blobId(manifest)))
      throw new Error(
        `${id}: ${path} is published at ${published} with another app.json, or without one. ` +
          `Bump the version in ${versionFile(id, base)} and catalog.json first.`,
      );
    builds.push({ entry, id, version, path, manifest, manifestFile, ...built });
  }

  if (only && !builds.length)
    throw new Error(`${only} is not an app entry in catalog.json`);

  for (const {
    entry,
    id,
    version,
    path,
    bytes,
    integrity,
    manifest,
    manifestFile,
  } of builds) {
    mkdirSync(dirname(resolve(base, path)), { recursive: true });
    writeFileSync(resolve(base, path), bytes);
    entry[terms.module] = moduleUrl(id, version);
    entry[terms.integrity] = integrity;

    if (manifest) {
      writeFileSync(resolve(base, manifestFile), manifest);
      entry[terms.manifest] = manifestUrl(id, version);
      entry[terms.manifestIntegrity] = integrityOf(manifest);
    } else {
      delete entry[terms.manifest];
      delete entry[terms.manifestIntegrity];
    }
  }

  writeFileSync(catalogPath(base), `${JSON.stringify(catalog, null, 2)}\n`);

  return builds.map(({ path, bytes, integrity }) => ({
    path,
    bytes: bytes.length,
    integrity,
  }));
}

/** `--published <ref>`, else origin/main when it exists, else nothing. */
/** `--published <ref>` from `args` (removed from them), else origin/main. */
export function publishedRef(args, label = 'apps') {
  const at = args.indexOf('--published');

  if (at >= 0) {
    const ref = args[at + 1];
    if (!ref || !hasRef(ref))
      throw new Error(`--published ${ref ?? ''}: not a commit here`);
    args.splice(at, 2);

    return ref;
  }

  if (hasRef('origin/main')) return 'origin/main';
  console.warn(
    `${label}: no origin/main here, so published versions are not compared`,
  );

  return undefined;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...args] = process.argv.slice(2);
  const noInstall = args.indexOf('--no-install');
  const install = noInstall === -1;
  if (!install) args.splice(noInstall, 1);

  if (command === 'check') {
    const published = publishedRef(args);
    const problems = await check({ published, install });
    for (const p of problems) console.error(p);
    if (problems.length) process.exit(1);
    console.info(
      `apps: ${appEntries(readCatalog()).length} app entr(y/ies) match their committed modules and builds` +
        (published ? `; no version published at ${published} changed` : ''),
    );
  } else if (command === 'write') {
    const published = publishedRef(args);
    for (const written of await write({ only: args[0], published, install }))
      console.info(JSON.stringify(written));
  } else {
    console.error(
      'usage: apps.mjs check [--published <ref>] [--no-install] | write [<id>] [--published <ref>] [--no-install]',
    );
    process.exit(2);
  }
}
