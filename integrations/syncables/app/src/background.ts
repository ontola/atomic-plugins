// @wc-ignore-file
/**
 * The background entry: `run(ctx)`, which a host calls with nobody's tab
 * open (atomic-server's plugin runtime, "Background runs"). It is the same
 * module as the view and runs the same sync: the context is prepared from
 * the account's resource and the proxy's catalog document, without a DOM.
 *
 * One call is one slice. The host gives a deadline; the sync stops cleanly
 * before it and `continue: true` asks for the next slice soon. A slice that
 * is cut off loses nothing: rows, content and the per-table markers are
 * saved as the sync goes.
 */
import { preparePrincipalContext, type ContextStore } from './context.js';
import type { WorkspaceStore } from './hostTypes.js';
import { SyncBusyError } from './lease.js';
import { supportsNotionWorkspace, syncNotionWorkspace } from './notion/sync.js';

/** What the host's runtime hands a background run. */
export interface BackgroundContext {
  /** The frame's `store`, as far as a run without a person has it. */
  store: WorkspaceStore & ContextStore;
  /** The resource the person turned background work on for: an account. */
  target: string;
  /** Unix milliseconds: stop cleanly before this. */
  deadline?: number;
  /** What "run now" was asked with. */
  request?: { full?: unknown };
}

export interface BackgroundResult {
  /** More to do: run the next slice soon. */
  continue: boolean;
  /** Shown by the host next to the last run. */
  status: Record<string, unknown>;
}

/** Keeps this much of a slice for finishing the write in progress. */
const MARGIN = 5_000;

export async function run(ctx: BackgroundContext): Promise<BackgroundResult> {
  if (typeof ctx?.target !== 'string' || !ctx.target)
    throw new Error('A background run needs the account to sync');
  const context = await preparePrincipalContext(ctx.store, ctx.target);

  if (!supportsNotionWorkspace(context.document))
    throw new Error(
      'Background sync is only there for a whole workspace (Notion); this account syncs per collection, while its page is open',
    );

  const summary = await syncNotionWorkspace(ctx.store, context, {
    // The same for every slice: the next one goes on after one that was killed.
    owner: 'background',
    ...(ctx.request?.full === true ? { full: true } : {}),
    ...(typeof ctx.deadline === 'number'
      ? { deadline: ctx.deadline - MARGIN }
      : {}),
  }).catch(error => {
    if (error instanceof SyncBusyError) return undefined;
    throw error;
  });

  // A page is syncing the account: look again at the next interval.
  if (!summary) return { continue: false, status: { busy: true } };

  return {
    continue: summary.more === true,
    status: {
      added: summary.added,
      changed: summary.changed,
      removed: summary.removed,
      pushed: summary.pushed,
      bodies: summary.bodies,
      tables: summary.tables,
      unchanged: summary.unchanged,
      incomplete: summary.incomplete,
    },
  };
}
