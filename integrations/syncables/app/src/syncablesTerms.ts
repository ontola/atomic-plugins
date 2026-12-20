// @wc-ignore-file
/**
 * The Syncables metadata terms this app reads and writes on a collection
 * table and its rows. They have fixed ids under
 * `https://atomicdata.dev/syncables/v1` (Michiel, 15 Dec 2026: published
 * terms only, no drive-local lookup).
 *
 * The definitions are the ones atomic-server #2865 kept in
 * `lib/defaults/vocabularies.json`, limited to the terms this module uses.
 * ontola/atomic-plugins#776 publishes the provider terms but not these yet;
 * how either is served is ontola/atomic-plugins#778. Until then the app ships
 * these definitions itself (`SYNCABLES_TERMS`).
 */
import { SYNCABLES } from './publishedSchema.js';

export const SYNCABLES_PROPERTIES = [
  'syncable-collection-view',
  'syncable-entity-table',
  'syncable-mirror-status',
  'syncable-navigation-intents',
  'syncable-node-kind',
  'syncable-observation',
  'syncable-open-target',
  'syncable-reference-diagnostics',
  'syncable-reference-evidence',
  'syncable-rule-memberships',
  'syncable-source-config',
  'syncable-source-key',
  'syncable-sync-run',
] as const;

export const SYNCABLES_CLASSES = [
  'syncable-observation',
  'syncable-principal',
  'syncable-record',
  'syncable-reference',
  'syncable-sync-run',
] as const;

export type SyncablesProperty = (typeof SYNCABLES_PROPERTIES)[number];
export type SyncablesClass = (typeof SYNCABLES_CLASSES)[number];

/** `SyncAppContext.schema`: shortname -> fixed subject. */
export const syncablesSchema = {
  properties: Object.fromEntries(
    SYNCABLES_PROPERTIES.map(name => [name, `${SYNCABLES}/properties/${name}`]),
  ) as Record<SyncablesProperty, string>,
  classes: Object.fromEntries(
    SYNCABLES_CLASSES.map(name => [name, `${SYNCABLES}/classes/${name}`]),
  ) as Record<SyncablesClass, string>,
};

