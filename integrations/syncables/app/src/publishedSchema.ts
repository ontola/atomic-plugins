// @wc-ignore-file
/**
 * The published Syncables terms for one platform, derived in the frame from
 * the same OpenAPI document the generator reads, with the generator's own
 * code: `ontology-kit/syncables-derive.mjs` (#776). It takes its
 * BLAKE3 and `syncables/browser` functions as arguments, so the frame passes
 * the ones it bundles and cannot disagree with the published files.
 *
 * Classes and Ontologies are `https://atomicdata.dev/syncables/v1/<platform>/...`,
 * and Properties are `atomic:prop:` BLAKE3 hashes of ontology, shortname and
 * datatype. Only these published terms are read (Michiel, 15 Dec 2026).
 */
import { blake3 } from '@noble/hashes/blake3.js';
import {
  deriveOntology,
  describeResourceFields,
  ontologyShortname,
  prepareDocument,
} from 'syncables/browser';
import {
  createDerivation,
  SYNCABLES,
} from '../../../../ontology-kit/syncables-derive.mjs';
import type { SyncableApiSchema } from './hostTypes.js';

export { SYNCABLES };

const derivation = createDerivation({
  blake3,
  syncables: {
    prepareDocument: prepareDocument as never,
    deriveOntology: deriveOntology as never,
    describeResourceFields: describeResourceFields as never,
    ontologyShortname,
  },
});

/** Same bytes as the generator's and `@tomic/lib`'s `propertyId`. */
export const propertyId = derivation.propertyId;

type Json = Record<string, unknown>;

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
  const { files, index, schema } = derivation.platformFiles(platform, document);
  const resources: Json[] = [];

  for (const [path, value] of files)
    if (!path.includes('/classes/')) resources.push(...(value as Json[]));

  return { resources, index, schema };
}
