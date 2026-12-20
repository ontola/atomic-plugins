// @wc-ignore-file
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { propertyId, publishedPlatform } from './publishedSchema.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const json = (path: string) =>
  JSON.parse(readFileSync(join(repo, path), 'utf8')) as unknown;

/** Every published file of a platform, by path under ontology/syncables/v1. */
function publishedFiles(platform: string): Map<string, unknown> {
  const files = new Map<string, unknown>();

  const walk = (dir: string) => {
    for (const name of readdirSync(join(repo, dir))) {
      const path = join(dir, name);
      if (statSync(join(repo, path)).isDirectory()) walk(path);
      else files.set(path, json(path));
    }
  };

  walk(`ontology/syncables/v1/${platform}`);

  return files;
}

describe('publishedPlatform', () => {
  it('derives exactly the terms #776 published for Pets', () => {
    // syncables-derive.mjs is the generator's own code; this checks the bundled copies
    // of BLAKE3 and syncables/browser give the same bytes.
    const document = json('overlays/pets-demo/1.0.0/openapi.json') as Record<
      string,
      unknown
    >;
    const { resources, index } = publishedPlatform('pets', document);
    const files = publishedFiles('pets');
    const byId = new Map(
      resources.map(resource => [resource['@id'] as string, resource]),
    );

    expect(files.size).toBeGreaterThan(0);

    for (const [path, value] of files) {
      if (path.includes('/classes/')) {
        const klass = value as { '@id': string };
        expect(byId.get(klass['@id']), path).toEqual(klass);
      } else {
        const [ontology, ...rest] = value as { '@id': string }[];
        expect(byId.get(ontology['@id']), path).toEqual(ontology);
        for (const term of rest) expect(byId.get(term['@id'])).toEqual(term);
      }
    }

    const published = json('ontology/syncables/v1/index.json') as Record<
      string,
      unknown
    >;
    expect(index).toEqual(published.pets);
  });

  it('names the class and the property ids of each resource', () => {
    const document = json('overlays/pets-demo/1.0.0/openapi.json') as Record<
      string,
      unknown
    >;
    const { schema, index } = publishedPlatform('pets', document);
    const [resource] = Object.keys(index);

    expect(schema.published).toBe(true);
    expect(Object.values(schema.classes)).toContain(index[resource].class);
    for (const id of Object.values(schema.resourceProperties![resource]))
      expect(id).toMatch(/^atomic:prop:[0-9a-f]{64}$/);
  });

  it('hashes property ids the way @tomic/lib does', () => {
    expect(
      propertyId(
        'https://atomicdata.dev/syncables/v1/pets/pet',
        'name',
        'https://atomicdata.dev/datatypes/string',
      ),
    ).toMatch(/^atomic:prop:[0-9a-f]{64}$/);
    expect(() =>
      propertyId('o', 'Not A Slug', 'https://atomicdata.dev/datatypes/string'),
    ).toThrow('Invalid Property');
  });

  it('returns nothing for a document without resources', () => {
    expect(publishedPlatform('box', {}).resources).toEqual([]);
  });
});
