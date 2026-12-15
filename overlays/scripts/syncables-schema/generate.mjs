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
import {
  atomic as a,
  DATATYPES,
  root,
} from '../../../ontology-kit/ontology.mjs';

const version = 'v1';
// Syncables terms have one source, served at atomicdata.dev. The files under
// ontology/syncables/v1/ are the published definitions, not the subjects.
export const SYNCABLES = 'https://atomicdata.dev/syncables/' + version;
const catalog = 'catalog/2026-11-20-reference-links.json';
const overlays = new URL('../../', import.meta.url);
const pages = 'https://ontola.github.io/atomic-plugins/overlays/';
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Same three strings in JCS key order as @tomic/lib's propertyId.
export function propertyId(ontology, shortname, datatype) {
  if (!slug.test(shortname) || !DATATYPES.includes(datatype))
    throw new Error('Invalid Property: ' + shortname + ' ' + datatype);
  const bytes = Buffer.from(JSON.stringify({ datatype, ontology, shortname }));
  const hash = blake3(bytes, {
    context: Buffer.from('atomic property identity v1'),
  });
  return 'atomic:prop:' + Buffer.from(hash).toString('hex');
}

function collectFields(schema, fields = new Map()) {
  for (const [name, field] of Object.entries(schema?.properties ?? {}))
    fields.set(ontologyShortname(name), { name, schema: field });
  for (const branch of schema?.allOf ?? []) collectFields(branch, fields);
  return fields;
}

// Some enumerable resources declare the shape only on the item GET.
// Address-only resources without collections are not item representations.
function withItemSchema(doc, declaration) {
  if (declaration.schema || !Object.keys(declaration.collections ?? {}).length)
    return declaration;
  const path = declaration.identity?.urlTemplate;
  const schema =
    doc.paths?.[path]?.get?.responses?.['200']?.content?.['application/json']
      ?.schema;
  if (!schema) throw new Error('Missing item schema for ' + path);
  return { ...declaration, schema };
}

export function platformFiles(platform, document, base = SYNCABLES) {
  if (!slug.test(platform)) throw new Error('Invalid platform ' + platform);
  const files = new Map();
  const index = Object.create(null);
  if (!Object.keys(document.components?.crudResources ?? {}).length)
    return { files, index };
  const doc = prepareDocument(document);
  const namespace = base + '/' + platform;
  const classId = resource =>
    namespace + '/classes/' + ontologyShortname(resource);
  for (const resource of Object.keys(doc.components.crudResources).sort()) {
    const declaration = withItemSchema(
      doc,
      doc.components.crudResources[resource],
    );
    const shortname = ontologyShortname(resource);
    const path = platform + '/' + shortname;
    if (files.has(path) || shortname === 'classes')
      throw new Error('Duplicate or reserved resource ' + path);
    const ontology = namespace + '/' + shortname;
    // Equal field names can have different types in sibling resources.
    const { terms } = deriveOntology({
      ...doc,
      components: {
        ...doc.components,
        crudResources: { [resource]: declaration },
      },
    });
    const row = terms.find(t => t.kind === 'class');
    const fields = collectFields(declaration.schema);
    const links = new Map(
      describeResourceFields(doc, resource).map(l => [l.property, l]),
    );
    const requires = [],
      recommends = [],
      properties = [];
    const constraints = {};
    for (const term of terms.filter(t => t.kind === 'property')) {
      const link = links.get(term.shortname);
      const datatype = link
        ? 'https://atomicdata.dev/datatypes/' +
          (link.cardinality === 'many' ? 'resourceArray' : 'atomicURL')
        : term.datatype;
      const id = propertyId(ontology, term.shortname, datatype);
      const field = fields.get(term.shortname);
      properties.push({
        '@id': id,
        [a.isA]: [a.Property],
        [a.parent]: ontology,
        [a.shortname]: term.shortname,
        [a.name]: link?.field ?? field?.name ?? term.shortname,
        [a.description]: term.description,
        [a.datatype]: datatype,
      });
      // Derived links can be absent while the target row is still being synced.
      (row.requires.includes(term.path) && !link ? requires : recommends).push(
        id,
      );
      if (link?.targets.length === 1)
        constraints[id] = { class: classId(link.targets[0].resource) };
      if (
        !link &&
        Array.isArray(field?.schema?.enum) &&
        field.schema.enum.length
      )
        constraints[id] = { enum: field.schema.enum };
    }
    const klass = {
      '@id': classId(resource),
      [a.isA]: [a.Class],
      [a.parent]: ontology,
      [a.shortname]: shortname,
      [a.name]: resource,
      [a.description]: row.description,
      [a.requires]: requires.sort(),
      [a.recommends]: recommends.sort(),
    };
    if (Object.keys(constraints).length) klass[a.constraints] = constraints;
    const definition = {
      '@id': ontology,
      [a.isA]: [a.Ontology],
      [a.shortname]: platform + '-' + shortname,
      [a.name]: platform + ' / ' + resource,
      [a.description]: row.description,
      [a.classes]: [klass['@id']],
      [a.properties]: properties.map(p => p['@id']).sort(),
    };
    // A hash is not an HTTP address. Include all named resources in the
    // JSON-AD response at the Ontology URL, with a direct URL for the Class.
    files.set(path, [definition, klass, ...properties]);
    files.set(platform + '/classes/' + shortname, klass);
    index[resource] = {
      collections: Object.keys(declaration.collections ?? {}).sort(),
      ontology,
      class: klass['@id'],
    };
  }
  return { files, index };
}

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
