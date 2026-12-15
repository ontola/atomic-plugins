// @wc-ignore-file
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  foregroundExecution,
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

  it("uses the host's background runner when it has one", async () => {
    const execution = vi.fn(async () => ({ running: true }));
    const sync = syncStore(host({ execution }));

    expect(await sync.execution('start')).toEqual({ running: true });
    expect(execution).toHaveBeenCalledWith('start');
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

describe('the app on its own page', () => {
  const platforms = {
    origin: 'https://proxy.example',
    platforms: [
      { id: 'pets', name: 'Pets', description: 'Demo' },
      { id: 'github', name: 'GitHub' },
    ],
  };
  const host = (prefs: Record<string, string> = {}) =>
    ({
      getData: async () => undefined,
      getApp: async () => 'did:ad:app',
      getResource: vi.fn(),
      proxy: {
        platforms: vi.fn(async () => platforms),
        document: vi.fn(async () => {
          throw new Error('catalog offline');
        }),
      },
      ui: {
        openResource: vi.fn(),
        getPreferences: vi.fn(async () => prefs),
        setPreference: vi.fn(async (key: string, value: string | null) => {
          if (value === null) delete prefs[key];
          else prefs[key] = value;
        }),
      },
    }) as unknown as HostStore;

  it("offers the proxy's services and remembers the choice", async () => {
    const store = host();
    const root = document.createElement('div');
    await view({ root, store });

    const buttons = [...root.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual([
      'Pets',
      'GitHub',
    ]);
    expect(buttons[0].title).toBe('Demo');

    buttons[1].click();
    await settle();
    await settle();
    expect(store.ui.setPreference).toHaveBeenCalledWith(
      'syncables:platform',
      'github',
    );
    // The chosen service's document is read for its context.
    expect(store.proxy.document).toHaveBeenCalledWith({ platform: 'github' });
    // A service that fails to load says so, and the person can choose again.
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'catalog offline',
    );
    expect(root.textContent).toContain('Choose another service');
  });

  it('forgets a remembered service the proxy no longer offers', async () => {
    const store = host({ 'syncables:platform': 'gone' });
    const root = document.createElement('div');
    await view({ root, store });

    expect(root.textContent).toContain('Choose a service');
    expect(store.proxy.document).not.toHaveBeenCalled();
  });
});
