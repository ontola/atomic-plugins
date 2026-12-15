// @wc-ignore-file
import { describe, expect, it, vi } from 'vitest';
import { foregroundExecution, syncStore, type HostStore } from './main.js';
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
