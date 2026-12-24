// @wc-ignore-file
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  foregroundExecution,
  pageKind,
  syncStore,
  view,
  type HostStore,
} from './main.js';
import type { SyncAppStore, SyncAppViewContext } from './builtinSyncApp.js';

/** A context with no saved filter: a run starts and fails at once, as refresh() refuses it. */
const noRule = { kind: 'collection' } as unknown as SyncAppViewContext;

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('foregroundExecution', () => {
  it('runs one sync at a time and queues one more', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const getContext = vi.fn(async () => {
      await gate;

      return noRule;
    });
    const execution = foregroundExecution(
      () => ({}) as SyncAppStore,
      getContext,
    );

    expect(await execution('state')).toEqual({ running: false });
    expect(await execution('start')).toEqual({ running: true });
    expect(await execution('start')).toEqual({ running: true, queued: true });
    expect(getContext).toHaveBeenCalledTimes(1);

    release();
    await settle();
    await settle();
    expect(getContext).toHaveBeenCalledTimes(2);
    await settle();
    expect(await execution('state')).toEqual({ running: false });
  });

  it('drops a queued run on cancel, and survives a failing run', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const getContext = vi.fn(async () => {
      await gate;
      throw new Error('no catalog');
    });
    const execution = foregroundExecution(
      () => ({}) as SyncAppStore,
      getContext,
    );

    await execution('start');
    await execution('start');
    expect(await execution('cancel')).toEqual({ running: true });
    release();
    await settle();
    await settle();
    expect(getContext).toHaveBeenCalledTimes(1);
    expect(await execution('state')).toEqual({ running: false });
  });
});

describe('syncStore', () => {
  const host = (extra: Partial<HostStore> = {}) =>
    ({
      getData: vi.fn(async () => undefined),
      getResource: vi.fn(),
      proxy: {},
      ui: {},
      ...extra,
    }) as unknown as HostStore;

  it('prepares the context once, and again after a failure', async () => {
    const store = host();
    const sync = syncStore(store);

    await expect(sync.getContext()).rejects.toThrow();
    await expect(sync.getContext()).rejects.toThrow();
    expect(store.getData).toHaveBeenCalledTimes(2);
  });

  it("offers the host's background runner on an account page only", async () => {
    const execution = vi.fn(async () => ({ running: true, enabled: true }));
    const account = syncStore(host({ execution }), {
      page: { kind: 'principal' },
    } as Parameters<typeof syncStore>[1]);

    expect(await account.background?.state()).toEqual({
      running: true,
      enabled: true,
    });
    expect(execution).toHaveBeenCalledWith('state');
    await account.background?.start(false);
    expect(execution).toHaveBeenLastCalledWith('start', undefined);
    await account.background?.start(true);
    expect(execution).toHaveBeenCalledWith('start', {
      request: { full: true },
    });
    // As long as the sync's own lease: renewed while it runs.
    expect(await account.background?.claim()).toBe(true);
    expect(execution).toHaveBeenCalledWith('claim', { ttlMs: 90_000 });

    // A collection's own sync stays in the frame.
    const collection = syncStore(host({ execution }));
    expect(collection.background).toBeUndefined();
    expect(await collection.execution('state')).toEqual({ running: false });
  });
});

