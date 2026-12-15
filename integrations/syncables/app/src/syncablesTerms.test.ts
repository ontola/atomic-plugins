// @wc-ignore-file
import { describe, expect, it } from 'vitest';
import {
  SYNCABLES_TERMS,
  syncablesSchema,
} from './syncablesTerms.js';

describe('Syncables metadata terms', () => {
  it('defines every term the schema names, under atomicdata.dev', () => {
    const ids = SYNCABLES_TERMS.map(term => term['@id']);
    for (const id of [
      ...Object.values(syncablesSchema.properties),
      ...Object.values(syncablesSchema.classes),
    ]) {
      expect(id).toMatch(/^https:\/\/atomicdata\.dev\/syncables\/v1\//);
      expect(ids).toContain(id);
    }
    expect(ids).toHaveLength(
      Object.keys(syncablesSchema.properties).length +
        Object.keys(syncablesSchema.classes).length,
    );
  });
});
