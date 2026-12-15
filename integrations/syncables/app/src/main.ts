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
 * - Saved filters: the module used to be opened once per filter, as that
 *   filter's table tab. Here one view serves the table, so it remembers the
 *   chosen filter as a browser-local preference, offers a choice when there
 *   are several, and opening a filter of this table (as the module does right
 *   after saving one) selects it instead of leaving the view.
 */
import {
  createSyncApp,
  view as syncView,
  type SyncAppStore,
  type SyncAppViewContext,
} from './builtinSyncApp.js';
import {
  preparePlatformContext,
  prepareSyncContext,
  type ContextStore,
  type SavedFilter,
} from './context.js';
import { nextRuleRun, readSyncableRuleStatus, sameSubject } from './rules.js';
import { syncablesSchema } from './syncablesTerms.js';

type Execution = SyncAppStore['execution'];
type ExecutionState = Awaited<ReturnType<Execution>>;

/** What a develop host's `store` offers: the frame module's needs, minus the two this file fills in. */
export type HostStore = Omit<SyncAppStore, 'getContext' | 'execution' | 'ui'> &
  ContextStore & {
    execution?: Execution;
    ui: SyncAppStore['ui'] & {
      getPreferences?(): Promise<Record<string, string>>;
      setPreference?(key: string, value: string | null): Promise<unknown>;
    };
  };

type PreparedContext = SyncAppViewContext & { savedFilters?: SavedFilter[] };

const RULE_PREFERENCE = 'syncables:rule:';
const PLATFORM_PREFERENCE = 'syncables:platform';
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
  if (!data?.table) return home(root, store);
  const preference = RULE_PREFERENCE + data.table;

  const render = async (): Promise<void> => {
    const preferences = (await store.ui.getPreferences?.()) ?? {};

    const select = async (rule: string) => {
      await store.ui.setPreference?.(preference, rule);
      await render();
    };

    const sync = syncStore(store, { rule: preferences[preference], select });
    root.replaceChildren();
    await syncView({ root, store: sync });
    const context = (await sync.getContext()) as PreparedContext;
    const chooser = filterChooser(root, context, select);
    if (chooser) root.prepend(chooser);
  };

  await render();
}

/**
 * The app on its own page: choose a service of the person's integration
 * proxy, then connect accounts and open their collections there. The choice
 * is a browser-local preference.
 */
async function home(root: HTMLElement, store: HostStore): Promise<void> {
  const doc = root.ownerDocument;
  const list = store.proxy.platforms;

  if (!list) {
    const note = doc.createElement('p');
    note.textContent =
      'This Atomic Server cannot list integration services for apps yet.';
    root.replaceChildren(note);

    return;
  }

  const { origin, platforms } = await list();
  const preferences = (await store.ui.getPreferences?.()) ?? {};
  let chosen: string | undefined = preferences[PLATFORM_PREFERENCE];
  if (!platforms.some(platform => platform.id === chosen)) chosen = undefined;

  const choose = async (id: string | undefined) => {
    await store.ui.setPreference?.(PLATFORM_PREFERENCE, id ?? null);
    chosen = id;
    await render();
  };

  const render = async () => {
    root.replaceChildren();

    if (!chosen) {
      const heading = doc.createElement('h2');
      heading.textContent = 'Choose a service';
      root.append(heading);

      if (!platforms.length) {
        const none = doc.createElement('p');
        none.textContent = `The integration proxy at ${origin} offers no services.`;
        root.append(none);
      }

      for (const platform of platforms) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = platform.name;
        if (platform.description) button.title = platform.description;
        button.addEventListener('click', () => void choose(platform.id));
        root.append(button);
      }

      return;
    }

    const id = chosen;
    const sync = syncStore(store, {
      platform: { id, origin },
    });

    try {
      await syncView({ root, store: sync });
    } catch (error) {
      const failure = doc.createElement('p');
      failure.setAttribute('role', 'alert');
      failure.textContent = `Could not open ${id}: ${
        error instanceof Error ? error.message : String(error)
      }`;
      root.replaceChildren(failure);
    }

    const change = doc.createElement('button');
    change.type = 'button';
    change.textContent = 'Choose another service';
    change.addEventListener('click', () => void choose(undefined));
    root.prepend(change);
  };

  await render();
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
    select?: (rule: string) => Promise<void>;
    platform?: { id: string; origin: string };
  } = {},
): SyncAppStore {
  let prepared: Promise<PreparedContext> | undefined;
  const getContext = () =>
    (prepared ??= (
      options.platform
        ? preparePlatformContext(host, options.platform)
        : prepareSyncContext(host, { rule: options.rule })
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
      if (
        data?.table &&
        target &&
        !target.error &&
        sameSubject(target.get(PARENT), data.table) &&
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
    ui: { ...host.ui, openResource },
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
