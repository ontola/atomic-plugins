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
