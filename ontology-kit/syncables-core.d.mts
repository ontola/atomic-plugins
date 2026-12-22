export const CORE_PROPERTIES: Readonly<
  Record<
    string,
    { owner: string; name: string; description: string; datatype: string }
  >
>;
export const CORE_CLASSES: Readonly<
  Record<
    string,
    {
      name: string;
      description: string;
      requires: string[];
      recommends: string[];
    }
  >
>;
export function coreClassId(shortname: string, base?: string): string;
export function corePropertyId(shortname: string, base?: string): string;
export function coreFiles(base?: string): {
  files: Map<string, unknown>;
  index: Record<
    string,
    { collections: string[]; ontology: string; class: string }
  >;
};
