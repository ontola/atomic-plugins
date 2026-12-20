export const SYNCABLES: 'https://atomicdata.dev/syncables/v1';
export const atomic: Readonly<Record<string, string>>;
export const DATATYPES: readonly string[];
export const RESERVED_PLATFORMS: readonly string[];

type Json = Record<string, unknown>;

export interface PlatformSchema {
  published: true;
  classes: Record<string, string>;
  properties: Record<string, string>;
  resourceProperties: Record<string, Record<string, string>>;
  requiredProperties: Record<string, string[]>;
  requiredFields: Record<string, string[]>;
}

export interface PlatformTerms {
  /** Path under ontology/syncables/v1 -> JSON-AD. */
  files: Map<string, Json | Json[]>;
  index: Record<
    string,
    { collections: string[]; ontology: string; class: string }
  >;
  schema: PlatformSchema;
}

export function createDerivation(deps: {
  blake3: (bytes: Uint8Array, options: { context: Uint8Array }) => Uint8Array;
  syncables: {
    prepareDocument: (document: never) => unknown;
    deriveOntology: (document: never) => unknown;
    describeResourceFields: (document: never, resource: string) => unknown;
    ontologyShortname: (name: string) => string;
  };
}): {
  propertyId(ontology: string, shortname: string, datatype: string): string;
  platformFiles(
    platform: string,
    document: unknown,
    base?: string,
  ): PlatformTerms;
};
