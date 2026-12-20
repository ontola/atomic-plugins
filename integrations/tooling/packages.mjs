// @wc-ignore-file
/**
 * Packaged plugins in the catalog: check them, and write a new version's zip.
 *
 * A catalog.json entry is an installable packaged plugin when it carries
 * `plugin-package` (the URL of the plugin zip for exactly `version`) and
 * `plugin-package-integrity` (the SRI hash of those bytes). The host downloads
 * the zip, refuses it unless the hash matches, publishes it to the node as a
 * Release and installs it after the person reviews what it asks for
 * (atomic-server `browser/lib/src/catalog-package.ts`). Unlike a drive app
 * (apps.mjs), whose source every install copies, one Release on a node serves
 * every Installation of that version.
 *
 * The zip is the output of `integrations/<id>/app/package.mjs`
 * (`packagePlugin()`, deterministic), committed at
 * `packages/<id>/<version>/<id>.zip` and served by GitHub Pages:
 *
 *   https://ontola.github.io/atomic-plugins/packages/<id>/<version>/<id>.zip
 *
 * As for drive apps, a version file on `main` is never changed or deleted
 * (`check --published`); a changed build needs a new version.
 *
 *   node integrations/tooling/packages.mjs check [--published <ref>]  # CI
 *   node integrations/tooling/packages.mjs write [<id>]  # build into packages/, set url + integrity
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PAGES_BASE,
  blobId,
  catalogPath,
  git,
  integrityOf,
  publishedFileProblems,
  publishedFiles,
  publishedRef,
  readCatalog,
  root,
} from './apps.mjs';
import { installMissing } from './deps.mjs';

const P = 'https://atomicdata.dev/integrations/properties/';

export const terms = {
  shortname: 'https://atomicdata.dev/properties/shortname',
  version: `${P}version`,
  package: `${P}plugin-package`,
  integrity: `${P}plugin-package-integrity`,
  module: `${P}app-module`,
  connector: `${P}service-connector`,
};

/** The committed zip of one plugin version, relative to the repository root. */
export const packagePath = (id, version) =>
  `packages/${id}/${version}/${id}.zip`;
export const packageUrl = (id, version) =>
  `${PAGES_BASE}${packagePath(id, version)}`;

/** `packages/<id>/<version>/<id>.zip` and nothing else lives under packages/. */
const PACKAGE_PATH =
  /^packages\/([a-z0-9][a-z0-9-]*)\/[0-9A-Za-z][0-9A-Za-z.+-]*\/\1\.zip$/;

/** Catalog entries that are packaged plugins: they carry `plugin-package`. */
export function packageEntries(catalog) {
  return catalog.filter(
    entry =>
      entry &&
      typeof entry === 'object' &&
      typeof entry[terms.package] === 'string',
  );
}

/** The script that builds plugin `id`'s zip. */
export const packageScript = (id, base = root) =>
  resolve(base, 'integrations', id, 'app', 'package.mjs');

/**
 * Builds plugin `id` in memory: its zip bytes and their integrity. Installs
 * the package's missing npm dependencies first (`install`: true, false, or
 * a stand-in for pnpm in tests), as apps.mjs does for drive apps.
 */
export async function buildPackage(id, base = root, { install = true } = {}) {
  const script = packageScript(id, base);
  if (!existsSync(script))
    throw new Error(`${id}: no ${script} to build its package`);
  if (install !== false)
    installMissing([`integrations/${id}`, `integrations/${id}/app`], {
      base,
      ...(typeof install === 'function' ? { install } : {}),
      log: message => console.info(`packages: ${message}`),
    });
  // Keyed by the script's content, so a changed script is imported afresh in
  // the same process (the tests rewrite it).
  const url = pathToFileURL(script);
  url.search = `?v=${blobId(readFileSync(script))}`;
  const { packagePlugin } = await import(url.href);
  const bytes = Buffer.from(await packagePlugin());

  return { bytes, integrity: integrityOf(bytes) };
}

/** The files under packages/ in the working tree. */
export function committedPackages(base = root) {
  return git(base, ['ls-files', '-z', '--', 'packages/'])
    .split('\0')
    .filter(Boolean);
}

/** The files under packages/ at `ref`, as a map from path to git blob id. */
export const publishedPackages = (ref, base = root) =>
  publishedFiles(ref, base, 'packages/');

/**
 * `name` and `version` of the `plugin.json` in a stored zip: the package's
 * own identity, which must agree with its catalog entry.
 */
export function zipPluginJson(bytes) {
  for (let at = 0; at + 30 <= bytes.length; ) {
    if (bytes.readUInt32LE(at) !== 0x04034b50) break;
    const method = bytes.readUInt16LE(at + 8);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const extra = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 30, at + 30 + nameLength);
    const start = at + 30 + nameLength + extra;

    if (name === 'plugin.json') {
      if (method !== 0) throw new Error('plugin.json is not stored');

      return JSON.parse(bytes.toString('utf8', start, start + size));
    }

    at = start + size;
  }

  throw new Error('the package has no plugin.json');
}

