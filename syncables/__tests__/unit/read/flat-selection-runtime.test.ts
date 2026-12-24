// @wc-ignore-file
/**
 * Runtime Schemas (`x-runtime-schema`) through `readSelection`: a bound read
 * of a resource with user-defined members reads its describer in the same
 * read, gives each observation its interpreted members and returns the
 * describers. The document is the spec's own example
 * (`openapi-extensions/spec/runtime-schemas/examples/`).
 */
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  bindCollection,
  compileReadSelection,
  loadOpenApiDocument,
  readBoundCollection,
  readSelection,
  validateDescriberRead,
  type OpenApiDocument,
  type ReadSelection,
  type Transport,
  type TransportRequest,
} from '../../../src/index.js';

const example = new URL(
  '../../../../openapi-extensions/spec/runtime-schemas/examples/user-defined-columns.yaml',
  import.meta.url,
);

async function document(): Promise<OpenApiDocument> {
  return loadOpenApiDocument(fileURLToPath(example));
}

const table = {
  id: 't1',
  properties: {
    Amount: { id: 'c-amount', name: 'Amount', type: 'number', number: {} },
    Done: { id: 'c-done', name: 'Done', type: 'checkbox', checkbox: {} },
    Stage: {
      id: 'c-stage',
      name: 'Stage',
      type: 'select',
      select: {
        options: [
          { id: 'o-new', name: 'New' },
          { id: 'o-won', name: 'Won' },
        ],
      },
    },
  },
};

const rows = [
  {
    id: 'r1',
    parent: { table_id: 't1' },
    properties: {
      Amount: { id: 'c-amount', type: 'number', number: 12 },
      Done: { id: 'c-done', type: 'checkbox', checkbox: true },
      Stage: { id: 'c-stage', type: 'select', select: { id: 'o-won' } },
    },
  },
  {
    id: 'r2',
    parent: { table_id: 't1' },
    properties: {
      Amount: { id: 'c-amount', type: 'number', number: null },
      Gone: { id: 'c-gone', type: 'number', number: 1 },
    },
  },
];

function fake(
  options: { describerStatus?: number } = {},
): Transport & { requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const transport = async (request: TransportRequest) => {
    requests.push(request);
    const path = request.url.pathname;
    if (path === '/v1/tables/t1/rows')
      return { status: 200, headers: {}, body: JSON.stringify(rows) };
    if (path === '/v1/tables/t1')
      return options.describerStatus
        ? { status: options.describerStatus, headers: {}, body: '{}' }
        : { status: 200, headers: {}, body: JSON.stringify(table) };
    return { status: 404, headers: {}, body: '{}' };
  };
  return Object.assign(transport, { requests });
}

async function selection(doc: OpenApiDocument): Promise<ReadSelection> {
  return {
    version: 1,
    resource: 'row',
    source: {
      kind: 'bound',
      bound: bindCollection(doc, {
        collection: 'rows',
        context: { tableId: 't1' },
      }),
    },
  };
}

