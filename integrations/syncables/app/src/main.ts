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
 * - `execution` runs a collection's sync in this frame while the view stays
 *   open. A whole workspace can also be kept in sync by the host's
 *   background runner (`store.execution`, `background.ts`), which a person
 *   turns on from the account's page.
 * - Pages: the package's `viewClasses` make it the default view of a
 *   Platform and a Principal (`store.getData()` is then `{ resource }`), and
 *   a View whose `view-kind` is the Installation makes it a collection
 *   table's Sync tab (`{ table }`). A Collection is a Table, which keeps the
 *   host's own table page. There is no page of the plugin's own: core's
 *   Connect button creates the Platform (atomic-server#2972, 17 Dec 2026).
 * - Saved filters: the module used to be opened once per filter, as that
 *   filter's table tab. Here one view serves the table, so it remembers the
 *   chosen filter as a browser-local preference, offers a choice when there
 *   are several, and opening a filter of this table (as the module does right
 *   after saving one) selects it instead of leaving the view.
 */
import {
  createSyncApp,
  view as syncView,
  type BackgroundControl,
  type BackgroundState,
  type SyncAppStore,
  type SyncAppViewContext,
} from './builtinSyncApp.js';
import {
  preparePlatformContext,
  preparePrincipalContext,
  prepareSyncContext,
  type ContextStore,
  type SavedFilter,
} from './context.js';
import { LEASE_MS } from './lease.js';
import { nextRuleRun, readSyncableRuleStatus, sameSubject } from './rules.js';
import { syncablesSchema } from './syncablesTerms.js';

// The same module runs in the background: see `background.ts`.
export { run } from './background.js';

type Execution = SyncAppStore['execution'];
type ExecutionState = Awaited<ReturnType<Execution>>;
/** A develop host's `store.execution` (atomic-server, "Background runs"). */
type HostExecution = (
  action:
    | 'state'
    | 'enable'
    | 'disable'
    | 'start'
    | 'cancel'
    | 'claim'
    | 'release',
  args?: {
    target?: string;
    platform?: string;
    connectionId?: string;
    request?: unknown;
    ttlMs?: number;
  },
) => Promise<BackgroundState & { claimed?: boolean }>;

/** What a develop host's `store` offers: the frame module's needs, minus the two this file fills in. */
export type HostStore = Omit<SyncAppStore, 'getContext' | 'execution' | 'ui'> &
  ContextStore & {
    execution?: HostExecution;
    ui: SyncAppStore['ui'] & {
      getPreferences?(): Promise<Record<string, string>>;
      setPreference?(key: string, value: string | null): Promise<unknown>;
    };
  };

type PreparedContext = SyncAppViewContext & { savedFilters?: SavedFilter[] };

const RULE_PREFERENCE = 'syncables:rule:';
const IS_A = 'https://atomicdata.dev/properties/isA';
const mirrorStatus = syncablesSchema.properties['syncable-mirror-status'];
const sourceConfig = syncablesSchema.properties['syncable-source-config'];
const PARENT = 'https://atomicdata.dev/properties/parent';

export async function view({
  root,
  store,
}: {
  root: HTMLElement;
  store: HostStore;
}): Promise<void> {
  const data = await store.getData();
  let table = data?.table;

  if (!table && data?.resource) {
    const page = await pageKind(store, data.resource);
    if (page === 'platform' || page === 'principal')
      return resourcePage(root, store, { kind: page, subject: data.resource });
    if (page === 'collection') table = data.resource;
  }

  if (!table) {
    const note = root.ownerDocument.createElement('p');
    note.textContent =
      'Open a service from Apps, Services to connect it. Syncables has no page of its own.';
    root.replaceChildren(note);

    return;
  }

  const preference = RULE_PREFERENCE + table;

  const render = async (): Promise<void> => {
    const preferences = (await store.ui.getPreferences?.()) ?? {};

    const select = async (rule: string) => {
      await store.ui.setPreference?.(preference, rule);
      await render();
    };

    const sync = syncStore(store, {
      rule: preferences[preference],
      table,
      select,
    });
    root.replaceChildren();
    await syncView({ root, store: sync });
    const context = (await sync.getContext()) as PreparedContext;
    const chooser = filterChooser(root, context, select);
    if (chooser) root.prepend(chooser);
  };

  await render();
}

/** Which of the three Syncables classes a page's resource is. */
export async function pageKind(
  store: Pick<HostStore, 'getResource'>,
  subject: string,
): Promise<'platform' | 'principal' | 'collection' | undefined> {
  const resource = await store.getResource(subject);
  const isA = resource.get(IS_A);
  const classes = Array.isArray(isA) ? isA : [];

  for (const kind of ['collection', 'principal', 'platform'] as const)
    if (classes.includes(syncablesSchema.classes[kind])) return kind;

  return undefined;
}

/** A Platform's or a Principal's page. */
async function resourcePage(
  root: HTMLElement,
  store: HostStore,
  page: { kind: 'platform' | 'principal'; subject: string },
): Promise<void> {
  try {
    await syncView({ root, store: syncStore(store, { page }) });
  } catch (error) {
    const failure = root.ownerDocument.createElement('p');
    failure.setAttribute('role', 'alert');
    failure.textContent = `Could not open this ${
      page.kind === 'platform' ? 'service' : 'account'
    }: ${error instanceof Error ? error.message : String(error)}`;
    root.replaceChildren(failure);
  }
}

/** A choice of saved filter, when the table has more than one. */
function filterChooser(
  root: HTMLElement,
  context: PreparedContext,
  select: (rule: string) => Promise<void>,
) {
  const filters = context.savedFilters ?? [];
  if (filters.length < 2) return;
  const doc = root.ownerDocument;
  const label = doc.createElement('label');
  label.textContent = 'Saved filter';
  const chooser = doc.createElement('select');
  chooser.setAttribute('aria-label', 'Saved filter');

  if (!context.rule) {
    const none = doc.createElement('option');
    none.textContent = 'Choose a saved filter';
    none.value = '';
    chooser.append(none);
  }

  for (const filter of filters) {
    const option = doc.createElement('option');
    option.textContent = filter.name;
    option.value = filter.subject;
    option.selected = filter.subject === context.rule?.subject;
    chooser.append(option);
  }

  chooser.addEventListener('change', () => {
    if (chooser.value) void select(chooser.value);
  });
  label.append(chooser);

  return label;
}

/** The store the frame module expects, built on a develop host's store. */
export function syncStore(
  host: HostStore,
  options: {
    rule?: string;
    table?: string;
    select?: (rule: string) => Promise<void>;
    page?: { kind: 'platform' | 'principal'; subject: string };
  } = {},
): SyncAppStore {
  let prepared: Promise<PreparedContext> | undefined;
  const getContext = () =>
    (prepared ??= (
      options.page?.kind === 'platform'
        ? preparePlatformContext(host, options.page.subject)
        : options.page?.kind === 'principal'
          ? preparePrincipalContext(host, options.page.subject)
          : prepareSyncContext(host, {
              rule: options.rule,
              table: options.table,
            })
    ).catch(error => {
      prepared = undefined;
      throw error;
    }));

  /** Opening a saved filter of this table selects it here. */
  const openResource = async (subject: string) => {
    if (options.select) {
      const [data, target] = await Promise.all([
        host.getData().catch(() => undefined),
        host.getResource(subject).catch(() => undefined),
      ]);
      const config = target?.get(sourceConfig);
      const table = options.table ?? data?.table;
      if (
        table &&
        target &&
        !target.error &&
        sameSubject(target.get(PARENT), table) &&
        config &&
        typeof config === 'object' &&
        (config as { kind?: unknown }).kind === 'rule'
      )
        return options.select(target.subject);
    }

    return host.ui.openResource(subject);
  };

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
    // Passed through as the host has them: a workspace sync feature-detects.
    ...(host.documents ? { documents: host.documents } : {}),
    ...(host.files ? { files: host.files } : {}),
    ui: { ...host.ui, openResource },
    getContext,
    // A collection's sync runs in this frame. The host's background runner
    // is for a whole workspace (`background.ts`), on its account's page.
    execution: foregroundExecution(() => store, getContext),
    ...(host.execution && options.page?.kind === 'principal'
      ? { background: backgroundControl(host.execution, getContext) }
      : {}),
  };

  return store;
}

