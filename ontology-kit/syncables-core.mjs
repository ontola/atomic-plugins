// The Syncables terms that no provider document defines: the Platform,
// Principal and Collection a drive sets up, and the metadata
// the Syncables plugin keeps on them. One source for the generator
// (ontology/syncables/v1/core/...) and the plugin's frame
// (integrations/syncables/app/src/syncablesTerms.ts). No imports.
//
// Ids are plain URLs, unlike the provider Properties' `atomic:prop:` hashes:
// atomic-server's Connect button writes `classes/platform` by name, with the
// proxy's service id as its `shortname` (ontola/atomic-server#3074).
//
// Each core Class has an Ontology `<ns>/core/<class>` holding the Class and
// the Properties it owns: the shape of a provider resource's Ontology. They
// are listed in `core/index.json`, shaped like one platform's entry of
// `index.json`. `index.json` itself is published and immutable, so the core
// terms cannot be added to it; atomic-server's
// refresh-syncables-vocabulary.mjs reads `core/index.json` as the platform
// `core`.

import { atomic, SYNCABLES } from './syncables-derive.mjs';

const A = 'https://atomicdata.dev/';
const json = A + 'datatypes/json';
const string = A + 'datatypes/string';
const url = A + 'datatypes/atomicURL';
const name = A + 'properties/name';
/** Atomic's own Properties a core Class may name: `name`, `shortname`, `description`. */
const ATOMIC_TERMS = {
  name,
  shortname: A + 'properties/shortname',
  description: A + 'properties/description',
};

/** Shortname -> definition. `owner` is the Class whose Ontology holds it. */
export const CORE_PROPERTIES = {
  'syncable-source-key': {
    owner: 'principal',
    name: 'Syncable source identity',
    description:
      'Canonical proxy/platform/kind/remote binding, independent of Atomic parent.',
    datatype: string,
  },
  'syncable-source-config': {
    owner: 'principal',
    name: 'Syncable source configuration',
    description:
      'Non-secret source bindings and selected collection parameters.',
    datatype: json,
  },
  'syncable-node-kind': {
    owner: 'principal',
    name: 'Syncable node kind',
    description: 'Role of this resource in the discovery hierarchy.',
    datatype: string,
  },
  'syncable-collection-view': {
    owner: 'collection',
    name: 'Syncable collection view',
    description:
      'Declarative columns and navigation for saved collection rows.',
    datatype: json,
  },
  'syncable-mirror-status': {
    owner: 'collection',
    name: 'Mirror status',
    description: 'Last acknowledged synchronization and pause state.',
    datatype: json,
  },
  'syncable-navigation-intents': {
    owner: 'collection',
    name: 'Syncable relationship navigation',
    description:
      'Declared relationship selections for native filtered navigation.',
    datatype: json,
  },
  'syncable-open-target': {
    owner: 'collection',
    name: 'Syncable open target',
    description: 'A saved child table to open from a collection row.',
    datatype: url,
  },
  'syncable-entity-table': {
    owner: 'syncable-record',
    name: 'Canonical entity collection',
    description: 'Logical collection ownership, retained when a row is moved.',
    datatype: url,
  },
  'syncable-rule-memberships': {
    owner: 'syncable-record',
    name: 'Sync rule memberships',
    description: 'Saved filters whose observations include this canonical row.',
    datatype: A + 'datatypes/resourceArray',
  },
  'syncable-reference-evidence': {
    owner: 'syncable-record',
    name: 'Linked record evidence',
    description:
      'Declared source field and supplied record that establish an identity-only reference.',
    datatype: json,
  },
  'syncable-reference-diagnostics': {
    owner: 'syncable-record',
    name: 'Linked record diagnostics',
    description:
      'Unresolved catalog-declared linked fields retained alongside raw provider evidence.',
    datatype: json,
  },
  'syncable-observation': {
    owner: 'syncable-observation',
    name: 'Syncable observation',
    description:
      'Typed field evidence and provenance retained for one rule run and entity.',
    datatype: json,
  },
  'syncable-sync-run': {
    owner: 'syncable-sync-run',
    name: 'Sync rule run',
    description:
      'Run generation, completeness and observed entity membership for one saved filter.',
    datatype: json,
  },
};

const source = [
  'syncable-source-key',
  'syncable-source-config',
  'syncable-node-kind',
];

