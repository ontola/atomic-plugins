import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blake3 } from '@noble/hashes/blake3.js';
import { load, JSON_SCHEMA } from 'js-yaml';
import {
  applyOverlay,
  deriveOntology,
  describeResourceFields,
  ontologyShortname,
  prepareDocument,
} from 'syncables/browser';
import { root } from '../../../ontology-kit/ontology.mjs';
import { coreFiles } from '../../../ontology-kit/syncables-core.mjs';
import { createDerivation, SYNCABLES } from '../../../ontology-kit/syncables-derive.mjs';

const version = 'v1';
// Syncables terms have one source, served at atomicdata.dev. The files under
// ontology/syncables/v1/ are the published definitions, not the subjects.
// The derivation itself is ontology-kit/syncables-derive.mjs, which the
// Syncables plugin's frame bundles too; the hand-defined core terms are in
// ontology-kit/syncables-core.mjs.
export { SYNCABLES };
const catalog = 'catalog/2026-11-20-reference-links.json';
const overlays = new URL('../../', import.meta.url);
const pages = 'https://ontola.github.io/atomic-plugins/overlays/';

export const { propertyId, platformFiles } = createDerivation({
  blake3,
  syncables: {
    prepareDocument,
    deriveOntology,
    describeResourceFields,
    ontologyShortname,
  },
});

async function source(url) {
  if (url.startsWith(pages))
    return load(
      await readFile(new URL(url.slice(pages.length), overlays), 'utf8'),
      { schema: JSON_SCHEMA },
    );
  const response = await fetch(url);
  if (!response.ok) throw new Error(url + ': HTTP ' + response.status);
  return load(await response.text(), { schema: JSON_SCHEMA });
}

export async function generate() {
  const { platforms } = JSON.parse(
    await readFile(new URL(catalog, overlays), 'utf8'),
  );
  const files = new Map();
  const index = Object.create(null);
  for (const entry of platforms) {
    let doc = await source(entry.openapi);
    for (const url of entry.overlays ?? [])
      doc = applyOverlay(doc, await source(url));
    const platform = platformFiles(entry.name, doc);
    index[entry.name] = platform.index;
    for (const [path, value] of platform.files) files.set(path, value);
  }
  files.set('index.json', index);
  for (const [path, value] of coreFiles().files) files.set(path, value);
  return files;
}

export async function publish(files, directory, check) {
  const existing = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const expected = new Set(
    [...files.keys()].map(path => resolve(directory, path)),
  );
  for (const entry of existing) {
    const path = resolve(entry.parentPath, entry.name);
    if (!entry.isDirectory() && !expected.has(path))
      throw new Error('Unexpected file ' + path);
  }
  for (const [path, value] of files) {
    const file = resolve(directory, path);
    const bytes = JSON.stringify(value, null, 2) + '\n';
    if (!check) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    if ((await readFile(file, 'utf8')) !== bytes)
      throw new Error(
        'Schema differs at ' + path + '. Published versions are immutable.',
      );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const mode = process.argv[2];
  if (!['build', 'check'].includes(mode))
    throw new Error('Usage: node generate.mjs build|check');
  const files = await generate();
  await publish(
    files,
    resolve(root, 'ontology/syncables', version),
    mode === 'check',
  );
  console.log(mode, files.size, 'Syncables schema files from', catalog);
}