/**
 * The host's background runner for the account this page is of. A host
 * without it (an older one, a drive no server hosts) answers with an error,
 * which the page reads as "not there".
 */
function backgroundControl(
  execution: HostExecution,
  getContext: () => Promise<SyncAppViewContext>,
): BackgroundControl {
  return {
    state: () => execution('state'),
    enable: async () => {
      const context = await getContext();

      return execution('enable', {
        platform: context.platform,
        ...(context.connectionId ? { connectionId: context.connectionId } : {}),
      });
    },
    disable: () => execution('disable'),
    // The host takes a request only from the person who turned this on.
    start: full =>
      execution('start', full ? { request: { full } } : undefined),
    // A host that cannot say (a drive no server hosts) runs nothing itself.
    claim: () =>
      execution('claim', { ttlMs: LEASE_MS }).then(
        state => state.claimed !== false,
        () => true,
      ),
    release: () => execution('release'),
  };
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
      .then(async context => {
        if (context.rule) {
          // What the host's runner did before a run (#2865,
          // `appProfile`): stamp the filter with a fresh run generation,
          // which the module checks before each write.
          const rule = await store().getResource(context.rule.subject);
          const status = readSyncableRuleStatus(rule.get(mirrorStatus));
          if (status.paused || status.enabled === false) return;
          const stamp = await nextRuleRun(store(), rule.subject, status.run);
          rule.set(mirrorStatus, { ...status, run: stamp });
          await rule.save();
          context.rule = { ...context.rule, run: stamp };
        }

        await createSyncApp(store(), context).refresh();
      })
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
