// @wc-ignore-file
/**
 * The Syncables core terms this app reads and writes: the Platform,
 * Principal and Collection classes, and the metadata kept on a collection
 * table and its rows. A Platform's service id is its `shortname`
 * (`SHORTNAME`), an Atomic term. They are defined once, in
 * `ontology-kit/syncables-core.mjs`, which the #776 generator
 * publishes under `ontology/syncables/v1/core/`, `classes/` and
 * `properties/`. Their ids are fixed URLs under
 * `https://atomicdata.dev/syncables/v1` (Michiel, 15 Dec 2026: published
 * terms only, no drive-local lookup).
 */
import {
  CORE_CLASSES,
  CORE_PROPERTIES,
  coreClassId,
  corePropertyId,
} from '../../../../ontology-kit/syncables-core.mjs';

/** Where a Platform keeps the proxy's service id (atomic-server#3074). */
export const SHORTNAME = 'https://atomicdata.dev/properties/shortname';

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
  'platform',
  'principal',
  'collection',
  'syncable-observation',
  'syncable-record',
  'syncable-reference',
  'syncable-sync-run',
] as const;

export type SyncablesProperty = (typeof SYNCABLES_PROPERTIES)[number];
export type SyncablesClass = (typeof SYNCABLES_CLASSES)[number];

for (const name of SYNCABLES_PROPERTIES)
  if (!CORE_PROPERTIES[name]) throw new Error(`Undefined core term ${name}`);
for (const name of SYNCABLES_CLASSES)
  if (!CORE_CLASSES[name]) throw new Error(`Undefined core class ${name}`);

/** `SyncAppContext.schema`: shortname -> fixed subject. */
export const syncablesSchema = {
  properties: Object.fromEntries(
    SYNCABLES_PROPERTIES.map(name => [name, corePropertyId(name)]),
  ) as Record<SyncablesProperty, string>,
  classes: Object.fromEntries(
    SYNCABLES_CLASSES.map(name => [name, coreClassId(name)]),
  ) as Record<SyncablesClass, string>,
};
