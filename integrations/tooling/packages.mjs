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
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PAGES_BASE,
  blobId,
  catalogPath,
  hasRef,
  integrityOf,
  readCatalog,
  root,
} from './apps.mjs';

const P = 'https://atomicdata.dev/integrations/properties/';

export const terms = {
  shortname: 'https://atomicdata.dev/properties/shortname',
  version: `${P}version`,
  package: `${P}plugin-package`,
  integrity: `${P}plugin-package-integrity`,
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

/** Builds plugin `id` in memory: its zip bytes and their integrity. */
export async function buildPackage(id, base = root) {
  const script = packageScript(id, base);
  if (!existsSync(script))
    throw new Error(`${id}: no ${script} to build its package`);
  // Keyed by the script's content, so a changed script is imported afresh in
  // the same process (the tests rewrite it).
  const url = pathToFileURL(script);
  url.search = `?v=${blobId(readFileSync(script))}`;
  const { packagePlugin } = await import(url.href);
  const bytes = Buffer.from(await packagePlugin());

  return { bytes, integrity: integrityOf(bytes) };
}

const git = (base, args) =>
  execFileSync('git', args, { cwd: base, encoding: 'utf8' });

/** The files under packages/ in the working tree. */
export function committedPackages(base = root) {
  return git(base, ['ls-files', '-z', '--', 'packages/'])
    .split('\0')
    .filter(Boolean);
}

/** The files under packages/ at `ref`, as a map from path to git blob id. */
export function publishedPackages(ref, base = root) {
  const published = new Map();

  for (const line of git(base, ['ls-tree', '-r', '-z', ref, '--', 'packages/'])
    .split('\0')
    .filter(Boolean)) {
    const [meta, path] = line.split('\t');
    published.set(path, meta.split(' ')[2]);
  }

  return published;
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

  return problems;
}

/** Published package files that the working tree changed or deleted. */
export function publishedProblems(ref, base = root) {
  const problems = [];

  for (const [path, blob] of publishedPackages(ref, base)) {
    const file = resolve(base, path);
    if (!existsSync(file))
      problems.push(
        `${path} is published at ${ref} and was deleted. Published versions stay available: restore it (or merge ${ref} if this branch is behind).`,
      );
    else if (blobId(readFileSync(file)) !== blob)
      problems.push(
        `${path} is published at ${ref} and was changed. Published versions are immutable: restore it and release a new version.`,
      );
  }

  return problems;
}

export async function check({ base = root, published } = {}) {
  const problems = [];

  for (const entry of packageEntries(readCatalog(base))) {
    const found = staticProblems(entry, base);
    problems.push(...found);
    if (found.length) continue;
    const id = entry[terms.shortname];
    const { integrity } = await buildPackage(id, base);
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
export async function write({ only, base = root, published } = {}) {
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
    const built = await buildPackage(id, base);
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

function publishedRef(args) {
  const at = args.indexOf('--published');

  if (at >= 0) {
    const ref = args[at + 1];
    if (!ref || !hasRef(ref))
      throw new Error(`--published ${ref ?? ''}: not a commit here`);
    args.splice(at, 2);

    return ref;
  }

  return hasRef('origin/main') ? 'origin/main' : undefined;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...args] = process.argv.slice(2);

  if (command === 'check') {
    const published = publishedRef(args);
    const problems = await check({ published });
    for (const p of problems) console.error(p);
    if (problems.length) process.exit(1);
    console.info(
      `packages: ${packageEntries(readCatalog()).length} package entr(y/ies) match their committed zips and builds` +
        (published ? `; no version published at ${published} changed` : ''),
    );
  } else if (command === 'write') {
    const published = publishedRef(args);
    for (const written of await write({ only: args[0], published }))
      console.info(JSON.stringify(written));
  } else {
    console.error(
      'usage: packages.mjs check [--published <ref>] | write [<id>] [--published <ref>]',
    );
    process.exit(2);
  }
}
