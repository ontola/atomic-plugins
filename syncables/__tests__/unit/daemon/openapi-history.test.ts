import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  itemSubject,
  type CollectionConfig,
} from '../../../src/daemon/config.js';
import { PostgresHistoryStore } from '../../../src/daemon/history-store.js';
import {
  prepareCollection,
  SOURCE_JSON,
  syncCollection,
} from '../../../src/daemon/sync.js';
import {
  nodeHash,
  OpenApiChangedError,
  PostgresArchive,
} from '../../../src/postgres/index.js';

const database = process.env.SYNCABLES_TEST_DATABASE_URL;
const catalogUrl = 'https://catalog.example.invalid/orders.yaml';

function contract(version: 1 | 2): string {
  const locationField = version === 1 ? 'city' : 'town';
  const address = {
    type: 'object',
    properties: { [locationField]: { type: 'string' } },
  };
  const addressReference = (name: string): { $ref: string } => ({
    $ref: '#/components/schemas/' + name,
  });
  return (
    JSON.stringify(
      {
        openapi: '3.1.0',
        info: { title: 'Orders', version: String(version) },
        servers: [{ url: 'https://provider.example.invalid' }],
        paths: {
          '/orders': {
            get: {
              responses: {
                '200': {
                  description: 'List of orders',
                  content: {
                    'application/json': {
                      schema: addressReference('OrderList'),
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            OrderList: {
              type: 'object',
              properties: {
                items: { type: 'array', items: addressReference('Order') },
              },
            },
            Order: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                billing: addressReference('BillingAddress'),
                'delivery/address': addressReference('DeliveryAddress'),
              },
            },
            BillingAddress: address,
            DeliveryAddress: address,
          },
          crudResources: {
            order: {
              identity: {
                urlTemplate: '/orders/{id}',
                bindings: { id: { field: 'id' } },
              },
              collections: {
                orders: {
                  urlTemplate: '/orders',
                  envelope: { itemsField: 'items' },
                },
              },
            },
          },
        },
      },
      null,
      2,
    ) + '\n'
  );
}

it.skipIf(!database)(
  'archives both contracts and reads old typed objects after the API changes',
  async () => {
    const owner = 'openapi-history-test-' + randomUUID();
    const archive = new PostgresArchive(database!);
    const directory = await mkdtemp(
      join(tmpdir(), 'syncables-openapi-history-'),
    );
    const store = new PostgresHistoryStore(
      archive.pool,
      owner,
      join(directory, 'workspace'),
    );
    const document = join(directory, 'orders.json');
    const auth = { owner, connection: 'example', authorizationContext: 'test' };
    const v1 = contract(1);
    const v2 = contract(2);
    const source: CollectionConfig = {
      platform: 'example',
      account: 'work',
      name: 'orders',
      connection: auth.connection,
      document,
      collection: 'orders',
      bindings: {},
      query: {},
      pollSeconds: 0,
      catalogDocument: { url: catalogUrl, sha256: nodeHash(v1) },
    };
    let advertised = v1;
    let locationField = 'city';
    const fetchCatalog = vi.fn(async () => new Response(advertised));
    const upstream = vi.fn(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        items: [
          {
            id: 'one',
            billing: { [locationField]: 'Utrecht' },
            'delivery/address': { [locationField]: 'Utrecht' },
            untyped: { visible: true },
          },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetchCatalog);
    try {
      await archive.initialize();
      await store.initialize();
      await writeFile(document, v1);
      const old = await prepareCollection(owner, source);
      const first = await syncCollection({
        prepared: old,
        archive,
        store,
        auth,
        upstream,
      });

      advertised = v2;
      locationField = 'town';
      await expect(
        syncCollection({ prepared: old, archive, store, auth, upstream }),
      ).rejects.toMatchObject({
        expectedHash: nodeHash(v1),
        observedHash: nodeHash(v2),
      } satisfies Partial<OpenApiChangedError>);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(await store.head(old.scope)).toBe(first.revision);
      expect(await archive.openApi(owner, nodeHash(v2))).toBe(v2);
      const drift = await archive.pool.query(
        'SELECT expected_hash FROM syncables_cache.openapi_observations WHERE owner=$1 AND hash=$2 AND source=$3',
        [owner, nodeHash(v2), catalogUrl],
      );
      expect(drift.rows).toEqual([{ expected_hash: nodeHash(v1) }]);

      await writeFile(document, v2);
      const current = await prepareCollection(owner, {
        ...source,
        catalogDocument: { url: catalogUrl, sha256: nodeHash(v2) },
      });
      const second = await syncCollection({
        prepared: current,
        archive,
        store,
        auth,
        upstream,
      });
      expect(current.scope).not.toBe(old.scope);
      expect(await archive.openApi(owner, nodeHash(v1))).toBe(v1);
      expect(await store.head(old.scope)).toBe(first.revision);
      const subject = itemSubject(owner, source, 'order', 'one');
      const oldRecord = JSON.parse(
        (await store.resource(old.scope, subject, first.revision))!,
      )[SOURCE_JSON];
      const newRecord = JSON.parse(
        (await store.resource(current.scope, subject, second.revision))!,
      )[SOURCE_JSON];
      expect(oldRecord.billing).toEqual({ city: 'Utrecht' });
      expect(newRecord.billing).toEqual({ town: 'Utrecht' });

      const root = await archive.jsonObject(owner, first.run, 0);
      expect(root.schema?.pointer).toBe('/components/schemas/OrderList');
      const order = await archive.jsonObject(owner, first.run, 0, '/items/0');
      expect(order.schema?.pointer).toBe('/components/schemas/Order');
      const oldBilling = await archive.jsonObject(
        owner,
        first.run,
        0,
        '/items/0/billing',
      );
      const delivery = await archive.jsonObject(
        owner,
        first.run,
        0,
        '/items/0/delivery~1address',
      );
      const newBilling = await archive.jsonObject(
        owner,
        second.run,
        0,
        '/items/0/billing',
      );
      expect(oldBilling.hash).toBe(delivery.hash);
      expect(oldBilling.id).not.toBe(delivery.id);
      expect(await archive.resolveJsonObject(owner, oldBilling.id)).toEqual(
        oldBilling,
      );
      expect(oldBilling.schema).toMatchObject({
        documentHash: nodeHash(v1),
        pointer: '/components/schemas/BillingAddress',
      });
      expect(delivery.schema?.pointer).toBe(
        '/components/schemas/DeliveryAddress',
      );
      expect(newBilling.schema?.documentHash).toBe(nodeHash(v2));
      expect(newBilling.schema?.id).not.toBe(oldBilling.schema?.id);
      const untyped = await archive.jsonObject(
        owner,
        first.run,
        0,
        '/items/0/untyped',
      );
      expect(untyped.id).toBeDefined();
      expect(untyped.schema).toBeUndefined();

      // A consumer can explicitly project the old field into the new read shape.
      expect({ town: JSON.parse(oldBilling.json).city }).toEqual(
        JSON.parse(newBilling.json),
      );
      await expect(
        archive.linkRunOpenApi(owner, first.run, nodeHash(v2), '/orders'),
      ).rejects.toThrow('different OpenAPI contract');
    } finally {
      vi.unstubAllGlobals();
      for (const table of [
        'snapshot_members',
        'snapshot_refs',
        'snapshot_revisions',
        'heads',
        'leases',
        'attempts',
        'runs',
        'openapi_observations',
        'openapi_documents',
        'payloads',
        'json_nodes',
      ]) {
        await archive.pool.query(
          `DELETE FROM syncables_cache.${table} WHERE owner=$1`,
          [owner],
        );
      }
      await archive.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  20_000,
);
