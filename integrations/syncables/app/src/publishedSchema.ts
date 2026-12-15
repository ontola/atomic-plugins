// @wc-ignore-file
/**
 * The published Syncables terms for one platform, derived in the frame from
 * the same OpenAPI document the generator reads
 * (`overlays/scripts/syncables-schema/generate.mjs`, ontola/atomic-plugins#776).
 *
 * Every id is a function of the document: Classes and Ontologies are
 * `https://atomicdata.dev/syncables/v1/<platform>/...`, and Properties are
 * `atomic:prop:` BLAKE3 hashes of ontology, shortname and datatype. So the
 * frame needs neither a bundled copy of the terms nor a fetch of their
 * published files, and cannot disagree with them: `publishedSchema.test.ts`
 * checks this against the generator.
 *
 * Only these published terms are read (Michiel, 15 Dec 2026). Drive-local
 * terms from before the move are not.
 */
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  deriveOntology,
  describeResourceFields,
  ontologyShortname,
  prepareDocument,
} from 'syncables/browser';
import type { SyncableApiSchema } from './hostTypes.js';

export const SYNCABLES = 'https://atomicdata.dev/syncables/v1';

const A = 'https://atomicdata.dev/';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATATYPES = [
  'atomicURL',
  'boolean',
  'date',
  'float',
  'integer',
  'json',
  'markdown',
  'resourceArray',
  'slug',
  'string',
  'timestamp',
  'uri',
].map(d => `${A}datatypes/${d}`);

const p = {
  isA: `${A}properties/isA`,
  parent: `${A}properties/parent`,
  shortname: `${A}properties/shortname`,
  name: `${A}properties/name`,
  description: `${A}properties/description`,
  datatype: `${A}properties/datatype`,
  requires: `${A}properties/requires`,
  recommends: `${A}properties/recommends`,
  constraints: `${A}properties/constraints`,
  classes: `${A}properties/classes`,
  properties: `${A}properties/properties`,
};
const CLASS = `${A}classes/Class`;
const PROPERTY = `${A}classes/Property`;
const ONTOLOGY = `${A}class/ontology`;

type Json = Record<string, unknown>;

/** Same bytes as the generator's and `@tomic/lib`'s `propertyId`. */
export function propertyId(
  ontology: string,
  shortname: string,
  datatype: string,
): string {
  if (!SLUG.test(shortname) || !DATATYPES.includes(datatype))
    throw new Error(`Invalid Property: ${shortname} ${datatype}`);
  const bytes = utf8ToBytes(JSON.stringify({ datatype, ontology, shortname }));
  const hash = blake3(bytes, {
    context: utf8ToBytes('atomic property identity v1'),
  });

  return `atomic:prop:${bytesToHex(hash)}`;
}

interface FieldSchema {
  properties?: Record<string, unknown>;
  allOf?: FieldSchema[];
}

function collectFields(
  schema: FieldSchema | undefined,
  fields = new Map<string, { name: string; schema: { enum?: unknown } }>(),
) {
  for (const [name, field] of Object.entries(schema?.properties ?? {}))
    fields.set(ontologyShortname(name), {
      name,
      schema: field as { enum?: unknown },
    });
  for (const branch of schema?.allOf ?? []) collectFields(branch, fields);

  return fields;
}

interface Declaration {
  schema?: FieldSchema;
  collections?: Record<string, unknown>;
  identity?: { urlTemplate?: string };
}

/** Some resources declare their shape only on the item GET. */
function withItemSchema(doc: Json, declaration: Declaration): Declaration {
  if (declaration.schema || !Object.keys(declaration.collections ?? {}).length)
    return declaration;
  const path = declaration.identity?.urlTemplate;
  const paths = doc.paths as Record<string, Json> | undefined;
  const schema = (
    (
      (
        (paths?.[path ?? '']?.get as Json | undefined)?.responses as
          | Json
          | undefined
      )?.['200'] as Json | undefined
    )?.content as Json | undefined
  )?.['application/json'] as { schema?: FieldSchema } | undefined;
  if (!schema?.schema) throw new Error(`Missing item schema for ${path}`);

  return { ...declaration, schema: schema.schema };
}

export interface PublishedPlatform {
  /** Every term as JSON-AD: per resource its Ontology, Class and Properties. */
  resources: Json[];
  /** Resource name -> its published Class, Ontology and collections. */
  index: Record<
    string,
    { collections: string[]; ontology: string; class: string }
  >;
  schema: SyncableApiSchema;
}

/**
 * The published terms of `platform`, from its catalog document after the
 * overlays the catalog lists for it.
 */
