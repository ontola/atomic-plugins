// @wc-ignore-file
/**
 * The Syncables drive-app entry point. The host imports this module and calls
 * `view({ root, store })`; nothing renders on import.
 *
 * The frame module (`builtinSyncApp.ts`) was written against a host that
 * prepared its context and ran syncs in a background frame. A develop host
 * does neither, so this adapter fills both in:
 *
 * - `getContext()` is prepared here (`context.ts`), from the table and the
 *   proxy's catalog document.
 * - `execution` uses the host's background runner when it has one, and
 *   otherwise runs the sync in this frame while the view stays open.
 */
import {
  createSyncApp,
  view as syncView,
  type SyncAppStore,
  type SyncAppViewContext,
} from './builtinSyncApp.js';
import { prepareSyncContext, type ContextStore } from './context.js';

type Execution = SyncAppStore['execution'];
type ExecutionState = Awaited<ReturnType<Execution>>;

/** What a develop host's `store` offers: the frame module's needs, minus the two this file fills in. */
export type HostStore = Omit<SyncAppStore, 'getContext' | 'execution'> &
  ContextStore & {
    execution?: Execution;
  };

export async function view({
  root,
  store,
}: {
  root: HTMLElement;
  store: HostStore;
}): Promise<void> {
  await syncView({ root, store: syncStore(store) });
}

/** The store the frame module expects, built on a develop host's store. */
export function syncStore(host: HostStore): SyncAppStore {
  let prepared: Promise<SyncAppViewContext> | undefined;
  const getContext = () =>
    (prepared ??= prepareSyncContext(host).catch(error => {
      prepared = undefined;
      throw error;
    }));

  const store: SyncAppStore = {
    query: args => host.query(args),
    getResource: subject => host.getResource(subject),
    getMany: subjects => host.getMany(subjects),
    newResource: args => host.newResource(args),
    ...(host.subscribe
      ? {
          subscribe: (subject: string, callback: () => void) =>
            host.subscribe!(subject, callback),
        }
      : {}),
    proxy: host.proxy,
    ui: host.ui,
    getContext,
    execution: host.execution
      ? action => host.execution!(action)
      : foregroundExecution(() => store, getContext),
  };

  return store;
}

/**
 * Runs one sync at a time in this frame. Closing the view stops it, which is
 * why a host's background runner is preferred when there is one. `cancel`
 * cannot stop a page that is already being read; it only drops a queued run.
 */
export function foregroundExecution(
  store: () => SyncAppStore,
  getContext: () => Promise<SyncAppViewContext>,
): Execution {
  let running: Promise<void> | undefined;
  let queued = false;

  const state = (): ExecutionState => ({
    running: !!running,
    ...(queued ? { queued } : {}),
  });

  const run = (): Promise<void> =>
    (running = getContext()
      .then(context => createSyncApp(store(), context).refresh())
      .then(
        () => undefined,
        // The run itself records failures on its sync-run resource; the
        // view reads them from there.
        () => undefined,
      )
      .finally(() => {
        running = undefined;
        if (queued) {
          queued = false;
          void run();
        }
      }));

  return async action => {
    if (action === 'start') {
      if (running) queued = true;
      else void run();
    } else if (action === 'cancel') {
      queued = false;
    }

    return state();
  };
}