describe('saved filters in the adapter', () => {
  const TABLE = 'did:ad:table';
  const config =
    'https://atomicdata.dev/syncables/v1/properties/syncable-source-config';
  const status =
    'https://atomicdata.dev/syncables/v1/properties/syncable-mirror-status';
  const parent = 'https://atomicdata.dev/properties/parent';

  it('selects a filter of this table instead of leaving the view', async () => {
    const records: Record<string, Record<string, unknown>> = {
      'did:ad:rule': { [parent]: TABLE, [config]: { kind: 'rule' } },
      'did:ad:other': {
        [parent]: 'did:ad:elsewhere',
        [config]: { kind: 'rule' },
      },
    };
    const openResource = vi.fn(async () => undefined);
    const select = vi.fn(async () => undefined);
    const host = {
      getData: async () => ({ table: TABLE }),
      getResource: async (subject: string) => ({
        subject,
        get: (property: string) => records[subject]?.[property],
      }),
      ui: { openResource },
    } as unknown as HostStore;
    const sync = syncStore(host, { select });

    await sync.ui.openResource('did:ad:rule');
    expect(select).toHaveBeenCalledWith('did:ad:rule');
    expect(openResource).not.toHaveBeenCalled();

    await sync.ui.openResource('did:ad:other');
    expect(openResource).toHaveBeenCalledWith('did:ad:other');
  });

  it('stamps the filter with a new run before a foreground run', async () => {
    const saved: Record<string, unknown> = { [status]: { rows: 2 } };
    const rule = {
      subject: 'did:ad:rule',
      get: (property: string) => saved[property],
      set: vi.fn((property: string, value: unknown) => {
        saved[property] = value;
      }),
      save: vi.fn(async () => undefined),
    };
    const context = {
      kind: 'collection',
      rule: { subject: 'did:ad:rule' },
    } as unknown as SyncAppViewContext;
    const store = {
      getResource: async () => rule,
      query: async () => [],
    } as unknown as SyncAppStore;
    const execution = foregroundExecution(
      () => store,
      async () => context,
    );

    await execution('start');
    await settle();
    await settle();
    await settle();

    expect(rule.save).toHaveBeenCalled();
    const run = (saved[status] as { run: { startOrder: number } }).run;
    expect(saved[status]).toMatchObject({ rows: 2, run });
    expect(run.startOrder).toBeGreaterThan(0);
    expect(context.rule?.run).toEqual(run);
  });
});

describe('the pages of a Platform and a Principal', () => {
  const SYNC = 'https://atomicdata.dev/syncables/v1/';
  const IS_A = 'https://atomicdata.dev/properties/isA';
  const props: Record<string, Record<string, unknown>> = {
    'did:ad:platform': {
      [IS_A]: [SYNC + 'classes/platform'],
      'https://atomicdata.dev/properties/shortname': 'github',
    },
    'did:ad:principal': { [IS_A]: [SYNC + 'classes/principal'] },
    'did:ad:table': {
      [IS_A]: [
        'https://atomicdata.dev/classes/Table',
        SYNC + 'classes/collection',
      ],
    },
    'did:ad:other': { [IS_A]: ['https://atomicdata.dev/classes/Article'] },
  };
  const host = (resource?: string) =>
    ({
      getData: async () => (resource ? { resource } : undefined),
      getApp: async () => 'did:ad:installation',
      getResource: vi.fn(async (subject: string) => ({
        subject,
        get: (property: string) => props[subject]?.[property],
      })),
      proxy: {
        platforms: vi.fn(async () => ({
          origin: 'https://proxy.example',
          platforms: [{ id: 'github', name: 'GitHub' }],
        })),
        document: vi.fn(async () => {
          throw new Error('catalog offline');
        }),
      },
      ui: { openResource: vi.fn() },
    }) as unknown as HostStore;

  it('tells a resource page which Syncables class it shows', async () => {
    const store = host();
    expect(await pageKind(store, 'did:ad:platform')).toBe('platform');
    expect(await pageKind(store, 'did:ad:principal')).toBe('principal');
    expect(await pageKind(store, 'did:ad:table')).toBe('collection');
    expect(await pageKind(store, 'did:ad:other')).toBeUndefined();
  });

  it('opens a Platform by its platform id and says so when it fails', async () => {
    const store = host('did:ad:platform');
    const root = document.createElement('div');
    await view({ root, store });

    expect(store.proxy.document).toHaveBeenCalledWith({ platform: 'github' });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not open this service: catalog offline',
    );
  });

  it('has no page of its own', async () => {
    const store = host();
    const root = document.createElement('div');
    await view({ root, store });

    expect(root.textContent).toContain('no page of its own');
    expect(store.proxy.platforms).not.toHaveBeenCalled();
  });
});