export function publishedPlatform(
  platform: string,
  document: Json,
): PublishedPlatform {
  if (!SLUG.test(platform)) throw new Error(`Invalid platform ${platform}`);
  const resources: Json[] = [];
  const index: PublishedPlatform['index'] = {};
  const schema: SyncableApiSchema = {
    published: true,
    classes: {},
    properties: {},
    resourceProperties: {},
    requiredProperties: {},
    requiredFields: {},
  };
  const declared = (document.components as Json | undefined)?.crudResources as
    | Json
    | undefined;
  if (!declared || !Object.keys(declared).length)
    return { resources, index, schema };

  const doc = prepareDocument(
    document as unknown as Parameters<typeof prepareDocument>[0],
  ) as unknown as Json & {
    components: { crudResources: Record<string, Declaration> };
  };
  const namespace = `${SYNCABLES}/${platform}`;
  const classId = (resource: string) =>
    `${namespace}/classes/${ontologyShortname(resource)}`;

  for (const resource of Object.keys(doc.components.crudResources).sort()) {
    const declaration = withItemSchema(
      doc,
      doc.components.crudResources[resource],
    );
    const shortname = ontologyShortname(resource);
    if (shortname === 'classes')
      throw new Error(`Reserved resource name ${platform}/${shortname}`);
    const ontology = `${namespace}/${shortname}`;
    const { terms } = deriveOntology({
      ...doc,
      components: {
        ...doc.components,
        crudResources: { [resource]: declaration },
      },
    } as unknown as Parameters<typeof deriveOntology>[0]);
    const row = terms.find(t => t.kind === 'class') as unknown as {
      requires: string[];
      description: string;
    };
    const fields = collectFields(declaration.schema);
    const links = new Map(
      describeResourceFields(
        doc as unknown as Parameters<typeof describeResourceFields>[0],
        resource,
      ).map(link => [link.property, link]),
    );
    const requires: string[] = [];
    const recommends: string[] = [];
    const required: string[] = [];
    const properties: Json[] = [];
    const bindings: Record<string, string> = {};
    const constraints: Record<string, unknown> = {};

    for (const term of terms) {
      if (term.kind !== 'property') continue;
      const link = links.get(term.shortname);
      const datatype = link
        ? `${A}datatypes/${link.cardinality === 'many' ? 'resourceArray' : 'atomicURL'}`
        : (term as unknown as { datatype: string }).datatype;
      const id = propertyId(ontology, term.shortname, datatype);
      const field = fields.get(term.shortname);
      properties.push({
        '@id': id,
        [p.isA]: [PROPERTY],
        [p.parent]: ontology,
        [p.shortname]: term.shortname,
        [p.name]: link?.field ?? field?.name ?? term.shortname,
        [p.description]: (term as unknown as { description: string })
          .description,
        [p.datatype]: datatype,
      });
      bindings[term.shortname] = id;
      const path = (term as unknown as { path: string }).path;

      // Derived links can be absent while the target row is still syncing.
      if (row.requires.includes(path)) {
        required.push(term.shortname);
        (link ? recommends : requires).push(id);
      } else {
        recommends.push(id);
      }

      if (link?.targets.length === 1)
        constraints[id] = { class: classId(link.targets[0].resource) };
      if (
        !link &&
        Array.isArray(field?.schema?.enum) &&
        field.schema.enum.length
      )
        constraints[id] = { enum: field.schema.enum };
    }

    const klass: Json = {
      '@id': classId(resource),
      [p.isA]: [CLASS],
      [p.parent]: ontology,
      [p.shortname]: shortname,
      [p.name]: resource,
      [p.description]: row.description,
      [p.requires]: requires.sort(),
      [p.recommends]: recommends.sort(),
    };
    if (Object.keys(constraints).length) klass[p.constraints] = constraints;
    resources.push(
      {
        '@id': ontology,
        [p.isA]: [ONTOLOGY],
        [p.shortname]: `${platform}-${shortname}`,
        [p.name]: `${platform} / ${resource}`,
        [p.description]: row.description,
        [p.classes]: [klass['@id']],
        [p.properties]: properties.map(t => t['@id'] as string).sort(),
      },
      klass,
      ...properties,
    );
    index[resource] = {
      collections: Object.keys(declaration.collections ?? {}).sort(),
      ontology,
      class: klass['@id'] as string,
    };
    schema.classes[shortname] = klass['@id'] as string;
    schema.resourceProperties![resource] = bindings;
    schema.requiredFields![resource] = required;
    schema.requiredProperties![resource] = requires.slice();
  }

  return { resources, index, schema };
}
