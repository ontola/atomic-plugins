// @wc-ignore-file
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { syncablesSchema } from './syncablesTerms.js';

const published = (path: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(`../../../../ontology/syncables/v1/${path}`, import.meta.url),
      ),
      'utf8',
    ),
  ) as { '@id': string };

describe('Syncables core terms', () => {
  it('names only terms the generator published, under atomicdata.dev', () => {
    const base = 'https://atomicdata.dev/syncables/v1/';

    for (const id of [
      ...Object.values(syncablesSchema.properties),
      ...Object.values(syncablesSchema.classes),
    ]) {
      expect(id.startsWith(base)).toBe(true);
      expect(published(id.slice(base.length))['@id']).toBe(id);
    }
  });

  it('uses the ids of the shared contract', () => {
    expect(syncablesSchema.classes.platform).toBe(
      'https://atomicdata.dev/syncables/v1/classes/platform',
    );
    // atomic-server#3074's Connect names a Platform by its `shortname`.
    expect(
      (syncablesSchema.properties as Record<string, string>)['platform-id'],
    ).toBeUndefined();
  });
});
