// @wc-ignore-file
/**
 * Saved filters ("rules"): table Views under a collection table that carry a
 * `syncable-source-config` of kind `rule`. Each one says what part of the
 * provider collection the table syncs.
 *
 * Ported from atomic-server #2865 (`PluginRuns/syncableRules.ts` and
 * `nextRuleRun` in `BuiltinSyncablesApp.tsx`), where the data browser
 * resolved them with `@tomic/lib`. Here the frame resolves them through the
 * drive-app `store`, which already scopes every read to this app's drive, so
 * the drive and same-server checks of the original are the host's job.
 *
 * Not ported: the live invalidation (`subscribe`) of a resolved rule. The
 * frame module re-reads the rule before each write of a run (`assertRun`),
 * which catches a changed definition at the next page.
 */
import {
  parseReadSelection,
  readSelectionKey,
  type OriginRecord,
  type ReadSelection,
} from 'syncables/browser';
import { entitySourceKey, ruleSourceKey } from './builtinSyncIdentity.js';
import type {
  SyncableRuleConfig,
  SyncableRuleContext,
  SyncableRuleRun,
} from './hostTypes.js';
import { parseSyncableSourceKey } from './parseSourceKey.js';
import {
  parseSyncableSourceConfig,
  sourceConfigMatchesKey,
} from './syncableSource.js';
import type { SyncablePrincipal } from './sourceKey.js';
import { syncablesSchema } from './syncablesTerms.js';
import { isPlainObject } from './util.js';

const P = 'https://atomicdata.dev/properties/';
const core = {
  parent: P + 'parent',
  isA: P + 'isA',
  localId: P + 'localId',
  name: P + 'name',
};
const VIEW_CLASS = 'https://atomicdata.dev/classes/View';
const TABLE_VIEWS = P + 'table-views';
const p = syncablesSchema.properties;
const c = syncablesSchema.classes;

/** At most this many saved filters are read from one table. */
export const MAX_SAVED_FILTERS = 100;

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 65_536;
const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

export interface RuleResource {
  subject: string;
  error?: unknown;
  get(property: string): unknown;
}

export interface RuleStore {
  getResource(subject: string): Promise<RuleResource>;
  query(args: {
    property: string;
    value: string;
    filters?: { property: string; value: string }[];
    page?: number;
    pageSize?: number;
  }): Promise<string[]>;
}

export interface RuleScope {
  table: string;
  tableKey: string;
  proxyOrigin: string;
  platform: string;
  principal: SyncablePrincipal;
  resource: string;
}

export function parseSyncableRuleConfig(raw: unknown): SyncableRuleConfig {
  if (
    !isPlainObject(raw) ||
    raw.version !== 3 ||
    raw.kind !== 'rule' ||
    !text(raw.resource) ||
    !text(raw.ruleKey) ||
    Object.keys(raw).some(
      key =>
        !['version', 'kind', 'resource', 'definition', 'ruleKey'].includes(key),
    )
  )
    throw new Error('Invalid saved Sync filter definition');
  const definition = parseReadSelection(raw.definition);
  if (definition.resource !== raw.resource)
    throw new Error('The saved filter has a different resource type');
  if (readSelectionKey(definition) !== raw.ruleKey)
    throw new Error('The saved filter key does not match its definition');

  return {
    version: 3,
    kind: 'rule',
    resource: raw.resource,
    ruleKey: raw.ruleKey,
    definition,
  };
}

export function parseSyncableRuleRun(
  raw: unknown,
): SyncableRuleRun | undefined {
  if (raw === undefined) return;
  if (
    !isPlainObject(raw) ||
    !text(raw.generation) ||
    !text(raw.runId) ||
    typeof raw.startOrder !== 'number' ||
    !Number.isSafeInteger(raw.startOrder) ||
    raw.startOrder < 0 ||
    Object.keys(raw).some(
      key => !['generation', 'runId', 'startOrder'].includes(key),
    )
  )
    throw new Error('Invalid Sync filter run generation');

  return {
    generation: raw.generation,
    runId: raw.runId,
    startOrder: raw.startOrder,
  };
}

export function readSyncableRuleStatus(raw: unknown): Record<
  string,
  unknown