/** The definitions, as JSON-AD. */
export const SYNCABLES_TERMS: readonly Record<string, unknown>[] = [
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-collection-view',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable collection view',
    'https://atomicdata.dev/properties/shortname': 'syncable-collection-view',
    'https://atomicdata.dev/properties/description':
      'Declarative columns and navigation for saved collection rows.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-entity-table',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Canonical entity collection',
    'https://atomicdata.dev/properties/shortname': 'syncable-entity-table',
    'https://atomicdata.dev/properties/description':
      'Logical collection ownership, retained when a row is moved.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/atomicURL',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-mirror-status',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Mirror status',
    'https://atomicdata.dev/properties/shortname': 'syncable-mirror-status',
    'https://atomicdata.dev/properties/description':
      'Last acknowledged synchronization and pause state.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-navigation-intents',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name':
      'Syncable relationship navigation',
    'https://atomicdata.dev/properties/shortname':
      'syncable-navigation-intents',
    'https://atomicdata.dev/properties/description':
      'Declared relationship selections for native filtered navigation.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/properties/syncable-node-kind',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable node kind',
    'https://atomicdata.dev/properties/shortname': 'syncable-node-kind',
    'https://atomicdata.dev/properties/description':
      'Role of this resource in the discovery hierarchy.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/string',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-observation',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable observation',
    'https://atomicdata.dev/properties/shortname': 'syncable-observation',
    'https://atomicdata.dev/properties/description':
      'Typed field evidence and provenance retained for one rule run and entity.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-open-target',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable open target',
    'https://atomicdata.dev/properties/shortname': 'syncable-open-target',
    'https://atomicdata.dev/properties/description':
      'A saved child table to open from a collection row.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/atomicURL',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-reference-diagnostics',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Linked record diagnostics',
    'https://atomicdata.dev/properties/shortname':
      'syncable-reference-diagnostics',
    'https://atomicdata.dev/properties/description':
      'Unresolved catalog-declared linked fields retained alongside raw provider evidence.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-reference-evidence',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Linked record evidence',
    'https://atomicdata.dev/properties/shortname':
      'syncable-reference-evidence',
    'https://atomicdata.dev/properties/description':
      'Declared source field and supplied record that establish an identity-only reference.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-rule-memberships',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Sync rule memberships',
    'https://atomicdata.dev/properties/shortname': 'syncable-rule-memberships',
    'https://atomicdata.dev/properties/description':
      'Saved filters whose observations include this canonical row.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/resourceArray',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id':
      'https://atomicdata.dev/syncables/v1/properties/syncable-source-config',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable source configuration',
    'https://atomicdata.dev/properties/shortname': 'syncable-source-config',
    'https://atomicdata.dev/properties/description':
      'Non-secret source bindings and selected collection parameters.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/properties/syncable-source-key',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable source identity',
    'https://atomicdata.dev/properties/shortname': 'syncable-source-key',
    'https://atomicdata.dev/properties/description':
      'Canonical proxy/platform/kind/remote binding, independent of Atomic parent.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/string',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/properties/syncable-sync-run',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Property',
    ],
    'https://atomicdata.dev/properties/name': 'Sync rule run',
    'https://atomicdata.dev/properties/shortname': 'syncable-sync-run',
    'https://atomicdata.dev/properties/description':
      'Run generation, completeness and observed entity membership for one saved filter.',
    'https://atomicdata.dev/properties/datatype':
      'https://atomicdata.dev/datatypes/json',
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/classes/syncable-principal',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Class',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable principal',
    'https://atomicdata.dev/properties/shortname': 'syncable-principal',
    'https://atomicdata.dev/properties/description':
      'A catalog-declared authenticated identity or an anonymous public source.',
    'https://atomicdata.dev/properties/requires': [],
    'https://atomicdata.dev/properties/recommends': [
      'https://atomicdata.dev/properties/name',
    ],
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/classes/syncable-record',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Class',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable record',
    'https://atomicdata.dev/properties/shortname': 'syncable-record',
    'https://atomicdata.dev/properties/description':
      'A record mirrored from a selected remote collection.',
    'https://atomicdata.dev/properties/requires': [],
    'https://atomicdata.dev/properties/recommends': [
      'https://atomicdata.dev/properties/name',
    ],
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/classes/syncable-reference',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Class',
    ],
    'https://atomicdata.dev/properties/name': 'Linked record summary',
    'https://atomicdata.dev/properties/shortname': 'syncable-reference',
    'https://atomicdata.dev/properties/description':
      'A catalog-declared linked record whose supplied data may be incomplete.',
    'https://atomicdata.dev/properties/requires': [],
    'https://atomicdata.dev/properties/recommends': [
      'https://atomicdata.dev/properties/name',
      'https://atomicdata.dev/syncables/v1/properties/syncable-source-config',
    ],
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/classes/syncable-observation',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Class',
    ],
    'https://atomicdata.dev/properties/name': 'Syncable observation',
    'https://atomicdata.dev/properties/shortname': 'syncable-observation',
    'https://atomicdata.dev/properties/description':
      'Retained provider evidence from one saved filter and run.',
    'https://atomicdata.dev/properties/requires': [
      'https://atomicdata.dev/syncables/v1/properties/syncable-observation',
    ],
    'https://atomicdata.dev/properties/recommends': [],
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
  {
    '@id': 'https://atomicdata.dev/syncables/v1/classes/syncable-sync-run',
    'https://atomicdata.dev/properties/isA': [
      'https://atomicdata.dev/classes/Class',
    ],
    'https://atomicdata.dev/properties/name': 'Sync rule run',
    'https://atomicdata.dev/properties/shortname': 'syncable-sync-run',
    'https://atomicdata.dev/properties/description':
      'A retained synchronization attempt for one saved filter.',
    'https://atomicdata.dev/properties/requires': [
      'https://atomicdata.dev/syncables/v1/properties/syncable-sync-run',
    ],
    'https://atomicdata.dev/properties/recommends': [],
    'https://atomicdata.dev/properties/parent':
      'https://atomicdata.dev/syncables/v1',
  },
];