describe('readSelection with x-runtime-schema', () => {
  it('gives each observation its members and returns the describer', async () => {
    const doc = await document();
    const transport = fake();
    const result = await readSelection(doc, await selection(doc), {
      transport,
    });

    expect(result.errors).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.warnings).toBeUndefined();
    expect(result.observations.map((o) => o.runtime?.values)).toEqual([
      { 'c-amount': 12, 'c-done': true, 'c-stage': 'o-won' },
      { 'c-amount': null },
    ]);
    expect(result.observations[0]!.runtime?.describer).toBe('/tables/t1');
    // A member the describer does not define is reported, never stored;
    // the describer is read once more for it (Runtime Schemas §5.2).
    expect(result.observations[1]!.runtime?.unmatched).toEqual(['Gone']);
    expect(result.describers).toHaveLength(1);
    const describer = result.describers![0]!;
    expect(describer).toMatchObject({
      resource: 'row',
      path: '/tables/t1',
      reads: 2,
    });
    expect(describer.class?.properties['c-stage']).toMatchObject({
      name: 'Stage',
      type: 'select',
      options: { 'o-new': 'New', 'o-won': 'Won' },
    });
    const describerReads = transport.requests.filter(
      (request) => request.purpose === 'describer',
    );
    expect(describerReads.map((r) => r.url.pathname)).toEqual([
      '/v1/tables/t1',
      '/v1/tables/t1',
    ]);
  });

  it('keeps the read complete when the describer cannot be read', async () => {
    const doc = await document();
    const result = await readSelection(doc, await selection(doc), {
      transport: fake({ describerStatus: 500 }),
    });

    expect(result.complete).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      'row: describer /tables/t1: GET /v1/tables/t1 responded 500',
    ]);
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]!.runtime).toMatchObject({
      noClass: true,
      values: {},
      unmatched: ['Amount', 'Done', 'Stage'],
    });
    expect(result.describers![0]).toMatchObject({ error: expect.any(String) });
  });

  it('leaves observations of other resources without runtime', async () => {
    const doc = await document();
    const resources = doc.components!['crudResources'] as Record<
      string,
      Record<string, unknown>
    >;
    delete resources['row']!['x-runtime-schema'];
    const transport = fake();
    const result = await readSelection(doc, await selection(doc), {
      transport,
    });

    expect(result.complete).toBe(true);
    expect(result.observations.every((o) => o.runtime === undefined)).toBe(
      true,
    );
    expect(result.describers).toBeUndefined();
    expect(transport.requests.map((r) => r.url.pathname)).toEqual([
      '/v1/tables/t1/rows',
    ]);
  });

  it('lets a bound read send only its own describer reads', async () => {
    const doc = await document();
    const bound = (await selection(doc)).source as {
      bound: Parameters<typeof readBoundCollection>[1];
    };
    const request = (
      path: string,
      extra: Partial<TransportRequest> = {},
    ): TransportRequest => ({
      url: new URL('https://api.example.com/v1' + path),
      method: 'GET',
      headers: {},
      purpose: 'describer',
      ...extra,
    });

    expect(validateDescriberRead(doc, 'row', request('/tables/t1'))).toBe(true);
    expect(validateDescriberRead(doc, 'row', request('/tables/t%2F1'))).toBe(
      true,
    );
    for (const refused of [
      request('/tables/t1', { purpose: 'list' }),
      request('/tables/t1', { method: 'POST' }),
      request('/tables/t1', { body: '{}' }),
      request('/tables/t1?x=1'),
      request('/tables/t1/rows'),
      request('/tables/'),
      request('/rows/r1'),
      {
        ...request('/tables/t1'),
        url: new URL('https://evil.example/v1/tables/t1'),
      },
    ])
      expect(validateDescriberRead(doc, 'row', refused)).toBe(false);
    // A resource without a declaration has no describer reads.
    expect(validateDescriberRead(doc, 'table', request('/tables/t1'))).toBe(
      false,
    );

    const result = await readBoundCollection(doc, bound.bound, {
      transport: fake(),
    });
    expect(result.errors).toEqual([]);
    expect(result.describers).toHaveLength(1);
  });

  it('allows the describer read in a compiled selection', async () => {
    const doc = await document();
    const compiled = compileReadSelection(doc, await selection(doc));
    const describer: TransportRequest = {
      url: new URL('https://api.example.com/v1/tables/t1'),
      method: 'GET',
      headers: { accept: 'application/json' },
      purpose: 'describer',
    };

    expect(compiled.allows(describer)).toBe(true);
    expect(compiled.allows({ ...describer, purpose: 'list' })).toBe(false);
    expect(
      compiled.allows({
        ...describer,
        url: new URL('https://api.example.com/v1/rows/r1'),
      }),
    ).toBe(false);
  });
});