> & {
  paused?: boolean;
  enabled?: boolean;
  run?: SyncableRuleRun;
} {
  if (raw === undefined) return {};
  if (
    !isPlainObject(raw) ||
    (raw.paused !== undefined && typeof raw.paused !== 'boolean') ||
    (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
  )
    throw new Error('Invalid Sync filter status');

  return {
    ...raw,
    ...(raw.run === undefined ? {} : { run: parseSyncableRuleRun(raw.run) }),
  };
}

const sameSubject = (left: unknown, right: string) =>
  typeof left === 'string' && left.split('?')[0] === right.split('?')[0];

/** The rule, if `view` is a valid saved filter of this table; else undefined. */
function ruleOf(view: RuleResource, scope: RuleScope) {
  if (view.error) return;
  if (
    !sameSubject(view.get(core.parent), scope.table) ||
    !list(view.get(core.isA)).includes(VIEW_CLASS)
  )
    return;
  const raw = view.get(p['syncable-source-config']);
  if (!isPlainObject(raw) || raw.kind !== 'rule') return;
  const config = parseSyncableRuleConfig(raw);
  if (config.resource !== scope.resource) return;
  const viewKey = ruleSourceKey(scope.tableKey, config.ruleKey);
  if (
    view.get(p['syncable-source-key']) !== viewKey ||
    view.get(core.localId) !== 'syncables:node:' + encodeURIComponent(viewKey)
  )
    return;

  return config;
}

/** The saved filters of a collection table, in its tab order. */
export async function savedFilters(
  store: RuleStore,
  scope: RuleScope,
): Promise<{ subject: string; name: string }[]> {
  const table = await store.getResource(scope.table);
  if (table.error) throw new Error('The table cannot be read');
  const views = list(table.get(TABLE_VIEWS)).slice(0, MAX_SAVED_FILTERS);
  const found: { subject: string; name: string }[] = [];

  for (const subject of views) {
    const view = await store.getResource(subject);
    let config: SyncableRuleConfig | undefined;

    try {
      config = ruleOf(view, scope);
    } catch {
      // A broken saved filter is skipped here; opening it reports why.
      continue;
    }

    if (!config) continue;
    const name = view.get(core.name);
    found.push({
      subject: view.subject,
      name: typeof name === 'string' && name ? name : 'Saved filter',
    });
  }

  return found;
}

export interface ResolvedRule extends SyncableRuleContext {
  origins: OriginRecord[];
}

/** Reads a saved filter and the source rows its definition starts from. */
export async function resolveRule(
  store: RuleStore,
  scope: RuleScope,
  subject: string,
): Promise<ResolvedRule> {
  const table = await store.getResource(scope.table);
  if (table.error) throw new Error('The table cannot be read');
  if (!list(table.get(TABLE_VIEWS)).some(value => sameSubject(value, subject)))
    throw new Error('Select a saved Sync filter from this collection');
  const view = await store.getResource(subject);
  const config = ruleOf(view, scope);
  if (!config)
    throw new Error('Select a saved Sync filter from this collection');

  const origins: OriginRecord[] = [];
  const seen = new Set<string>();

  const walk = async (selection: ReadSelection): Promise<void> => {
    if (selection.source.kind === 'fanout') return walk(selection.source.from);
    if (selection.source.kind !== 'related') return;
    const saved = selection.source.origin;
    if (seen.has(saved.entity.key)) return;
    seen.add(saved.entity.key);
    const key = entitySourceKey({
      proxyOrigin: scope.proxyOrigin,
      platform: scope.platform,
      principal: scope.principal,
      entityIdentity: saved.entity,
    });
    const rows = await store.query({
      property: p['syncable-source-key'],
      value: key,
      page: 0,
      pageSize: 2,
    });
    if (rows.length !== 1)
      throw new Error('The filter source entity is unknown or ambiguous');
    const row = await store.getResource(rows[0]);
    if (row.error) throw new Error('The filter source entity cannot be read');
    const rawKey = row.get(p['syncable-source-key']);
    const parsedKey = parseSyncableSourceKey(rawKey);
    const parsed = parseSyncableSourceConfig(
      row.get(p['syncable-source-config']),
    );
    if (
      parsedKey.version !== 3 ||
      parsedKey.kind !== 'record' ||
      parsed.version !== 3 ||
      parsed.kind !== 'record' ||
      rawKey !== key ||
      !sourceConfigMatchesKey(parsed, parsedKey, key) ||
      !parsed.entityIdentity ||
      !parsed.record ||
      parsed.resource !== saved.entity.resource ||
      parsed.entityIdentity.key !== saved.entity.key
    )
      throw new Error('The filter source entity identity changed');
    origins.push({
      entity: parsed.entityIdentity,
      record: parsed.record,
      context: parsed.context ?? {},
      ...(parsed.read ? { read: parsed.read } : {}),
    } as OriginRecord);
  };

  await walk(config.definition);

  return {
    subject: view.subject,
    key: config.ruleKey,
    resource: config.resource,
    definition: config.definition,
    origins,
  };
}

/**
 * A new run stamp for a saved filter. Its `startOrder` is later than any run
 * this filter recorded, and not earlier than now.
 */
export async function nextRuleRun(
  store: RuleStore,
  rule: string,
  previous: SyncableRuleRun | undefined,
  now = Date.now(),
): Promise<SyncableRuleRun> {
  let floor = previous?.startOrder ?? 0;
  const runs = await store.query({
    property: core.parent,
    value: rule,
    filters: [{ property: core.isA, value: c['syncable-sync-run'] }],
  });

  for (const subject of runs) {
    const run = await store.getResource(subject);
    const saved = run.get(p['syncable-sync-run']);
    if (
      isPlainObject(saved) &&
      typeof saved.startOrder === 'number' &&
      Number.isSafeInteger(saved.startOrder)
    )
      floor = Math.max(floor, saved.startOrder);
  }

  const startOrder = Math.max(now, floor + 1);
  if (!Number.isSafeInteger(startOrder))
    throw new Error('The Sync run order cannot be advanced safely');

  return {
    generation: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    startOrder,
  };
}

/** Same subject, ignoring a drive hint. Exported for the entry point. */
export { sameSubject };
