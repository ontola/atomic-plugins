// @wc-ignore-file
/**
 * Workspace syncs: for a service whose catalog document a lens of this
 * plugin knows in full, one run syncs the whole account, both ways, instead
 * of one saved filter per collection. Today that is Notion (`notion/`).
 *
 * `workspaceSyncFor` picks the sync from the catalog document alone, so a
 * proxy that still serves an older catalog (no runtime schema on pages)
 * keeps the generic collection tables. The run takes a store and a context
 * and renders nothing: the view's frame calls it, and a background runner
 * can call the same function.
 */
import type { OpenApiDocument, QuerySelection } from 'syncables/browser';
import type { SyncablePrincipal } from './builtinSyncIdentity.js';
import type { WorkspaceStore } from './hostTypes.js';
import {
  supportsNotionWorkspace,
  syncNotionWorkspace,
  type WorkspaceSyncOptions,
  type WorkspaceSyncSummary,
} from './notion/sync.js';

export type { WorkspaceSyncOptions, WorkspaceSyncSummary };

export interface WorkspaceSyncInput {
  /** The Principal resource. */
  subject: string;
  platform: string;
  proxyOrigin: string;
  principal?: SyncablePrincipal;
  connectionId?: string;
  document?: OpenApiDocument;
  querySelection?: QuerySelection;
  schema: {
    classes: Record<string, string>;
    properties: Record<string, string>;
  };
}

export interface WorkspaceSync {
  /** The service's name, for the page's heading. */
  title: string;
  run(
    store: WorkspaceStore,
    context: WorkspaceSyncInput,
    options?: WorkspaceSyncOptions,
  ): Promise<WorkspaceSyncSummary>;
}

const notion: WorkspaceSync = {
  title: 'Notion',
  run(store, context, options) {
    if (!context.principal || context.principal.kind === 'public')
      throw new Error('Connect an account to sync its workspace');
    if (!context.document)
      throw new Error('The integration API description is unavailable');

    return syncNotionWorkspace(
      store,
      {
        subject: context.subject,
        platform: context.platform,
        proxyOrigin: context.proxyOrigin,
        principal: context.principal,
        connectionId: context.connectionId,
        document: context.document,
        querySelection: context.querySelection,
        schema: context.schema,
      },
      options,
    );
  },
};

/** The workspace sync for this catalog document, if a lens covers it. */
export function workspaceSyncFor(document: unknown): WorkspaceSync | undefined {
  return supportsNotionWorkspace(document) ? notion : undefined;
}
