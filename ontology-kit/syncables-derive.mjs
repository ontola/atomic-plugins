// The Syncables term derivation, shared by the generator (generate.mjs, which
// writes ontology/syncables/v1) and the Syncables plugin's frame
// (integrations/syncables/app/src/publishedSchema.ts), so the two cannot
// drift. No imports: the caller passes BLAKE3 and the four `syncables/browser`
// functions, so this file bundles for a browser and runs in Node alike.

const A = 'https://atomicdata.dev/';

export const SYNCABLES = A + 'syncables/v1';

export const atomic = {
  isA: A + 'properties/isA',
  parent: A + 'properties/parent',
  shortname: A + 'properties/shortname',
  name: A + 'properties/name',
  description: A + 'properties/description',
  datatype: A + 'properties/datatype',
  requires: A + 'properties/requires',
  recommends: A + 'properties/recommends',
  constraints: A + 'properties/constraints',
  classes: A + 'properties/classes',
  properties: A + 'properties/properties',
  Class: A + 'classes/Class',
  Property: A + 'classes/Property',
  Ontology: A + 'class/ontology',
};

/** The datatypes AtomicServer knows, as ontology-kit/ontology.mjs lists them. */
export const DATATYPES = [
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
].map(d => A + 'datatypes/' + d);

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Top-level folders of the namespace that are not platforms. */
export const RESERVED_PLATFORMS = ['classes', 'core', 'properties'];

const utf8 = text => new TextEncoder().encode(text);
const hex = bytes =>
  Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function collectFields(ontologyShortname, schema, fields = new Map()) {
  for (const [name, field] of Object.entries(schema?.properties ?? {}))
    fields.set(ontologyShortname(name), { name, schema: field });
  for (const branch of schema?.allOf ?? [])
    collectFields(ontologyShortname, branch, fields);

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

/**
 * `blake3` is `@noble/hashes/blake3.js`'s; `syncables` holds
 * `prepareDocument`, `deriveOntology`, `describeResourceFields` and
 * `ontologyShortname` from `syncables/browser`.
 */
export function createDerivation({ blake3, syncables }) {
  const {
    prepareDocument,
    deriveOntology,
    describeResourceFields,
    ontologyShortname,
  } = syncables;

  // Same three strings in JCS key order as @tomic/lib's propertyId.
  function propertyId(ontology, shortname, datatype) {
    if (!slug.test(shortname) || !DATATYPES.includes(datatype))
      throw new Error('Invalid Property: ' + shortname + ' ' + datatype);
    const bytes = utf8(JSON.stringify({ datatype, ontology, shortname }));

    return (
      'atomic:prop:' +
      hex(blake3(bytes, { context: utf8('atomic property identity v1') }))
    );
  }

  /**
   * The published files of one platform (path under ontology/syncables/v1 ->
   * JSON), its index entry, and `schema`: the same terms as the frame binds
   * them (resource -> field shortname -> Property id). `schema` is not
   * written anywhere.
   */
  function platformFiles(platform, document, base = SYNCABLES) {
    if (!slug.test(platform) || RESERVED_PLATFORMS.includes(platform))
      throw new Error('Invalid platform ' + platform);
    const files = new Map();
    const index = Object.create(null);
    const schema = {
      published: true,
      classes: {},
      properties: {},
      resourceProperties: {},
      requiredProperties: {},
      requiredFields: {},
    };
    if (!Object.keys(document.components?.crudResources ?? {}).length)
      return { files, index, schema };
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
      const fields = collectFields(ontologyShortname, declaration.schema);
      const links = new Map(
        describeResourceFields(doc, resource).map(l => [l.property, l]),
      );
      const requires = [],
        recommends = [],
        properties = [],
        required = [];
      const bindings = {};
      const constraints = {};

      for (const term of terms.filter(t => t.kind === 'property')) {
        const link = links.get(term.shortname);
        const datatype = link
          ? A +
            'datatypes/' +
            (link.cardinality === 'many' ? 'resourceArray' : 'atomicURL')
          : term.datatype;
        const id = propertyId(ontology, term.shortname, datatype);
        const field = fields.get(term.shortname);
        properties.push({
          '@id': id,
          [atomic.isA]: [atomic.Property],
          [atomic.parent]: ontology,
          [atomic.shortname]: term.shortname,
          [atomic.name]: link?.field ?? field?.name ?? term.shortname,
          [atomic.description]: term.description,
          [atomic.datatype]: datatype,
        });
        bindings[term.shortname] = id;
        if (row.requires.includes(term.path)) required.push(term.shortname);
        // Derived links can be absent while the target row is still being synced.
        (row.requires.includes(term.path) && !link
          ? requires
          : recommends
        ).push(id);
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
        [atomic.isA]: [atomic.Class],
        [atomic.parent]: ontology,
        [atomic.shortname]: shortname,
        [atomic.name]: resource,
        [atomic.description]: row.description,
        [atomic.requires]: requires.sort(),
        [atomic.recommends]: recommends.sort(),
      };
      if (Object.keys(constraints).length)
        klass[atomic.constraints] = constraints;
      const definition = {
        '@id': ontology,
        [atomic.isA]: [atomic.Ontology],
        [atomic.shortname]: platform + '-' + shortname,
        [atomic.name]: platform + ' / ' + resource,
        [atomic.description]: row.description,
        [atomic.classes]: [klass['@id']],
        [atomic.properties]: properties.map(p => p['@id']).sort(),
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
      schema.classes[shortname] = klass['@id'];
      schema.resourceProperties[resource] = bindings;
      schema.requiredFields[resource] = required;
      schema.requiredProperties[resource] = requires.slice();
    }

    return { files, index, schema };
  }

  return { propertyId, platformFiles };
}
