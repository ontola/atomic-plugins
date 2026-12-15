// @wc-ignore-file
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { prepareSyncContext, type ContextStore } from './context.js';
import { entityTableKey } from './builtinSyncIdentity.js';
import { publishedPlatform } from './publishedSchema.js';
import { syncablesSchema } from './syncablesTerms.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../../overlays/pets-demo/1.0.0/openapi.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;
const P = syncablesSchema.properties;
const TABLE = 'did:ad:table';
const origin = 'https://proxy.example';
const scope = {
  proxyOrigin: origin,
  platform: 'pets',
  principal: { kind: 'public' as const },
};

function storeWith(
  props: Record<string, unknown>,
  catalog: ContextStore['proxy'] = {
    document: vi.fn(async () => ({ text: JSON.stringify(document) })),
  },
): ContextStore {
  return {
    getData: async () => ({ table: TABLE }),
    getResource: async subject => ({
      subject,
      get: (property: string) => props[property],
    }),
    proxy: catalog,
  };
}

const bound = {
  [P['syncable-source-config']]: {
    version: 3,
    kind: 'collection',
    ...scope,
    resource: 'pet',
  },
  [P['syncable-source-key']]: entityTableKey({ ...scope, resource: 'pet' }),
};

describe('prepareSyncContext', () => {
  it('reads a collection table bound with the published terms', async () => {
    const store = storeWith(bound);
    const context = await prepareSyncContext(store);

    expect(store.proxy!.document).toHaveBeenCalledWith({ platform: 'pets' });
    expect(context).toMatchObject({
      subject: TABLE,
      kind: 'collection',
      platform: 'pets',
      proxyOrigin: origin,
      resource: 'pet',
      mode: 'public',
      proxyTransport: 'host',
      collectionsNeedPreparation: false,
    });
    expect(context.schema.properties['syncable-source-key']).toBe(
      'https://atomicdata.dev/syncables/v1/properties/syncable-source-key',
    );
    expect(context.apiSchema).toEqual(
      publishedPlatform('pets', document).schema,
    );
  });

  it('refuses a table without a binding on the published terms', async () => {
    await expect(prepareSyncContext(storeWith({}))).rejects.toThrow(
      'no Syncables source binding',
    );
  });

  it('refuses a configuration that does not match its key', async () => {
    const store = storeWith({
      ...bound,
      [P['syncable-source-config']]: {
        ...(bound[P['syncable-source-config']] as object),
        resource: 'other',
      },
    });
    await expect(prepareSyncContext(store)).rejects.toThrow(
      'does not match its source identity',
    );
  });

  it('says so when the host cannot hand over a catalog document', async () => {
    await expect(prepareSyncContext(storeWith(bound, {}))).rejects.toThrow(
      'cannot give apps an integration catalog document',
    );
  });

  it('reads a YAML document and its query selection', async () => {
    const yamlText = yaml.dump(document);
    const store = storeWith(bound, {
      document: async () => ({
        text: yamlText,
        selection: '{"paths":["/pets"]}',
      }),
    });
    const context = await prepareSyncContext(store);

    expect(context.document).toMatchObject({
      servers: document.servers,
    });
    expect(context.querySelection).toEqual({ paths: ['/pets'] });
  });

  it('ignores a query selection that is not JSON', async () => {
    const store = storeWith(bound, {
      document: async () => ({
        text: JSON.stringify(document),
        selection: '{broken',
      }),
    });

    expect((await prepareSyncContext(store)).querySelection).toBeUndefined();
  });

  it('refuses a catalog answer that is no OpenAPI document', async () => {
    const store = storeWith(bound, {
      document: async () => ({ text: 'paths: {}' }),
    });
    await expect(prepareSyncContext(store)).rejects.toThrow(
      'no OpenAPI document',
    );
    const broken = storeWith(bound, {
      document: async () => ({ text: 'paths: [' }),
    });
    await expect(prepareSyncContext(broken)).rejects.toThrow(
      'no OpenAPI document',
    );
  });
});
