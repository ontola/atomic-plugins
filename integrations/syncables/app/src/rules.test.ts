// @wc-ignore-file
import { describe, expect, it } from 'vitest';
import { readSelectionKey, type ReadSelection } from 'syncables/browser';
import { entityTableKey, ruleSourceKey } from './builtinSyncIdentity.js';
import {
  nextRuleRun,
  parseSyncableRuleConfig,
  parseSyncableRuleRun,
  readSyncableRuleStatus,
  resolveRule,
  savedFilters,
  type RuleStore,
} from './rules.js';
import { syncablesSchema } from './syncablesTerms.js';

const A = 'https://atomicdata.dev/properties/';
const VIEW = 'https://atomicdata.dev/classes/View';
const P = syncablesSchema.properties;
const principal = {
  kind: 'authenticated' as const,
  namespace: 'https://identity.example',
  subject: 7,
};
const bound: ReadSelection = {
  version: 1,
  resource: 'event',
  source: {
    kind: 'bound',
    bound: {
      collection: 'events',
      resource: 'event',
      path: '/events',
      method: 'GET',
      pathParams: {},
      query: {},
      body: {},
    },
  },
} as ReadSelection;
const config = (definition: ReadSelection = bound) => ({
  version: 3,
  kind: 'rule',
  resource: definition.resource,
  definition,
  ruleKey: readSelectionKey(definition),
});
const scope = {
  table: 'did:ad:table',
  tableKey: entityTableKey({
    proxyOrigin: 'https://proxy.example',
    platform: 'calendar-service',
    principal,
    resource: 'event',
  }),
  proxyOrigin: 'https://proxy.example',
  platform: 'calendar-service',
  principal,
  resource: 'event',
};
const viewKey = ruleSourceKey(scope.tableKey, readSelectionKey(bound));
const ruleProps = (name: string) => ({
  [A + 'parent']: scope.table,
  [A + 'isA']: [VIEW],
  [A + 'name']: name,
  [A + 'localId']: 'syncables:node:' + encodeURIComponent(viewKey),
  [P['syncable-source-config']]: config(),
  [P['syncable-source-key']]: viewKey,
});

function fakeStore(
  records: Record<string, Record<string, unknown>>,
  queries: Record<string, string[]> = {},
): RuleStore & { asked: unknown[] } {
  const asked: unknown[] = [];

  return {
    asked,
    getResource: async subject =>
      records[subject]
        ? { subject, get: (property: string) => records[subject][property] }
        : { subject, error: 'not found', get: () => undefined },
    query: async args => {
      asked.push(args);

      return queries[args.value] ?? [];
    },
  };
}

describe('saved filter definitions', () => {
  it('parses strictly', () => {
    expect(parseSyncableRuleConfig(config()).definition).toEqual(bound);
    expect(() =>
      parseSyncableRuleConfig({ ...config(), grant: 'all' }),
    ).toThrow('definition');
    expect(() =>
      parseSyncableRuleConfig({ ...config(), ruleKey: 'forged' }),
    ).toThrow('key');
    expect(() =>
      parseSyncableRuleConfig({ ...config(), resource: 'other' }),
    ).toThrow('resource');
    expect(
      readSyncableRuleStatus({
        paused: true,
        rows: 3,
        run: { generation: 'g', runId: 'r', startOrder: 1 },
      }),
    ).toMatchObject({ paused: true, rows: 3, run: { generation: 'g' } });
    expect(() => readSyncableRuleStatus({ paused: 'false' })).toThrow('status');
    expect(() =>
      parseSyncableRuleRun({ generation: 'g', runId: 'r', startOrder: NaN }),
    ).toThrow('generation');
  });
});

describe('savedFilters', () => {
  it("lists only this table's valid saved filters, in tab order", async () => {
    const store = fakeStore({
      [scope.table]: {
        [A + 'table-views']: [
          'did:ad:plain-view',
          'did:ad:rule-b',
          'did:ad:elsewhere',
          'did:ad:forged',
          'did:ad:broken',
          'did:ad:rule-a',
          'did:ad:missing',
        ],
      },
      'did:ad:plain-view': { [A + 'parent']: scope.table, [A + 'isA']: [VIEW] },
      'did:ad:rule-b': ruleProps('Mine'),
      'did:ad:elsewhere': {
        ...ruleProps('Other table'),
        [A + 'parent']: 'did:ad:other',
      },
      'did:ad:forged': {
        ...ruleProps('Forged'),
        [P['syncable-source-key']]: 'forged',
      },
      'did:ad:broken': {
        ...ruleProps('Broken'),
        [P['syncable-source-config']]: { ...config(), ruleKey: 'x' },
      },
      'did:ad:rule-a': ruleProps(''),
    });

    expect(await savedFilters(store, scope)).toEqual([
      { subject: 'did:ad:rule-b', name: 'Mine' },
      { subject: 'did:ad:rule-a', name: 'Saved filter' },
    ]);
  });
});

describe('resolveRule', () => {
  const records = {
    [scope.table]: { [A + 'table-views']: ['did:ad:rule'] },
    'did:ad:rule': ruleProps('Mine'),
    'did:ad:loose': ruleProps('Not a tab'),
  };

  it('resolves a bound filter of this table', async () => {
    expect(await resolveRule(fakeStore(records), scope, 'did:ad:rule')).toEqual(
      {
        subject: 'did:ad:rule',
        key: readSelectionKey(bound),
        resource: 'event',
        definition: bound,
        origins: [],
      },
    );
  });

  it('refuses a view that is not one of the table tabs', async () => {
    await expect(
      resolveRule(fakeStore(records), scope, 'did:ad:loose'),
    ).rejects.toThrow('from this collection');
    await expect(
      resolveRule(
        fakeStore(records),
        { ...scope, resource: 'task' },
        'did:ad:rule',
      ),
    ).rejects.toThrow('from this collection');
  });
});

describe('nextRuleRun', () => {
  it('orders after every recorded run and not before now', async () => {
    const store = fakeStore(
      {
        'did:ad:run-1': { [P['syncable-sync-run']]: { startOrder: 5_000 } },
        'did:ad:run-2': { [P['syncable-sync-run']]: { startOrder: 'x' } },
      },
      { 'did:ad:rule': ['did:ad:run-1', 'did:ad:run-2'] },
    );

    const later = await nextRuleRun(store, 'did:ad:rule', undefined, 1_000);
    expect(later.startOrder).toBe(5_001);
    expect(store.asked[0]).toMatchObject({
      property: A + 'parent',
      value: 'did:ad:rule',
      filters: [
        {
          property: A + 'isA',
          value: syncablesSchema.classes['syncable-sync-run'],
        },
      ],
    });
    const now = await nextRuleRun(
      store,
      'did:ad:rule',
      { generation: 'g', runId: 'r', startOrder: 10 },
      9_000,
    );
    expect(now.startOrder).toBe(9_000);
    expect(now.runId).not.toBe(later.runId);
  });
});