/** What is wrong with one package entry without building it. */
export function staticProblems(entry, base = root) {
  const id = entry[terms.shortname];
  const version = entry[terms.version];
  if (typeof id !== 'string' || typeof version !== 'string')
    return [`a plugin-package entry needs a shortname and a version`];
  const path = packagePath(id, version);
  if (!PACKAGE_PATH.test(path))
    return [`${id}: version ${version} cannot be a URL path segment`];
  const problems = [];
  if (entry[terms.module] !== undefined)
    problems.push(
      `${id}: an entry is a drive app (app-module) or a packaged plugin (plugin-package), not both`,
    );
  if (!/^sha384-[A-Za-z0-9+/]+={0,2}$/.test(entry[terms.integrity] ?? ''))
    problems.push(`${id}: plugin-package-integrity must be a sha384 SRI hash`);
  const connector = entry[terms.connector];
  if (
    connector !== undefined &&
    !(
      connector &&
      typeof connector === 'object' &&
      ['platform-class', 'platform-id-property'].every(
        key =>
          typeof connector[key] === 'string' &&
          /^https:\/\/\S+$/.test(connector[key]),
      ) &&
      Object.keys(connector).length === 2
    )
  )
    problems.push(
      `${id}: service-connector needs exactly platform-class and platform-id-property, both https URLs`,
    );
  if (entry[terms.package] !== packageUrl(id, version))
    problems.push(
      `${id}: plugin-package is ${entry[terms.package]}, expected ${packageUrl(id, version)}`,
    );
  const file = resolve(base, path);
  if (!existsSync(file))
    problems.push(
      `${id}: ${path} is missing; run \`node integrations/tooling/packages.mjs write ${id}\``,
    );
  else if (integrityOf(readFileSync(file)) !== entry[terms.integrity])
    problems.push(
      `${id}: ${path} is ${integrityOf(readFileSync(file))}, the catalog pins ${entry[terms.integrity]}`,
    );
  else problems.push(...identityProblems(entry, readFileSync(file), path));

  return problems;
}

/** The zip's plugin.json must name the entry's shortname and version. */
function identityProblems(entry, bytes, what) {
  const id = entry[terms.shortname];
  let json;

  try {
    json = zipPluginJson(bytes);
  } catch (error) {
    return [`${id}: ${what}: ${error.message}`];
  }

  return [
    ...(json.name !== id
      ? [`${id}: ${what}'s plugin.json names ${json.name}`]
      : []),
    ...(json.version !== entry[terms.version]
      ? [
          `${id}: ${what}'s plugin.json is version ${json.version}, the catalog entry ${entry[terms.version]}. Bump both together (integrations/${id}/app/package.json).`,
        ]
      : []),
  ];
}

/** Published package files that the working tree changed or deleted. */
export const publishedProblems = (ref, base = root) =>
  publishedFileProblems(ref, base, { prefix: 'packages/' });

export async function check({ base = root, published, install } = {}) {
  const problems = [];

  for (const entry of packageEntries(readCatalog(base))) {
    const found = staticProblems(entry, base);
    problems.push(...found);
    if (found.length) continue;
    const id = entry[terms.shortname];
    const { integrity } = await buildPackage(id, base, { install });
    if (integrity !== entry[terms.integrity])
      problems.push(
        `${id}: a fresh build is ${integrity}, the catalog pins ${entry[terms.integrity]}. ` +
          `If ${packagePath(id, entry[terms.version])} is not on main yet, run \`node integrations/tooling/packages.mjs write ${id}\`. ` +
          `If it is, it is immutable: bump the version first.`,
      );
  }

  for (const path of committedPackages(base))
    if (!PACKAGE_PATH.test(path))
      problems.push(
        `${path}: packages/ holds only packages/<id>/<version>/<id>.zip`,
      );

  if (published) problems.push(...publishedProblems(published, base));

  return problems;
}

/**
 * Builds each package entry (or only `only`) into its version file and sets
 * its URL and integrity. Refuses to change a version file that is already
 * published at `published`, before writing anything.
 */
export async function write({ only, base = root, published, install } = {}) {
  const catalog = readCatalog(base);
  const onMain = published ? publishedPackages(published, base) : new Map();
  const builds = [];

  for (const entry of packageEntries(catalog)) {
    const id = entry[terms.shortname];
    if (only && id !== only) continue;
    const version = entry[terms.version];
    const path = packagePath(id, version);
    if (!PACKAGE_PATH.test(path))
      throw new Error(`${id}: version ${version} cannot be a URL path segment`);
    const built = await buildPackage(id, base, { install });
    const problems = identityProblems(entry, built.bytes, 'the build');
    if (problems.length) throw new Error(problems.join('\n'));
    const blob = onMain.get(path);
    if (blob && blob !== blobId(built.bytes))
      throw new Error(
        `${id}: ${path} is published at ${published} with different bytes. Bump the version first.`,
      );
    builds.push({ entry, id, version, path, ...built });
  }

  if (only && !builds.length)
    throw new Error(`${only} is not a plugin-package entry in catalog.json`);

  for (const { entry, id, version, path, bytes, integrity } of builds) {
    mkdirSync(dirname(resolve(base, path)), { recursive: true });
    writeFileSync(resolve(base, path), bytes);
    entry[terms.package] = packageUrl(id, version);
    entry[terms.integrity] = integrity;
  }

  writeFileSync(catalogPath(base), `${JSON.stringify(catalog, null, 2)}\n`);

  return builds.map(({ path, bytes, integrity }) => ({
    path,
    bytes: bytes.length,
    integrity,
  }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...args] = process.argv.slice(2);

  if (command === 'check') {
    const published = publishedRef(args, 'packages');
    const problems = await check({ published });
    for (const p of problems) console.error(p);
    if (problems.length) process.exit(1);
    console.info(
      `packages: ${packageEntries(readCatalog()).length} package entr(y/ies) match their committed zips and builds` +
        (published ? `; no version published at ${published} changed` : ''),
    );
  } else if (command === 'write') {
    const published = publishedRef(args, 'packages');
    for (const written of await write({ only: args[0], published }))
      console.info(JSON.stringify(written));
  } else {
    console.error(
      'usage: packages.mjs check [--published <ref>] | write [<id>] [--published <ref>]',
    );
    process.exit(2);
  }
}
