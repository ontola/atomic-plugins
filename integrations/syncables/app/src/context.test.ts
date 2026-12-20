// @wc-ignore-file
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import {
  preparePlatformContext,
  preparePrincipalContext,
  prepareSyncContext,
  type ContextStore,
} from './context.js';
import { readSelectionKey, type ReadSelection } from 'syncables/browser';
import { entityTableKey, ruleSourceKey } from './builtinSyncIdentity.js';
import { sourceKey } from './sourceKey.js';
import { publishedPlatform } from './publishedSchema.js';
import { syncablesSchema } from './syncablesTerms.js';

const document = JSON.parse(
  readFileSync(
    new URL(
      '../../../../overlays/pets-demo/1.0.0/openapi.json',
      import.meta.url,
    ),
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

  it('reads a principal table the app made under itself', async () => {
    const context = await prepareSyncContext(
      storeWith({
        [P['syncable-source-config']]: { version: 2, ...scope },
        [P['syncable-source-key']]: sourceKey({ ...scope, kind: 'principal' }),
      }),
    );

    expect(context).toMatchObject({
      subject: TABLE,
      kind: 'principal',
      principal: { kind: 'public' },
      mode: 'public',
    });
  });

  it('picks the only saved filter, or the one asked for', async () => {
    const tableKey = bound[P['syncable-source-key']] as string;
    const definition = {
      version: 1,
      resource: 'pet',
      source: {
        kind: 'bound',
        bound: {
          collection: 'pets',
          resource: 'pet',
          path: '/pets',
          method: 'GET',
          pathParams: {},
          query: {},
          body: {},
        },
      },
    } as ReadSelection;
    const ruleKey = readSelectionKey(definition);
    const viewKey = ruleSourceKey(tableKey, ruleKey);
    const rule = (name: string) => ({
      'https://atomicdata.dev/properties/parent': TABLE,
      'https://atomicdata.dev/properties/isA': [
        'https://atomicdata.dev/classes/View',
      ],
      'https://atomicdata.dev/properties/name': name,
      'https://atomicdata.dev/properties/localId':
        'syncables:node:' + encodeURIComponent(viewKey),
      [P['syncable-source-config']]: {
        version: 3,
        kind: 'rule',
        resource: 'pet',
        definition,
        ruleKey,
      },
      [P['syncable-source-key']]: viewKey,
    });
    const records: Record<string, Record<string, unknown>> = {
      [TABLE]: {
        ...bound,
        'https://atomicdata.dev/properties/table-views': ['did:ad:r1'],
      },
      'did:ad:r1': rule('First'),
      'did:ad:r2': rule('Second'),
    };
    const store: ContextStore = {
      getData: async () => ({ table: TABLE }),
      getResource: async subject => ({
        subject,
        get: (property: string) => records[subject]?.[property],
      }),
      query: async () => [],
      proxy: { document: async () => ({ text: JSON.stringify(document) }) },
    };

    const one = await prepareSyncContext(store);
    expect(one.rule).toMatchObject({ subject: 'did:ad:r1', key: ruleKey });
    expect(one.savedFilters).toEqual([{ subject: 'did:ad:r1', name: 'First' }]);

    records[TABLE]['https://atomicdata.dev/properties/table-views'] = [
      'did:ad:r1',
      'did:ad:r2',
    ];
    expect((await prepareSyncContext(store)).rule).toBeUndefined();
    expect(
      (await prepareSyncContext(store, { rule: 'did:ad:r2' })).rule?.subject,
    ).toBe('did:ad:r2');
    // A preference for a filter that is gone is ignored.
    expect(
      (await prepareSyncContext(store, { rule: 'did:ad:gone' })).rule,
    ).toBeUndefined();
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

describe('preparePlatformContext', () => {
  const PLATFORM = 'did:ad:platform';
  const platformStore = (props: Record<string, unknown>): ContextStore => ({
    getData: async () => ({ resource: PLATFORM }),
    getApp: async () => 'did:ad:installation',
    getResource: async subject => ({
      subject,
      get: (property: string) =>
        subject === PLATFORM ? props[property] : undefined,
    }),
    query: async () => [],
    proxy: {
      document: async () => ({ text: JSON.stringify(document) }),
      platforms: async () => ({
        origin,
        platforms: [{ id: 'pets', name: 'Pets' }],
      }),
    },
  });

  it('roots a Platform page at the Platform core created, by its platform id', async () => {
    expect(
      await preparePlatformContext(
        platformStore({ [P['platform-id']]: 'pets' }),
        PLATFORM,
      ),
    ).toMatchObject({
      subject: PLATFORM,
      appSubject: 'did:ad:installation',
      kind: 'platform',
      platform: 'pets',
      proxyOrigin: origin,
      apiSchema: publishedPlatform('pets', document).schema,
    });
  });

  it('refuses a Platform without a platform id, or one the proxy does not offer', async () => {
    await expect(
      preparePlatformContext(platformStore({}), PLATFORM),
    ).rejects.toThrow('names no platform id');
    await expect(
      preparePlatformContext(
        platformStore({ [P['platform-id']]: 'github' }),
        PLATFORM,
      ),
    ).rejects.toThrow('does not offer github');
  });
});

describe('preparePrincipalContext', () => {
  it('roots a Principal page at the account, with its saved principal and connection', async () => {
    const PRINCIPAL = 'did:ad:principal';
    const principal = {
      kind: 'authenticated' as const,
      subject: '42',
      namespace: 'https://pets.example/',
    };
    const config = {
      version: 2,
      proxyOrigin: origin,
      platform: 'pets',
      principal,
      connectionId: 'c'.repeat(43),
    };
    const store: ContextStore = {
      getData: async () => ({ resource: PRINCIPAL }),
      getResource: async subject => ({
        subject,
        get: (property: string) =>
          property === P['syncable-source-config'] ? config : undefined,
      }),
      query: async () => [],
      proxy: { document: async () => ({ text: JSON.stringify(document) }) },
    };
    const context = await preparePrincipalContext(store, PRINCIPAL);

    expect(context).toMatchObject({
      subject: PRINCIPAL,
      kind: 'principal',
      platform: 'pets',
      proxyOrigin: origin,
      connectionId: 'c'.repeat(43),
    });
    expect(context.principal?.kind).toBe('authenticated');
  });
});
