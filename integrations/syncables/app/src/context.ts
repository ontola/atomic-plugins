// @wc-ignore-file
/**
 * The frame prepares its own `SyncAppContext`. In atomic-server #2865 the
 * data browser did this (`builtinSyncablesProfile.ts`, `syncAppContext`)
 * and handed it over through a Syncables-only `getContext` op. Here it is
 * read from what any drive app gets: the table it is pointed at
 * (`store.getData()`), that table's saved source binding, and the public
 * catalog document of its platform.
 *
 * Only the published Syncables terms are read (Michiel, 15 Dec 2026): the
 * binding is on the fixed `https://atomicdata.dev/syncables/v1` properties,
 * and the row vocabulary is derived from the document (`publishedSchema.ts`).
 * A table bound with drive-local terms has no binding here.
 *
 * Three pages (Michiel, 17 Dec 2026, atomic-server#2972):
 * - a Platform (`preparePlatformContext`), the resource core's Connect button
 *   creates in the drive root, named by its `platform-id`;
 * - a Principal under it (`preparePrincipalContext`), one connected account;
 * - a collection table under that (`prepareSyncContext`, `kind:
 *   'collection'`) and its saved filters (`rules.ts`): the one named by
 *   `options.rule`, or the only one there is.
 * Not covered: flat adoption.
 */
import yaml from 'js-yaml';
import type { OpenApiDocument, QuerySelection } from 'syncables/browser';
import type { SyncAppViewContext } from './builtinSyncApp.js';
import { publishedPlatform } from './publishedSchema.js';
import { resolveRule, savedFilters, type RuleStore } from './rules.js';
import {
  parseSyncableSourceConfig,
  parseSyncableSourceKey,
  sourceConfigMatchesKey,
} from './syncableSource.js';
import { syncablesSchema } from './syncablesTerms.js';
import { isPlainObject } from './util.js';

/** The part of a drive app's `store` the context is read from. */
export interface ContextStore extends Pick<RuleStore, 'query'> {
  getData(): Promise<
    | { table: string; rowClass?: string; view?: string; resource?: undefined }
    | { resource: string; table?: undefined }
    | undefined
  >;
  /** This app's subject (`store.getApp()`). */
  getApp?(): Promise<string>;
  getResource(subject: string): Promise<{
    subject: string;
    error?: unknown;
    get(property: string): unknown;
  }>;
  proxy?: {
    /**
     * The public catalog document of a platform, from the integration proxy
     * the person configured. Feature-detected: a host without it cannot run
     * this app yet.
     */
    document?(args: {
      platform: string;
    }): Promise<{ text: string; selection?: string }>;
    /** The proxy in use and the services it offers. Feature-detected. */
    platforms?(): Promise<{
      origin: string;
      platforms: { id: string; name: string; description?: string }[];
    }>;
  };
}

/** The YAML the proxy serves; JSON is YAML too. */
function parseDocument(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;

  try {
    return yaml.load(text, { schema: yaml.JSON_SCHEMA });
  } catch {
    return undefined;
  }
}

