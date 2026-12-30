/**
 * `app.json`, the manifest a drive app publishes next to its module: its
 * tables, and the published class of the rows of each. A catalog entry links
 * to it with `app-manifest`.
 *
 * The rules are the host's (`planAppManifest` and `readRowClasses` in
 * atomic-server's `browser/lib/src/app-manifest.ts`). A host refuses to
 * install an app when they are broken, so `apps.mjs check` refuses it first.
 * Kept as a copy: those are TypeScript, this script runs in plain Node, and
 * the pinned atomic-server may be from before app manifests. Change them
 * together.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const P = 'https://atomicdata.dev/properties/';
const CLASS = 'https://atomicdata.dev/classes/Class';

const MAX_TABLES = 8;
const MAX_BYTES = 64 * 1024;
const TABLE_KEY = /^[a-z][A-Za-z0-9]{0,63}$/;

const isObject = value =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Throws with the reason when a host would refuse `manifest`. */
export function checkAppManifest(manifest) {
  if (!isObject(manifest)) throw new Error('must be an object');
  if (manifest.schemaVersion !== 1) throw new Error('needs `schemaVersion` 1');
  const tables = isObject(manifest.tables)
    ? Object.entries(manifest.tables)
    : [];

  if (tables.length === 0 || tables.length > MAX_TABLES)
    throw new Error(`needs one to ${MAX_TABLES} \`tables\``);

  for (const [key, table] of tables) {
    if (!TABLE_KEY.test(key) || key in {})
      throw new Error(`invalid table key ${JSON.stringify(key)}`);
    if (typeof table?.name !== 'string' || !table.name.trim())
      throw new Error(`table '${key}' needs a name`);
    // A host also takes http on its own machine, for development.
    if (
      !URL.canParse(table.rowClass) ||
      new URL(table.rowClass).protocol !== 'https:'
    )
      throw new Error(
        `table '${key}' needs a \`rowClass\`: the https URL of a published class`,
      );
  }
}

/** The manifest in `text`. Throws when it is not one a host accepts. */
export function parseAppManifest(text) {
  if (Buffer.byteLength(text) > MAX_BYTES)
    throw new Error('is larger than 64 KiB');
  const manifest = JSON.parse(text);
  checkAppManifest(manifest);

  return manifest;
}

/**
 * What a new version may not change, as lines to read: the table that comes
 * first. It is the one the app opens with, also for an app that is updated
 * from a version without a manifest. Both manifests are valid.
 */
export function changedTables(before, now) {
  const [main] = Object.keys(before.tables);
  const [first] = Object.keys(now.tables);

  return main === first
    ? []
    : [`the first table was '${main}' and is '${first}' here. Keep it first`];
}

/** The folders whose terms are published at atomicdata.dev when they reach
 *  `main` (`ontology/<domain>/v<N>`), by
 *  `.github/workflows/syncables-ontology-atomic.yml`. */
export function termFolders(base) {
  const root = resolve(base, 'ontology');
  if (!existsSync(root)) return [];

  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(({ name }) =>
      readdirSync(join(root, name), { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^v\d+$/.test(entry.name))
        .map(entry => join(root, name, entry.name)),
    );
}

/** The terms this repository publishes at atomicdata.dev, by subject. */
export function repositoryTerms(base) {
  const found = new Map();

  for (const folder of termFolders(base))
    for (const file of readdirSync(folder, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!file.isFile() || file.name === 'index.json') continue;
      const parsed = JSON.parse(
        readFileSync(join(file.parentPath, file.name), 'utf8'),
      );
      for (const resource of [parsed].flat())
        found.set(resource['@id'], resource);
    }

  return found;
}

/**
 * The types of a valid manifest that nobody could read once this is merged, as
 * lines to read. A term is in `terms`, so the merge publishes it, or its URL
 * already answers with it.
 */
export async function missingTypes(manifest, terms, get = fetch) {
  const read = async subject => {
    // A hash (`atomic:prop:`) says nothing about where a drive can read it.
    if (!subject.startsWith('https://')) return undefined;
    const own = terms.get(subject);
    if (own) return own;

    try {
      const response = await get(subject, {
        signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'application/ad+json' },
      });

      return response.ok ? await response.json() : undefined;
    } catch {
      return undefined;
    }
  };

  const problems = [];

  for (const [key, { rowClass }] of Object.entries(manifest.tables)) {
    const type = await read(rowClass);

    if (!type?.[`${P}isA`]?.includes(CLASS)) {
      problems.push(
        `table '${key}': ${rowClass} is not a published class, and not one in ontology/<domain>/v<N>`,
      );
      continue;
    }

    const columns = ['requires', 'recommends'].flatMap(
      list => type[`${P}${list}`] ?? [],
    );
    const found = await Promise.all(columns.map(read));
    for (const [i, column] of columns.entries())
      if (!found[i]?.[`${P}datatype`])
        problems.push(
          `table '${key}': its column ${column} is not a published property, and not one in ontology/<domain>/v<N>`,
        );
  }

  return problems;
}
