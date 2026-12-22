// @wc-ignore-file
/**
 * Types this module shares with whoever prepares its context. They used to
 * be imported from the data browser (atomic-server #2865); the module now
 * owns them.
 */
import type {
  BoundCollection,
  CollectionNavigation,
  OriginRecord,
  QuerySelection,
  ReadSelection,
} from 'syncables/browser';
import type { SyncablePrincipal } from './builtinSyncIdentity.js';
import type {
  LegacySyncableSourceKey,
  SyncableSourceKey,
} from './syncableSource.js';

export interface ViewQuery {
  property?: string;
  value?: string;
  filters: { property: string; value: string }[];
  sortBy?: string;
  sortDesc: boolean;
  pageSize: number;
  page?: number;
}

export interface ConnectionReference {
  connectionId: string;
  platform: string;
  label?: string;
  canReconnect?: boolean;
}

/** The fields of a host request this module fills in. */
export interface HostRequest {
  parent?: string;
  isA?: string[];
  propVals?: Record<string, unknown>;
  platform?: string;
  connectionId?: string;
  method?: string;
  body?: string;
  path?: string;
  readProgress?: 'page';
}

export interface SyncableRuleConfig {
  version: 3;
  kind: 'rule';
  resource: string;
  definition: ReadSelection;
  ruleKey: string;
}

export type SyncableRuleRun = {
  generation: string;
  runId: string;
  startOrder: number;
};

export interface SyncableRuleContext {
  subject: string;
  key: string;
  resource: string;
  definition: ReadSelection;
  run?: SyncableRuleRun;
  /** The saved source rows a `related` definition starts from. */
  origins?: readonly OriginRecord[];
}

export interface SyncableApiSchema {
  published?: true;
  classes: Record<string, string>;
  properties: Record<string, string>;
  resourceProperties?: Record<string, Record<string, string>>;
  requiredProperties?: Record<string, string[]>;
  requiredFields?: Record<string, string[]>;
}

export interface FlatMigrationBlock {
  principal: SyncablePrincipal;
  resource: string;
  message: string;
}

export interface SyncableFlatAdoptionRule {
  tableSourceKey: string;
  definition: ReadSelection;
  label: string;
}

interface PickerTable {
  resource: string;
  title: string;
  table?: string;
  ruleSubjects: string[];
}

export interface SyncablePickerSource extends PickerTable {
  collections: string[];
  groups?: (PickerTable & { property: string })[];
}

export interface SyncablePrincipalAppRef {
  subject: string;
  principal: SyncablePrincipal;
  connectionId?: string;
  name: string;
}

export interface SyncAppContext {
  subject: string;
  drive: string;
  platform: string;
  proxyOrigin: string;
  kind: 'platform' | 'principal' | 'collection' | 'legacy';
  resource?: string;
  rule?: SyncableRuleContext;
  mode?: 'public';
  principal?: SyncablePrincipal;
  connectionId?: string;
  principalApp?: string;
  collection?: BoundCollection;
  navigation?: CollectionNavigation;
  sourceKey?: string;
  parentRecord?: {
    resource: string;
    record: Record<string, unknown>;
    context?: Record<string, string>;
    identity: SyncableSourceKey;
  };
  legacySource?: LegacySyncableSourceKey;
  document?: unknown;
  querySelection?: QuerySelection;
  apiSchema?: SyncableApiSchema;
  selection?: string;
  clientContext?: string;
  worker?: boolean;
  proxyTransport: 'host';
  schema: {
    classes: Record<string, string>;
    properties: Record<string, string>;
  };
}

/**
 * Host capabilities a newer atomic-server adds for document bodies and
 * files. All of them are feature-detected: on a host without one, the part
 * of a sync that needs it is skipped and reported, never guessed.
 */
export interface HostDocuments {
  /** A resource's document body as Markdown; `''` when it has none. */
  getMarkdown(subject: string): Promise<string>;
  /** The body with a version of it, on a host that has `ifVersion`. */
  read?(subject: string): Promise<{ markdown: string; version: string }>;
  /**
   * Replaces a resource's whole document body with this Markdown. With
   * `ifVersion` only when the body is still the one `read` answered;
   * otherwise it fails with the code `conflict` and writes nothing.
   */
  setMarkdown(
    subject: string,
    markdown: string,
    options?: { ifVersion?: string },
  ): Promise<void>;
}

export interface HostFiles {
  /** The host downloads an https URL into an Atomic File under `parent`. */
  importFromUrl(args: {
    url: string;
    parent: string;
    filename?: string;
    mimeType?: string;
  }): Promise<{ subject: string }>;
}

/** A resource as a view frame's `store` hands it out. */
export interface HostResource {
  subject: string;
  error?: undefined;
  get(property: string): unknown;
  set(property: string, value: unknown): unknown;
  remove(property: string): unknown;
  hasClasses(...classes: string[]): boolean;
  save(): Promise<unknown>;
  /** Feature-detected: a host that lets a frame delete what it may write. */
  destroy?(): Promise<unknown>;
}

/** What a workspace sync (`workspaceSync.ts`) needs of the host's `store`. */
export interface WorkspaceStore {
  query(args: {
    property: string;
    value: string;
    page?: number;
    pageSize?: number;
  }): Promise<string[]>;
  getResource(subject: string): Promise<HostResource>;
  getMany(
    subjects: string[],
  ): Promise<(HostResource | { subject: string; error: string })[]>;
  newResource(args: {
    parent: string;
    isA: string[];
    propVals: Record<string, unknown>;
  }): Promise<HostResource>;
  proxy: {
    request(args: {
      platform: string;
      connectionId?: string;
      path: string;
      method: string;
      query: Record<string, string>;
      body?: string;
    }): Promise<{
      status: number;
      headers: Record<string, string>;
      body: unknown;
    }>;
  };
  documents?: HostDocuments;
  files?: HostFiles;
}