/** The optional query selection; a broken one is ignored, not fatal. */
function parseSelection(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function validDocument(value: unknown): OpenApiDocument {
  if (
    !isPlainObject(value) ||
    !isPlainObject(value.paths) ||
    !Array.isArray(value.servers)
  )
    throw new Error('The integration catalog returned no OpenAPI document');

  return value as unknown as OpenApiDocument;
}

export async function prepareSyncContext(
  store: ContextStore,
  options: { rule?: string; table?: string } = {},
): Promise<SyncAppViewContext & { savedFilters?: SavedFilter[] }> {
  const data = options.table ? { table: options.table } : await store.getData();
  if (!data?.table) throw new Error('This app is not pointed at a table');

  const table = await store.getResource(data.table);
  if (table.error) throw new Error(`The table cannot be read: ${table.error}`);

  const p = syncablesSchema.properties;
  const raw = table.get(p['syncable-source-key']);
  if (raw === undefined)
    throw new Error('This table has no Syncables source binding');

  const key = parseSyncableSourceKey(raw);
  if (key.version === 1)
    throw new Error(
      'This table uses an old Syncables binding. Set the collection up again.',
    );
  const config = parseSyncableSourceConfig(
    table.get(p['syncable-source-config']),
  );
  if (typeof raw !== 'string' || !sourceConfigMatchesKey(config, key, raw))
    throw new Error(
      'The Sync configuration does not match its source identity',
    );
  if (key.kind === 'record')
    throw new Error('Open a collection to sync its records');
  if (
    key.version === 2 &&
    key.kind === 'collection' &&
    !config.collection &&
    !config.navigation
  )
    throw new Error('The collection has no saved binding');

  const { document, querySelection, apiSchema } = await loadPlatform(
    store,
    key.platform,
  );

  const app = await store.getApp?.();
  const appSubject = typeof app === 'string' && app ? app : undefined;
  let rule: Awaited<ReturnType<typeof resolveRule>> | undefined;
  let filters: SavedFilter[] | undefined;

  if (key.version === 3 && key.kind === 'collection' && config.version === 3) {
    const scope = {
      table: data.table,
      tableKey: raw,
      proxyOrigin: key.proxyOrigin,
      platform: key.platform,
      principal: config.principal,
      resource: config.resource,
    };
    filters = await savedFilters(store, scope);
    const chosen =
      options.rule && filters.some(filter => filter.subject === options.rule)
        ? options.rule
        : filters.length === 1
          ? filters[0].subject
          : undefined;
    if (chosen) rule = await resolveRule(store, scope, chosen);
  }

  return {
    subject: data.table,
    // The frame never names its drive; the host scopes every read and write.
    drive: '',
    proxyTransport: 'host',
    schema: {
      classes: { ...syncablesSchema.classes },
      properties: { ...syncablesSchema.properties },
    },
    platform: key.platform,
    proxyOrigin: key.proxyOrigin,
    kind: key.kind,
    principal: config.principal,
    connectionId: config.connectionId,
    collection: config.collection,
    navigation: config.navigation,
    sourceKey: raw,
    ...(config.version === 3 ? { resource: config.resource } : {}),
    ...(config.principal.kind === 'public' ? { mode: 'public' as const } : {}),
    ...(config.principal.kind === 'authenticated' &&
    config.principal.clientContext
      ? { clientContext: config.principal.clientContext }
      : {}),
    document,
    ...(querySelection ? { querySelection } : {}),
    apiSchema,
    collectionsNeedPreparation: false,
    ...(appSubject ? { appSubject } : {}),
    ...(rule ? { rule } : {}),
    ...(filters ? { savedFilters: filters } : {}),
  };
}

/** A platform's catalog document, its query selection and its row schema. */
async function loadPlatform(store: ContextStore, platform: string) {
  const fetchDocument = store.proxy?.document;
  if (!fetchDocument)
    throw new Error(
      'This Atomic Server cannot give apps an integration catalog document yet',
    );
  const catalog = await fetchDocument({ platform });
  const document = validDocument(parseDocument(catalog?.text));
  const selection = parseSelection(catalog?.selection);
  const querySelection = isPlainObject(selection)
    ? (selection as unknown as QuerySelection)
    : undefined;

  return {
    document,
    querySelection,
    apiSchema: publishedPlatform(
      platform,
      document as unknown as Record<string, unknown>,
    ).schema,
  };
}

const base = (context: {
  subject: string;
  platform: string;
  proxyOrigin: string;
  kind: 'platform' | 'principal';
}) => ({
  ...context,
  // The frame never names its drive; the host scopes every read and write.
  drive: '',
  proxyTransport: 'host' as const,
  schema: {
    classes: { ...syncablesSchema.classes },
    properties: { ...syncablesSchema.properties },
  },
  collectionsNeedPreparation: false,
});

/**
 * A Platform's page: its accounts, and "Add account". Principals are created
 * under the Platform, which core lets the Installation's agent write.
 */
export async function preparePlatformContext(
  store: ContextStore,
  subject: string,
): Promise<SyncAppViewContext> {
  const resource = await store.getResource(subject);
  if (resource.error)
    throw new Error(`The service cannot be read: ${resource.error}`);
  const id = resource.get(syncablesSchema.properties['platform-id']);
  if (typeof id !== 'string' || !id)
    throw new Error('This service names no platform id');
  const list = store.proxy?.platforms;
  if (!list)
    throw new Error('This Atomic Server cannot list integration services yet');
  const { origin, platforms } = await list();
  if (!platforms.some(platform => platform.id === id))
    throw new Error(`The integration proxy at ${origin} does not offer ${id}`);
  const { document, querySelection, apiSchema } = await loadPlatform(store, id);
  const app = await store.getApp?.();

  return {
    ...base({ subject, platform: id, proxyOrigin: origin, kind: 'platform' }),
    ...(typeof app === 'string' && app ? { appSubject: app } : {}),
    document,
    ...(querySelection ? { querySelection } : {}),
    apiSchema,
  };
}

/** A Principal's page: its Collections, and a picker to add one. */
export async function preparePrincipalContext(
  store: ContextStore,
  subject: string,
): Promise<SyncAppViewContext> {
  const resource = await store.getResource(subject);
  if (resource.error)
    throw new Error(`The account cannot be read: ${resource.error}`);
  const config = parseSyncableSourceConfig(
    resource.get(syncablesSchema.properties['syncable-source-config']),
  );
  if (config.version !== 2)
    throw new Error('This account has no Syncables source binding');
  const { document, querySelection, apiSchema } = await loadPlatform(
    store,
    config.platform,
  );
  const app = await store.getApp?.();

  return {
    ...base({
      subject,
      platform: config.platform,
      proxyOrigin: config.proxyOrigin,
      kind: 'principal',
    }),
    principal: config.principal,
    ...(config.connectionId ? { connectionId: config.connectionId } : {}),
    ...(config.principal.kind === 'public' ? { mode: 'public' as const } : {}),
    ...(config.principal.kind === 'authenticated' &&
    config.principal.clientContext
      ? { clientContext: config.principal.clientContext }
      : {}),
    ...(typeof app === 'string' && app ? { appSubject: app } : {}),
    document,
    ...(querySelection ? { querySelection } : {}),
    apiSchema,
  };
}

export interface SavedFilter {
  subject: string;
  name: string;
}