/** Shortname -> definition. `requires`/`recommends` name core Properties, or `name`, `shortname` or `description`. */
export const CORE_CLASSES = {
  platform: {
    name: 'Platform',
    description:
      'A service of the integration proxy, set up in a drive. Its `shortname` is the id the proxy gives the service in its /catalog/apps list, for example `github`. Its accounts are Principals under it.',
    requires: ['shortname'],
    recommends: ['name', 'description'],
  },
  principal: {
    name: 'Principal',
    description:
      'An account of a Platform, or its anonymous public reader. Its Collections are tables under it.',
    requires: [],
    recommends: ['name', ...source],
  },
  collection: {
    name: 'Collection',
    description:
      'A table that syncs one resource type of a Principal from its Platform.',
    requires: [],
    recommends: [
      'name',
      ...source,
      'syncable-collection-view',
      'syncable-mirror-status',
      'syncable-navigation-intents',
      'syncable-open-target',
    ],
  },
  'syncable-record': {
    name: 'Syncable record',
    description: 'A record mirrored from a selected remote collection.',
    requires: [],
    recommends: [
      'name',
      ...source,
      'syncable-entity-table',
      'syncable-rule-memberships',
      'syncable-reference-evidence',
      'syncable-reference-diagnostics',
    ],
  },
  'syncable-reference': {
    name: 'Linked record summary',
    description:
      'A catalog-declared linked record whose supplied data may be incomplete.',
    requires: [],
    recommends: ['name', 'syncable-source-config'],
  },
  'syncable-observation': {
    name: 'Syncable observation',
    description: 'Retained provider evidence from one saved filter and run.',
    requires: ['syncable-observation'],
    recommends: [],
  },
  'syncable-sync-run': {
    name: 'Sync rule run',
    description: 'A retained synchronization attempt for one saved filter.',
    requires: ['syncable-sync-run'],
    recommends: [],
  },
};

export const coreClassId = (shortname, base = SYNCABLES) =>
  base + '/classes/' + shortname;
export const corePropertyId = (shortname, base = SYNCABLES) =>
  base + '/properties/' + shortname;

/** The core files (path -> JSON) and the `core` index entry. */
export function coreFiles(base = SYNCABLES) {
  const files = new Map();
  const index = Object.create(null);
  const ref = term =>
    ATOMIC_TERMS[term]
      ? ATOMIC_TERMS[term]
      : CORE_PROPERTIES[term]
        ? corePropertyId(term, base)
        : (() => {
            throw new Error('Unknown core term ' + term);
          })();
  for (const [owner, property] of Object.entries(CORE_PROPERTIES))
    if (!CORE_CLASSES[property.owner])
      throw new Error('Unknown owner of ' + owner);

  for (const [shortname, definition] of Object.entries(CORE_CLASSES)) {
    const ontology = base + '/core/' + shortname;
    const properties = Object.entries(CORE_PROPERTIES)
      .filter(([, property]) => property.owner === shortname)
      .map(([id, property]) => ({
        '@id': corePropertyId(id, base),
        [atomic.isA]: [atomic.Property],
        [atomic.parent]: ontology,
        [atomic.shortname]: id,
        [atomic.name]: property.name,
        [atomic.description]: property.description,
        [atomic.datatype]: property.datatype,
      }))
      .sort((a, b) => a['@id'].localeCompare(b['@id']));
    const klass = {
      '@id': coreClassId(shortname, base),
      [atomic.isA]: [atomic.Class],
      [atomic.parent]: ontology,
      [atomic.shortname]: shortname,
      [atomic.name]: definition.name,
      [atomic.description]: definition.description,
      [atomic.requires]: definition.requires.map(ref).sort(),
      [atomic.recommends]: definition.recommends.map(ref).sort(),
    };
    files.set('core/' + shortname, [
      {
        '@id': ontology,
        [atomic.isA]: [atomic.Ontology],
        [atomic.shortname]: 'core-' + shortname,
        [atomic.name]: 'Syncables / ' + definition.name,
        [atomic.description]: definition.description,
        [atomic.classes]: [klass['@id']],
        [atomic.properties]: properties.map(p => p['@id']),
      },
      klass,
      ...properties,
    ]);
    files.set('classes/' + shortname, klass);
    for (const property of properties)
      files.set('properties/' + property[atomic.shortname], property);
    index[definition.name] = {
      collections: [],
      ontology,
      class: klass['@id'],
    };
  }

  files.set('core/index.json', index);

  return { files, index };
}
