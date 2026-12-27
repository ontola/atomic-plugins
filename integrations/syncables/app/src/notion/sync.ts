// @wc-ignore-file
/**
 * A whole Notion workspace, both ways, through the catalog document.
 *
 * One run, `syncNotionWorkspace`, for one connected account (a Principal):
 *
 * 1. **People.** `GET /users` into a People table. A person a page names who
 *    is not listed (a bot, or a connection without the user capability)
 *    still gets a row, from what the page says about them.
 * 2. **Data sources.** Each one is its own Atomic table, with a Class and one
 *    Property per column, keyed by the column's stable id
 *    (`runtimeTables.ts`, `lens.ts`).
 * 3. **Edits made in Atomic** go to Notion first: a new row as `POST /pages`,
 *    a changed cell as `PATCH /pages/{id}`, a changed body as
 *    `PATCH /pages/{id}/markdown`. Each follows a fresh read of the page
 *    (the catalog's `readVerify` write precondition).
 * 4. **Rows.** Every page of each data source (later runs: the pages edited
 *    since the last run), read by the Syncables reader, which interprets
 *    the page's properties against its data source (Runtime Schemas).
 * 5. **Pages outside data sources** into a Pages folder, a page under its
 *    parent page.
 * 6. **Relations** between rows, once every row exists: first the ones made
 *    in Atomic that waited for a new row's page, then the ones from Notion.
 * 7. **Content.** A page's Markdown becomes the row's document body, with
 *    its Notion-hosted files copied into Atomic; fetched again only when
 *    the page's `last_edited_time` changed.
 *
 * Per cell three values are compared (`applyPage`): what the row holds, what
 * the last sync left there, and what Notion holds. Changed only in Atomic, it
 * stays until Notion has it; changed in both, Notion wins and the run says so.
 *
 * It takes a store and a context, and renders nothing: the account's page
 * runs it in its frame, and `background.ts` on the server. One run of an
 * account at a time (`lease.ts`).
 * Every provider call goes through `store.proxy.request`, paced to Notion's
 * documented 3 requests a second, and waits out a 429's `Retry-After`.
 *
 * A host without `store.documents` or `store.files` (an older atomic-server)
 * syncs everything else and says what it left out.
 */
import {
  bindCollection,
  deriveRuntimeClass,
  prepareDocument,
  readRuntimeMembers,
  readSelection,
  resolveEntityIdentity,
  runtimeSchemasOf,
  type OpenApiDocument,
  type QuerySelection,
  type RuntimeSchema,
  type Transport,
} from 'syncables/browser';
import {
  entitySourceKey,
  sourceConfigFingerprint,
  type SyncablePrincipal,
} from '../builtinSyncIdentity.js';
import type { HostResource, WorkspaceStore } from '../hostTypes.js';
import { SyncBusyError, takeLease, type Lease } from '../lease.js';
import {
  atomic,
  createNodes,
  ensureRuntimeTable,
  same,
  type BoundColumn,
  type RuntimeTable,
} from '../runtimeTables.js';
import { isPlainObject } from '../util.js';
import {
  dataSourceTitle,
  dateOnlyIn,
  endColumn,
  notionColumns,
  pageTitle,
  readValues,
  writeValue,
  type FileReference,
  type NotionColumn,
  type OptionChoice,
  type WriteValue,
} from './lens.js';
import {
  fileName,
  fileUrls,
  forAtomic,
  fromNotion,
  hasUnknownTag,
  normalizeMarkdown,
  readPageMarkdown,
  rewriteUrls,
  toNotion,
} from './markdown.js';

type Json = Record<string, unknown>;

export interface WorkspaceSyncContext {
  /** The Principal: everything synced lives under it. */
  subject: string;
  platform: string;
  proxyOrigin: string;
  principal?: SyncablePrincipal;
  connectionId?: string;
  document?: OpenApiDocument;
  querySelection?: QuerySelection;
  /** The published Syncables terms (`syncablesTerms.ts`). */
  schema: {
    classes: Record<string, string>;
    properties: Record<string, string>;
  };
}

export interface WorkspaceSyncOptions {
  /** Read every page, and look for removed ones. Default: when the last full run is a day old. */
  full?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The least time between two provider requests. Notion: 3 a second. */
  minIntervalMs?: number;
  onProgress?: (message: string) => void;
  /** Who runs this: the same for every run of one page. Default: this call. */
  owner?: string;
  /** The host's claim on the account, asked again while the run goes on. */
  claim?: () => Promise<boolean>;
  /**
   * Unix milliseconds. The run stops cleanly once this has passed, between
   * two pages, and reports `more`; the next run goes on where it stopped.
   */
  deadline?: number;
}

export interface WorkspaceSyncSummary {
  added: number;
  changed: number;
  unchanged: number;
  removed: number;
  /** Edits made in Atomic that Notion now has. */
  pushed: number;
  /** Pages whose content was fetched. */
  bodies: number;
  tables: number;
  /** Edits Notion did not get, because it had changed too; Notion's version was kept. */
  conflicts: string[];
  warnings: string[];
  incomplete: boolean;
  /** The run stopped at its deadline with work left: run again soon. */
  more?: boolean;
  full: boolean;
  lastStart: string;
  lastSuccess?: string;
  error?: string | null;
}

/** What the sync remembers on a row between runs. */
interface RowState {
  v: 1;
  page: string;
  dataSource?: string;
  /** The page's `last_edited_time` when its properties were last read. */
  edited?: string;
  /** What the sync last left in each Property; a cell that differs was edited in Atomic. */
  baseline: Record<string, unknown>;
  /** Notion's own value, where the host gives it back differently. */
  given?: Record<string, unknown>;
  body?: BodyState;
  /** Files already copied into Atomic: stable URL to File subject. */
  files?: Record<string, string>;
  /** The page could not be read on its own (not shared any more). */
  unavailable?: true;
  /**
   * Relation cells that named a page without a row yet, by Property: page
   * ids. Kept until the run that links them, so a run that stops at its
   * deadline loses none.
   */
  links?: Record<string, string[]>;
  /** The `edited` whose content could not be read. */
  bodyFailed?: string;
  /** When to try that content again, and how often it has failed. */
  bodyRetry?: { at: number; tries: number };
}

interface BodyState {
  /** The page's `last_edited_time` when its content was last read. */
  edited: string;
  /** Fingerprint of the body as Atomic gave it back after the sync set it. */
  hash: string;
  /** Fingerprint of Notion's Markdown as last read. Without it, nothing is sent. */
  remote?: string;
  /**
   * When to read the content once more: `last_edited_time` is rounded to the
   * minute, so content read in that minute may have changed after the read.
   */
  recheckAt?: number;
  /**
   * `missing`: a file could not be copied, the content still links to Notion.
   * Absent on a body that 0.3.0 stored, which did not say: such a body is
   * looked at once more when it may hold files (it is not `pushable` then).
   */
  files?: 'settled' | 'missing';
  /** Whether an edit of the body may replace the page's content in Notion. */
  pushable: boolean;
  /** Why not. */
  reason?: string;
}

/**
 * On a row a person added, in the place of its state: a page for it was asked
 * for, and whether Notion made it is not known yet.
 */
interface Creating {
  since: string;
  title: string;
  /** What was sent: the baseline, once the page is found. */
  baseline: Record<string, unknown>;
  /** Fingerprints of the content, as Atomic holds it and as Notion was sent it. */
  body?: { hash: string; print: string };
}

interface TableState {
  v: 1;
  /** The start of the last read of this data source that reached its end. */
  since?: string;
  lastFull?: string;
  /** The run (its start) that finished this table: its later slices skip it. */
  done?: string;
  /** A read of this table that has begun and not reached its end. */
  progress?: TableProgress;
}

/**
 * Where a table's read is, so that a call that stops at its deadline, or is
 * killed, goes on from here instead of from the start.
 */
interface TableProgress {
  /** When the read began: the table's next `since`. */
  began: string;
  /** Rows looked at for edits made in Atomic: the last one's subject, `true` for all. */
  pushed?: string | true;
  /** The listing asks for pages edited since then; absent, for every page. */
  since?: string;
  /** Notion's cursor for the window of the listing the read is at. */
  cursor?: string;
  /** Pages of that window already applied. */
  skip?: number;
  /** The listing reached its end. */
  listed?: true;
  /** A page was not saved: `since` stays, so the next run reads it again. */
  failed?: true;
  /** Which rows the listing has shown so far, of a listing of every page. */
  seen?: PackedSeen;
}

/** A set of page ids as bits over the table's sorted page ids. */
interface PackedSeen {
  count: number;
  hash: string;
  bits: string;
}

function packSeen(ids: string[], seen: Set<string>): PackedSeen {
  let bits = '';

  for (let i = 0; i < ids.length; i += 4) {
    let nibble = 0;
    for (let j = 0; j < 4 && i + j < ids.length; j++)
      if (seen.has(ids[i + j]!)) nibble |= 1 << j;
    bits += nibble.toString(16);
  }

  return {
    count: ids.length,
    hash: sourceConfigFingerprint(ids.join('\n')),
    bits,
  };
}

/** The set, or nothing when the table's rows are not the ones it was packed over. */
function unpackSeen(
  packed: PackedSeen | undefined,
  ids: string[],
): Set<string> | undefined {
  if (
    !packed ||
    packed.count !== ids.length ||
    packed.hash !== sourceConfigFingerprint(ids.join('\n'))
  )
    return undefined;

  return new Set(
    ids.filter(
      (_, i) => (parseInt(packed.bits[i >> 2] ?? '0', 16) >> (i & 3)) & 1,
    ),
  );
}

/** Whether the body may still link to files that were never copied. */
const filesOpen = (body: BodyState): boolean =>
  body.files === 'missing' || (!body.files && !body.pushable);

/**
 * The row's content is older than its properties or misses a file, and reading
 * it has not failed, or failed long enough ago to try again.
 */
const bodyDue = (state: RowState, at: number, retry = false): boolean =>
  !!state.edited &&
  !state.unavailable &&
  (state.body?.edited !== state.edited ||
    !state.body.remote ||
    filesOpen(state.body) ||
    at >= (state.body.recheckAt ?? Infinity)) &&
  (retry ||
    state.bodyFailed !== state.edited ||
    at >= (state.bodyRetry?.at ?? 0));

/** `last_edited_time` is rounded to the minute, so a run reads a little further back. */
const OVERLAP = 2 * 60 * 1000;

/**
 * Not again every few minutes: after a quarter of an hour, then twice as long
 * each time, up to a day. A full run tries at once.
 */
function retryLater(
  state: RowState,
  edited: string,
  at: number,
): Pick<RowState, 'bodyFailed' | 'bodyRetry'> {
  const tries =
    state.bodyFailed === edited ? (state.bodyRetry?.tries ?? 0) + 1 : 1;

  return {
    bodyFailed: edited,
    bodyRetry: {
      tries,
      at: at + Math.min(DAY, BODY_RETRY * 2 ** Math.min(tries - 1, 10)),
    },
  };
}

/** The body, known to be what Notion held at `readAt`. */
function bodyAt(body: BodyState, edited: string, readAt: number): BodyState {
  const settled = Date.parse(edited) + OVERLAP;
  const next = { ...body, edited };
  if (readAt < settled) next.recheckAt = settled;
  else delete next.recheckAt;

  return next;
}

/** Notion's Markdown to compare later: a hosted file's URL is signed anew per read. */
const markdownPrint = (markdown: string): string =>
  sourceConfigFingerprint(
    normalizeMarkdown(
      rewriteUrls(
        markdown,
        new Map(fileUrls(markdown).map(url => [url, url.split('?')[0]!])),
      ),
    ),
  );

/**
 * How far before `Creating.since` a page may say it was made: the minute it
 * is rounded to, and clocks that differ.
 */
const CREATED_MARGIN = 10 * 60 * 1000;
/** Not found this soon after it was asked for, a page may still turn up. */
const CREATE_WAIT = 2 * 60 * 1000;

/** A content read that failed is tried again after this long, doubling up to a day. */
const BODY_RETRY = 15 * 60 * 1000;
/** List requests per window: its pages are applied before the next is asked for. */
const WINDOW_REQUESTS = 1;

const DAY = 24 * 60 * 60 * 1000;
/**
 * A listing in a fixed order, so that a cursor kept between two calls goes
 * on where it was: a page's creation time never changes.
 */
const LISTING_ORDER = {
  sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
};
/** The most pages one run reads on their own to learn why a query no longer lists them. */
const MAX_ABSENCE_CHECKS = 50;
const JSON_DATATYPE = 'https://atomicdata.dev/datatypes/json';
const FOLDER = 'https://atomicdata.dev/classes/Folder';
const USERS = 'users';

const messageOf = (error: unknown): string =>
  String((error as { message?: unknown } | null)?.message ?? error);

/** The host's code for a call that failed, such as `rate-limited`. */
const codeOf = (error: unknown): unknown =>
  (error as { code?: unknown } | null)?.code;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

/** Nothing in it, however the host says so. */
const blank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && !value.length);

type Column = BoundColumn<NotionColumn>;

/** Whether two values of a column are the same to a person. */
function alike(column: Column, left: unknown, right: unknown): boolean {
  const plain = (value: unknown) =>
    column.spec.kind === 'boolean'
      ? value === true
      : column.property === atomic.name
        ? (text(value) ?? 'Untitled')
        : blank(value)
          ? undefined
          : value;

  return same(plain(left), plain(right));
}

const trashed = (page: Json): boolean =>
  page.in_trash === true || page.archived === true;

/** Whether this catalog document can drive a workspace sync at all. */
export function supportsNotionWorkspace(document: unknown): boolean {
  if (!isPlainObject(document)) return false;
  const server = Array.isArray(document.servers)
    ? document.servers[0]
    : undefined;
  const resources = isPlainObject(document.components)
    ? document.components.crudResources
    : undefined;
  let host = '';

  try {
    host = new URL(String(isPlainObject(server) ? server.url : '')).hostname;
  } catch {
    return false;
  }

  // An older catalog (no runtime schema on pages) keeps the generic tables.
  return (
    host === 'api.notion.com' &&
    isPlainObject(resources) &&
    isPlainObject(resources.page) &&
    isPlainObject(resources.page['x-runtime-schema']) &&
    isPlainObject(resources.data_source)
  );
}

export async function syncNotionWorkspace(
  store: WorkspaceStore,
  context: WorkspaceSyncContext,
  options: WorkspaceSyncOptions = {},
): Promise<WorkspaceSyncSummary> {
  const { principal: account, document: catalog } = context;
  if (!account || account.kind === 'public')
    throw new Error('Connect an account to sync its workspace');
  if (!catalog)
    throw new Error('The integration API description is unavailable');
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const progress = options.onProgress ?? (() => undefined);
  const started = now();

  const term = (name: string): string => {
    const subject = context.schema.properties[name];
    if (!subject) throw new Error('The Sync schema is unavailable');

    return subject;
  };

  const recordClass = context.schema.classes['syncable-record'];
  if (!recordClass) throw new Error('The Sync row schema is unavailable');
  const scope = {
    proxyOrigin: context.proxyOrigin,
    platform: context.platform,
    principal: account,
  };
  const statusProperty = term('syncable-mirror-status');
  let lease: Lease | undefined;
  const nodes = createNodes(store, {
    ...scope,
    sourceKeyProperty: term('syncable-source-key'),
    nodeKindProperty: term('syncable-node-kind'),
    beforeWrite: async () => lease?.tick(),
  });
  const document = prepareDocument(structuredClone(catalog) as unknown as Json);
  const base = new URL(
    (document.servers as unknown as { url: string }[])[0]!.url,
  ).pathname.replace(/\/$/, '');
  const paths = document.paths as Record<string, Json | undefined>;
  const has = (path: string, method: string) =>
    isPlainObject(paths[path]?.[method]);
  const resources = (document.components?.['crudResources'] ?? {}) as Record<
    string,
    Json | undefined
  >;
  const runtime = runtimeSchemasOf(document).get('page') as
    | RuntimeSchema
    | undefined;
  if (!runtime)
    throw new Error('The catalog does not describe Notion page properties');

  const summary: WorkspaceSyncSummary = {
    added: 0,
    changed: 0,
    unchanged: 0,
    removed: 0,
    pushed: 0,
    bodies: 0,
    tables: 0,
    conflicts: [],
    warnings: [],
    incomplete: false,
    full: false,
    lastStart: new Date(started).toISOString(),
  };
  const warned = new Set<string>();

  const warn = (message: string) => {
    if (warned.has(message) || warned.size >= 50) return;
    warned.add(message);
    summary.warnings.push(message.slice(0, 500));
  };

  /** Whether the deadline has passed; says so in the summary. */
  const cut = (): boolean => {
    if (options.deadline === undefined || now() < options.deadline)
      return false;
    summary.more = true;

    return true;
  };

  /**
   * The host's write or import budget for this run is spent
   * (`rate-limited`): not a failure of the page at hand. Thrown on, so the
   * run stops where it is and goes on from there next time.
   */
  const spent = (error: unknown): boolean => codeOf(error) === 'rate-limited';

  /** Rethrows what ends the run: a spent budget, or an account that was taken over. */
  const unlessOver = (error: unknown) => {
    if (spent(error) || error instanceof SyncBusyError) throw error;
  };

  const conflict = (message: string) => {
    if (summary.conflicts.length < 50)
      summary.conflicts.push(message.slice(0, 500));
  };

  // ---- Provider requests: paced, and patient with a 429 ----

  const interval = options.minIntervalMs ?? 350;
  let last = -Infinity;
  /** A describer read the reader asks for is answered from this run's own read. */
  const describers = new Map<string, Json>();

  async function request(
    method: string,
    path: string,
    args: { query?: Record<string, string>; body?: unknown } = {},
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    body: unknown;
  }> {
    for (let tries = 0; ; tries++) {
      await lease?.tick(tries > 0);
      const wait = last + interval - now();
      if (wait > 0) await sleep(wait);
      last = now();
      const response = await store.proxy.request({
        platform: context.platform,
        ...(context.connectionId ? { connectionId: context.connectionId } : {}),
        path: base + path,
        method,
        query: args.query ?? {},
        ...(args.body !== undefined ? { body: JSON.stringify(args.body) } : {}),
      });
      if (response.status !== 429 || tries >= 3) return response;
      const header = Object.entries(response.headers ?? {}).find(
        ([name]) => name.toLowerCase() === 'retry-after',
      )?.[1];
      const seconds = Number(header);
      // The wait may be longer than a lease has left.
      await lease?.tick(true);
      // "at most 60 seconds" (Notion request limits); never wait longer.
      await sleep(
        Math.min(60, Number.isFinite(seconds) && seconds > 0 ? seconds : 1) *
          1000,
      );
    }
  }

  const transport: Transport = async call => {
    const path = call.url.pathname.slice(base.length);

    if (call.purpose === 'describer' && describers.has(path))
      return {
        status: 200,
        headers: {},
        body: JSON.stringify(describers.get(path)),
        fromCache: true,
      };

    const query = Object.fromEntries(call.url.searchParams);
    const response = await request(call.method, path, {
      query,
      ...(call.body !== undefined ? { body: JSON.parse(call.body) } : {}),
    });

    return {
      status: response.status,
      headers: response.headers ?? {},
      body: JSON.stringify(response.body ?? null),
    };
  };

  const limits = {
    maxRequests: 5000,
    maxRecords: 500000,
    timeoutMs: 2 * 60 * 60 * 1000,
    maxRetries: 0,
  };

  /** A window of a listing: where it starts, how long it is, where the next starts. */
  interface Paging {
    start?: string;
    requests: number;
    /** Set when the listing goes on after this window: Notion's cursor. */
    next?: string;
    /** Notion's last answer. */
    status?: number;
  }

  /**
   * The transport for one window of a list. The reader pages as the catalog
   * says; this starts it at a cursor of an earlier window, and ends it after
   * `requests` pages by answering as Notion does for a last page, keeping
   * the cursor Notion gave (`start_cursor`, `has_more`, `next_cursor`:
   * https://developers.notion.com/reference/intro#pagination).
   */
  const windowed = (paging: Paging): Transport => {
    let sent = 0;

    return async call => {
      if (call.purpose === 'describer') return transport(call);
      const first = sent++ === 0;
      const response = await transport(
        first && paging.start
          ? {
              ...call,
              body: JSON.stringify({
                ...(JSON.parse(call.body ?? '{}') as Json),
                start_cursor: paging.start,
              }),
            }
          : call,
      );
      paging.status = response.status;
      if (sent < paging.requests || response.status !== 200) return response;
      const answer: unknown = JSON.parse(response.body);
      if (
        !isPlainObject(answer) ||
        answer.has_more !== true ||
        typeof answer.next_cursor !== 'string'
      )
        return response;
      paging.next = answer.next_cursor;

      return {
        ...response,
        body: JSON.stringify({ ...answer, has_more: false, next_cursor: null }),
      };
    };
  };

  /**
   * One collection of the catalog, read by the Syncables reader: to its
   * end, or with `paging` one window of it.
   */
  async function readAll(
    collection: string,
    resource: string,
    pathParams: Record<string, string> = {},
    body?: Json,
    paging?: Paging,
  ) {
    let doc = document;

    if (body) {
      // A filtered query is this run's own read: the same collection with
      // more fixed body fields. The reader pages and interprets it as usual.
      const copy = structuredClone(catalog) as unknown as Json;
      const definition = (
        (((copy.components as Json).crudResources as Json)[resource] as Json)
          .collections as Json
      )[collection] as Json;
      const field =
        definition.listBody !== undefined ? 'listBody' : 'x-list-body';
      definition[field] = {
        ...(definition[field] as Json | undefined),
        ...body,
      };
      doc = prepareDocument(copy);
    }

    const bound = bindCollection(doc, {
      collection,
      context: pathParams,
      selection: context.querySelection,
    });

    return readSelection(
      doc,
      { version: 1, resource, source: { kind: 'bound', bound } },
      {
        transport: paging ? windowed(paging) : transport,
        querySelection: context.querySelection,
        limits,
        sleep,
      },
    );
  }

  // ---- The account is this run's from here on ----

  try {
    lease = await takeLease(store, {
      subject: context.subject,
      statusProperty,
      owner: options.owner ?? `run:${started}:${Math.random()}`,
      now,
      sleep,
      claim: options.claim,
    });
  } catch (error) {
    if (!spent(error)) throw error;
    summary.more = true;

    return summary;
  }

  // ---- State kept in the drive ----

  const stateProperty = (
    await nodes.ensure({
      key: nodes.key('state-property'),
      kind: 'lens-property',
      parent: context.subject,
      isA: [atomic.property],
      values: {
        [atomic.datatype]: JSON_DATATYPE,
        [atomic.description]:
          'What the Notion sync last read and wrote for this resource. Not a column.',
      },
      initial: {
        [atomic.shortname]: 'notion-sync-state',
        [atomic.name]: 'Notion sync state',
      },
    })
  ).row.subject;

  const rowState = (row: HostResource): RowState | undefined => {
    const value = row.get(stateProperty);

    // A copy: the run changes it, and compares it with what the row holds.
    return isPlainObject(value) &&
      value.v === 1 &&
      typeof value.page === 'string'
      ? (structuredClone(value) as unknown as RowState)
      : undefined;
  };

  const creatingOf = (row: HostResource): Creating | undefined => {
    const value = row.get(stateProperty);

    return isPlainObject(value) && isPlainObject(value.creating)
      ? (value.creating as unknown as Creating)
      : undefined;
  };

  const tableState = (row: HostResource): TableState => {
    const value = row.get(stateProperty);

    return isPlainObject(value) && value.v === 1
      ? (value as unknown as TableState)
      : { v: 1 };
  };

  const pageKey = (id: string): string =>
    entitySourceKey({
      ...scope,
      entityIdentity: resolveEntityIdentity(document, {
        resource: 'page',
        record: { id },
      }),
    });

  /** Rows by Notion page id, and page ids by row: every row this run has seen. */
  const rows = new Map<string, HostResource>();
  const pageOfRow = new Map<string, string>();

  const noteRow = (id: string, row: HostResource) => {
    rows.set(id, row);
    pageOfRow.set(row.subject, id);
  };

  async function findRow(id: string): Promise<HostResource | undefined> {
    const known = rows.get(id);
    if (known) return known;
    const found = await nodes.find(pageKey(id));
    if (found) noteRow(id, found);

    return found;
  }

  // ---- People ----

  let userTable: RuntimeTable | undefined;
  const users = new Map<string, string>();
  const userOfRow = new Map<string, string>();

  const userColumns = [
    { id: 'name', name: 'Name', kind: 'name', writable: false },
    { id: 'email', name: 'Email', kind: 'string', writable: false },
    { id: 'type', name: 'Type', kind: 'string', writable: false },
    { id: 'avatar', name: 'Avatar', kind: 'string', writable: false },
  ] as const;

  async function people(): Promise<RuntimeTable> {
    return (userTable ??= await ensureRuntimeTable(nodes, {
      id: USERS,
      parent: context.subject,
      name: 'People',
      description: 'A person or bot of the Notion workspace.',
      columns: userColumns,
    }));
  }

  /** The People row of a user, made from what is known about them. */
  async function user(id: string, known: unknown): Promise<string> {
    const existing = users.get(id);
    const detail = isPlainObject(known) ? known : {};
    // A partial user (a page's `created_by`) carries only an id.
    const full =
      typeof detail.name === 'string' || typeof detail.type === 'string';
    if (existing && !full) return existing;
    const table = await people();
    const person = isPlainObject(detail.person) ? detail.person : {};
    const property = (column: string) => table.columns.get(column)!.property;
    const values = {
      ...(text(detail.name) ? { [atomic.name]: detail.name } : {}),
      ...(text(person.email) ? { [property('email')]: person.email } : {}),
      ...(text(detail.type) ? { [property('type')]: detail.type } : {}),
      ...(text(detail.avatar_url)
        ? { [property('avatar')]: detail.avatar_url }
        : {}),
      [stateProperty]: { v: 1, user: id },
    };
    const { row } = await nodes.ensure({
      key: entitySourceKey({
        ...scope,
        entityIdentity: resolveEntityIdentity(document, {
          resource: 'user',
          record: { id },
        }),
      }),
      kind: 'record',
      parent: table.table.subject,
      isA: [table.rowClass, recordClass],
      values,
      initial: { [atomic.name]: text(detail.name) ?? 'Unknown person' },
    });
    users.set(id, row.subject);
    userOfRow.set(row.subject, id);

    return row.subject;
  }

  async function syncUsers() {
    if (!isPlainObject(resources.user)) return;
    progress('Reading people…');
    const result = await readAll('users', 'user');

    for (const observation of result.observations)
      if (typeof observation.raw.id === 'string')
        await user(observation.raw.id, observation.raw);

    if (!result.complete)
      // 403: the connection has no user information capability.
      warn(
        'The people of the workspace could not be listed; people on pages are shown by what the page says about them. ' +
          result.errors.join('; '),
      );

    // People already in the drive, for a row that names one not listed now.
    const table = await people();
    nodes.remember(await nodes.children(table.table.subject));
  }

  // ---- Files ----

  async function importFile(
    file: Pick<FileReference, 'url' | 'key' | 'name'>,
    parent: string,
    known: Record<string, string>,
  ): Promise<string | undefined> {
    if (known[file.key]) return known[file.key];
    if (!store.files?.importFromUrl) return undefined;

    try {
      await lease?.tick();
      const { subject } = await store.files.importFromUrl({
        url: file.url,
        parent,
        filename: file.name,
      });
      known[file.key] = subject;

      return subject;
    } catch (error) {
      unlessOver(error);
      warn(`A file could not be copied into Atomic: ${messageOf(error)}`);

      return undefined;
    }
  }

  // ---- A table's pages ----

  interface Target {
    /** The Notion data source; absent for pages outside one. */
    dataSource?: string;
    columns: Map<string, Column>;
    rowClasses: string[];
    /** Where a new row goes. */
    parent: string;
    /** A page's column values by column id. */
    interpret: (page: Json) => { values: Record<string, unknown> };
  }

  /** When this run began: the start of its first part, if a deadline cut it. */
  let runStarted = started;
  /** Relation cells that name a page without a row yet: page, Property, pages. */
  const pendingRelations = new Map<string, Map<string, string[]>>();
  /** Rows with a link made in Atomic to a row Notion has no page for yet. */
  const waitingLinks = new Map<string, Target>();
  /** Pages whose content this run should look at. */
  const bodyQueue = new Set<string>();
  /** The host lets this run only read Notion: edits wait for one that may write. */
  let readOnly = false;
  let waiting = 0;

  /** Atomic's value for one column, from the lens's neutral value. */
  async function atomicValue(
    column: Column,
    value: unknown,
    row: { subject?: string; files: Record<string, string> },
    page: Json,
    /** Atomic cannot hold all of it yet: an option or a page it does not know. */
    partial: () => void,
  ): Promise<unknown> {
    const spec = column.spec;

    if (spec.kind === 'select' || spec.kind === 'multiSelect')
      return (value as string[]).flatMap(option => {
        const tag = column.tagByOption?.get(option);

        if (!tag) {
          partial();
          warn(`An option of "${spec.name}" is not in its data source.`);
        }

        return tag ? [tag] : [];
      });

    if (spec.target?.kind === 'user') {
      const raw = isPlainObject(page.properties)
        ? Object.values(page.properties).find(
            member => isPlainObject(member) && member.id === spec.id,
          )
        : undefined;
      const listed = isPlainObject(raw) ? raw[spec.type] : undefined;
      const details = new Map<string, unknown>(
        (Array.isArray(listed) ? listed : [listed])
          .filter(isPlainObject)
          .map(item => [String(item.id), item]),
      );
      const subjects: string[] = [];
      for (const id of value as string[])
        subjects.push(await user(id, details.get(id)));

      return spec.kind === 'reference' ? subjects[0] : subjects;
    }

    if (spec.target?.kind === 'page') {
      const subjects: string[] = [];

      for (const id of value as string[]) {
        const target = await findRow(id);
        if (target) subjects.push(target.subject);
        else partial();
      }

      return subjects;
    }

    if (spec.kind === 'files') {
      if (!store.files?.importFromUrl) {
        warn(
          'This Atomic Server cannot copy files yet; file columns stay empty.',
        );

        return undefined;
      }

      // A file needs a parent: the row, which a new row does not have yet.
      if (!row.subject) return undefined;
      const subjects: string[] = [];

      for (const file of value as FileReference[]) {
        const subject = await importFile(file, row.subject, row.files);
        if (subject) subjects.push(subject);
      }

      return subjects;
    }

    return value;
  }

  /** What Notion holds in some columns, as Atomic would hold it. */
  interface Remote {
    /** By Property; absent when empty. */
    values: Map<string, unknown>;
    /** Columns whose value has more in Notion than Atomic shows. */
    lossy: Set<string>;
    /** Columns with an option or a page Atomic does not know (yet). */
    partial: Set<string>;
    /** The pages of a relation in `partial`, by Property. */
    links: Record<string, string[]>;
  }

  async function remoteValues(
    target: Target,
    columns: Column[],
    page: Json,
    row: { subject?: string; files: Record<string, string> },
  ): Promise<Remote> {
    const read = readValues(
      columns.map(column => column.spec),
      target.interpret(page),
      page,
    );
    const remote: Remote = {
      values: new Map(),
      lossy: new Set([...read.lossy, ...read.truncated]),
      partial: new Set(),
      links: {},
    };
    if (read.truncated.length)
      warn(
        'A relation with more than 25 pages was cut by Notion; such a cell is not written back.',
      );

    for (const column of columns) {
      const { id, target: points } = column.spec;
      const neutral = read.values[id];
      if (neutral === undefined) continue;
      const value = await atomicValue(column, neutral, row, page, () => {
        remote.partial.add(id);
        if (points?.kind === 'page')
          remote.links[column.property] = neutral as string[];
      });
      if (!blank(value)) remote.values.set(column.property, value);
    }

    return remote;
  }

  /** The columns of each Notion value: a date and its end are one. */
  const cellsOf = (target: Target): Column[][] =>
    [...target.columns.values()]
      .filter(column => !column.spec.endOf)
      .map(column =>
        [column, target.columns.get(endColumn(column.spec.id))].filter(
          (item): item is Column => !!item,
        ),
      );

  const isEdited = (
    cell: Column[],
    row: HostResource,
    baseline: Record<string, unknown>,
  ): boolean =>
    cell.some(
      part => !alike(part, row.get(part.property), baseline[part.property]),
    );

  /**
   * Whose value a cell gets, from what it holds, what the last sync left
   * there and what Notion holds. `atomic`: the edit stays, with its old
   * baseline, until Notion has it. `refused`: an edit that can never be sent.
   * With `sent`, Notion has just taken those values.
   */
  function weigh(
    cell: Column[],
    row: HostResource,
    state: RowState | undefined,
    remote: Remote,
    sent?: Record<string, unknown>,
  ): 'notion' | 'atomic' | 'conflict' | 'refused' {
    const { spec, property } = cell[0]!;
    const taken = !!sent && property in sent;
    const baseline = taken ? sent : state?.baseline;
    const partial = remote.partial.has(spec.id);
    const agree = cell.every(part =>
      alike(part, row.get(part.property), remote.values.get(part.property)),
    );
    if (agree) return 'notion';
    // Nothing known of an earlier sync: whatever stands there may be an edit.
    const edited = baseline
      ? isEdited(cell, row, baseline)
      : cell.some(part => !blank(row.get(part.property)));
    if (!edited) return taken && partial ? 'atomic' : 'notion';
    if (taken) return 'atomic';
    if (!spec.writable || partial || remote.lossy.has(spec.id))
      return 'refused';
    const changed =
      !baseline ||
      cell.some(part => {
        const value = remote.values.get(part.property);
        const given = state?.given?.[part.property];

        return (
          !alike(part, value, baseline[part.property]) &&
          !(given !== undefined && same(value, given))
        );
      });

    return changed ? 'conflict' : 'atomic';
  }

  /**
   * Writes one page as its row, and the state the next run compares against.
   * The one place that decides between an edit in Atomic and one in Notion.
   */
  async function applyPage(
    target: Target,
    page: Json,
    how: {
      existing?: HostResource;
      parent?: string;
      /** What Notion has just been sent, by Property. */
      sent?: Record<string, unknown>;
      counted?: boolean;
    } = {},
  ): Promise<void> {
    const id = String(page.id);
    const known = how.existing ?? (await findRow(id));

    if (trashed(page)) {
      if (known) await removeRow(known, id);

      return;
    }

    // As it is now: someone may have typed in it since this run read it.
    let row = known && (await store.getResource(known.subject));
    const before = row && rowState(row);
    const state: RowState = { ...before, v: 1, page: id, baseline: {} };
    if (target.dataSource) state.dataSource = target.dataSource;
    else delete state.dataSource;
    delete state.unavailable;
    delete state.given;
    delete state.links;
    const files = { ...state.files };
    const remote = await remoteValues(
      target,
      [...target.columns.values()],
      page,
      { subject: row?.subject, files },
    );
    const values: Record<string, unknown> = {};
    const cleared: string[] = [];
    const taken: string[] = [];
    const given: Record<string, unknown> = {};
    const links: Record<string, string[]> = {};
    const name = text(row?.get(atomic.name)) ?? id;

    for (const cell of cellsOf(target)) {
      const verdict = row
        ? weigh(cell, row, before, remote, how.sent)
        : 'notion';
      const { spec } = cell[0]!;
      const label = `"${spec.name}" of "${name}"`;
      if (verdict === 'conflict')
        conflict(
          `${label} changed in both Atomic and Notion; Notion's value was kept.`,
        );
      if (verdict === 'refused')
        warn(
          `${label} was edited in Atomic but ${
            spec.writable
              ? 'holds more in Notion than Atomic can show'
              : 'cannot be set in Notion'
          }; it was not sent, and Notion's value was put back.`,
        );

      for (const { property } of cell) {
        const value = remote.values.get(property);

        if (verdict === 'atomic') {
          const baseline = !(how.sent && property in how.sent)
            ? before?.baseline[property]
            : remote.partial.has(spec.id)
              ? how.sent[property]
              : value;
          if (baseline !== undefined) state.baseline[property] = baseline;
          if (before?.given?.[property] !== undefined)
            given[property] = before.given[property];
          continue;
        }

        taken.push(property);
        if (property === atomic.name)
          values[property] = text(value) ?? 'Untitled';
        else if (value === undefined) cleared.push(property);
        else values[property] = value;
        if (remote.links[property]) links[property] = remote.links[property];
      }
    }

    const edited = text(page.last_edited_time);
    if (edited) state.edited = edited;
    if (Object.keys(links).length) state.links = links;
    if (Object.keys(files).length) state.files = files;
    const parent =
      how.parent ??
      // A page outside a data source stays where it was put.
      (target.dataSource ? undefined : text(row?.get(atomic.parent))) ??
      target.parent;
    const own = {
      [term('syncable-source-key')]: pageKey(id),
      [term('syncable-node-kind')]: 'record',
      [term('syncable-open-target')]: text(page.url),
    };

    if (!row) {
      state.baseline = values;
      row = await nodes.create({
        key: pageKey(id),
        kind: 'record',
        parent,
        isA: target.rowClasses,
        values: { ...own, ...values, [stateProperty]: state },
      });
      summary.added += 1;
      noteRow(id, row);

      // Files hang under the row, so they follow its creation.
      if (
        [...target.columns.values()].some(({ spec }) => spec.kind === 'files')
      )
        return applyPage(target, page, {
          existing: row,
          parent,
          counted: true,
        });
    } else {
      const classes = row.get(atomic.isA);
      const moved =
        row.get(atomic.parent) !== parent ||
        !target.rowClasses.every(
          subject => Array.isArray(classes) && classes.includes(subject),
        );
      const changed = await nodes.patch(
        row,
        {
          ...own,
          ...values,
          ...(moved
            ? { [atomic.parent]: parent, [atomic.isA]: target.rowClasses }
            : {}),
        },
        cleared,
      );

      // The baseline is what the row holds now, as the host gives it back.
      for (const property of taken) {
        const held = row.get(property);
        if (held === undefined) continue;
        state.baseline[property] = held;
        if (values[property] !== undefined && !same(held, values[property]))
          given[property] = values[property];
      }

      if (Object.keys(given).length) state.given = given;

      if (!same(before, state))
        await nodes.patch(row, { [stateProperty]: state });
      nodes.remember([row]);
      // A freshly created row comes back here once, for its files.
      if (!how.counted) summary[changed ? 'changed' : 'unchanged'] += 1;
      noteRow(id, row);
    }

    pendingRelations.delete(id);
    if (state.links)
      pendingRelations.set(id, new Map(Object.entries(state.links)));
    if (bodyDue(state, now(), summary.full)) bodyQueue.add(id);
  }

  async function removeRow(row: HostResource, id: string) {
    rows.delete(id);
    pageOfRow.delete(row.subject);
    bodyQueue.delete(id);

    if (typeof row.destroy !== 'function') {
      warn(
        'This Atomic Server does not let the plugin delete rows; pages trashed in Notion stay in Atomic.',
      );

      return;
    }

    await lease?.tick();
    await row.destroy();
    nodes.forget(pageKey(id));
    summary.removed += 1;
  }

  const members = (
    page: Json,
    derived: Parameters<typeof readRuntimeMembers>[1],
  ) => readRuntimeMembers(runtime!, derived, page);
  // ---- Edits made in Atomic ----

  /** The Notion id of the page or person a referenced row stands for. */
  async function remoteId(
    subject: string,
    kind: 'user' | 'page',
  ): Promise<string | undefined> {
    const known =
      kind === 'user' ? userOfRow.get(subject) : pageOfRow.get(subject);
    if (known) return known;
    // A row this run has not read yet: its own state says what it is.
    const row = await store.getResource(subject).catch(() => undefined);
    const state =
      row && row.error === undefined ? row.get(stateProperty) : undefined;
    if (!row || !isPlainObject(state) || state.v !== 1) return undefined;

    if (kind === 'user') {
      if (typeof state.user !== 'string') return undefined;
      users.set(state.user, subject);
      userOfRow.set(subject, state.user);

      return state.user;
    }

    if (typeof state.page !== 'string') return undefined;
    noteRow(state.page, row);

    return state.page;
  }

  /** The value a cell now holds, in the terms of a Notion write. */
  async function heldValue(
    target: Target,
    column: Column,
    row: HostResource,
    fresh: Json | undefined,
  ): Promise<WriteValue | undefined> {
    const spec = column.spec;
    const held = row.get(column.property);
    const list = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : typeof value === 'string' && value
          ? [value]
          : [];

    switch (spec.kind) {
      case 'name':
      case 'markdown':
      case 'string':
        return { kind: 'text', value: text(held) };
      case 'float':
        return {
          kind: 'number',
          value: typeof held === 'number' ? held : undefined,
        };
      case 'boolean':
        return { kind: 'boolean', value: held === true };

      case 'timestamp': {
        const end = target.columns.get(endColumn(spec.id));
        const time = (value: unknown) =>
          typeof value === 'number' && Number.isFinite(value)
            ? value
            : undefined;

        return {
          kind: 'date',
          start: time(held),
          end: end ? time(row.get(end.property)) : undefined,
          dateOnly: dateOnlyIn(fresh, spec.id),
        };
      }

      case 'select':

      case 'multiSelect': {
        const choices: OptionChoice[] = [];

        for (const tag of list(held)) {
          const choice = column.optionByTag?.get(tag);
          if (!choice) return undefined;
          choices.push(choice);
        }

        return { kind: 'options', value: choices };
      }

      case 'reference':

      case 'references': {
        const ids: string[] = [];

        for (const subject of list(held)) {
          const id = await remoteId(
            subject,
            spec.target?.kind === 'user' ? 'user' : 'page',
          );
          if (!id) return undefined;
          ids.push(id);
        }

        return { kind: 'ids', value: ids };
      }

      default:
        return undefined;
    }
  }

  async function freshPage(id: string): Promise<Json | number> {
    const response = await request('GET', `/pages/${encodeURIComponent(id)}`);

    return response.status >= 200 &&
      response.status < 300 &&
      isPlainObject(response.body)
      ? response.body
      : response.status;
  }

  const canUpdate = has('/pages/{page_id}', 'patch');
  const canCreate = has('/pages', 'post');
  const canWriteBody =
    has('/pages/{page_id}/markdown', 'patch') && !!store.documents;
  const canReadBody =
    has('/pages/{page_id}/markdown', 'get') && !!store.documents;

  const contentOf = (id: string) =>
    readPageMarkdown(id, block =>
      request('GET', `/pages/${encodeURIComponent(block)}/markdown`, {
        query: { markdown_version: 'v2' },
      }),
    );

  /**
   * One attempt to change something in Notion. What fails stays in Atomic as
   * an edit, so a later run finds and sends it.
   */
  async function attempt<T>(
    what: string,
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      unlessOver(error);

      if (codeOf(error) === 'needs-approval') {
        readOnly = true;
        waiting += 1;
      } else warn(`${what} could not be sent: ${messageOf(error)}`);

      return undefined;
    }
  }

  /**
   * Replaces a page's content, only when Notion still holds what was last
   * read of it. Otherwise it is read again, which settles the two versions.
   * Returns the page as it is afterwards.
   */
  async function pushBody(
    row: HostResource,
    state: RowState & { body: BodyState },
    markdown: string,
    page: Json,
    name: string,
  ): Promise<Json> {
    // The time alone does not say it: Notion rounds it to the minute.
    const held = await contentOf(state.page);

    if (markdownPrint(held.markdown) !== state.body.remote) {
      state.body.recheckAt = 0;
      await nodes.patch(row, { [stateProperty]: state });

      return page;
    }

    const readAt = now();
    const response = await request(
      'PATCH',
      `/pages/${encodeURIComponent(state.page)}/markdown`,
      {
        body: {
          markdown_version: 'v2',
          type: 'replace_content',
          // Never `allow_deleting_content`: Notion then refuses a
          // replacement that would delete a child page or database.
          replace_content: { new_str: toNotion(markdown) },
        },
      },
    );

    if (response.status < 200 || response.status >= 300) {
      warn(
        `Notion refused the new content of "${name}" (${response.status}): ${errorText(response.body)}`,
      );

      return page;
    }

    summary.pushed += 1;
    const answer = isPlainObject(response.body) ? response.body : {};
    const after = await freshPage(state.page);
    if (typeof after !== 'number') page = after;
    const { remote: _, ...body } = state.body;
    state.body = bodyAt(
      {
        ...body,
        hash: sourceConfigFingerprint(markdown),
        // Without a whole answer the content is read again.
        ...(typeof answer.markdown === 'string' &&
        answer.truncated !== true &&
        !hasUnknownTag(answer.markdown)
          ? { remote: markdownPrint(answer.markdown) }
          : {}),
      },
      text(page.last_edited_time) ?? body.edited,
      readAt,
    );
    await nodes.patch(row, { [stateProperty]: state });

    return page;
  }

  const linksPages = (column: Column): boolean =>
    column.spec.target?.kind === 'page';

  /**
   * Sends one row's edits to Notion and brings the row in step with the page.
   * Returns the page as Notion has it afterwards, when it read it at all.
   * `links`: only the relations that waited for another row's page.
   */
  async function pushRow(
    target: Target,
    row: HostResource,
    state: RowState,
    links = false,
  ): Promise<Json | undefined> {
    const name = text(row.get(atomic.name)) ?? state.page;
    const edited = cellsOf(target).filter(
      cell =>
        canUpdate &&
        cell[0]!.spec.writable &&
        (!links || linksPages(cell[0]!)) &&
        isEdited(cell, row, state.baseline),
    );
    const local =
      canWriteBody && state.body && !links
        ? await store.documents!.getMarkdown(row.subject)
        : undefined;
    const bodyEdited =
      local !== undefined &&
      sourceConfigFingerprint(local) !== state.body!.hash;
    if (!edited.length && !bodyEdited) return undefined;

    if (readOnly) {
      waiting += 1;

      return undefined;
    }

    // Write Preconditions `readVerify`: read the page just before writing.
    let page = await freshPage(state.page);

    if (typeof page === 'number') {
      if (page === 404)
        conflict(
          `"${name}" was edited in Atomic but can no longer be read in Notion (404); nothing was sent.`,
        );
      else
        warn(`An edit of "${name}" waits: Notion could not be read (${page}).`);

      return undefined;
    }

    if (trashed(page)) {
      conflict(
        `"${name}" was edited in Atomic but is in Notion's trash; nothing was sent.`,
      );
      await applyPage(target, page, { existing: row });

      return page;
    }

    if (bodyEdited && state.body) {
      if (state.body.pushable)
        page = await pushBody(
          row,
          state as RowState & { body: BodyState },
          local,
          page,
          name,
        );
      else
        warn(
          `The content of "${name}" was edited in Atomic but is not sent to Notion: ${state.body.reason}.`,
        );
    }

    const properties: Json = {};
    let sent: Record<string, unknown> = {};
    const remote = await remoteValues(target, edited.flat(), page, {
      subject: row.subject,
      files: { ...state.files },
    });

    for (const cell of edited) {
      // What else it is, `applyPage` below settles and reports.
      if (weigh(cell, row, state, remote) !== 'atomic') continue;
      const column = cell[0]!;
      const held = await heldValue(target, column, row, page);
      const value = held && writeValue(column.spec, held);

      if (value) {
        properties[column.spec.id] = value;
        for (const part of cell) sent[part.property] = row.get(part.property);
      } else if (!held && linksPages(column) && !links)
        waitingLinks.set(state.page, target);
      else unsendable(column, name);
    }

    if (Object.keys(properties).length) {
      const bodyInStep = state.body?.edited === text(page.last_edited_time);
      const response = await request(
        'PATCH',
        `/pages/${encodeURIComponent(state.page)}`,
        { body: { properties } },
      );

      if (
        response.status >= 200 &&
        response.status < 300 &&
        isPlainObject(response.body)
      ) {
        summary.pushed += 1;
        page = response.body;
        const moved = text(page.last_edited_time);

        // The write moved `last_edited_time`; the content did not change.
        if (state.body && bodyInStep && moved) {
          state.body = bodyAt(state.body, moved, now());
          await nodes.patch(row, { [stateProperty]: state });
        }
      } else {
        sent = {};
        warn(
          `Notion refused an edit of "${name}" (${response.status}): ${errorText(response.body)}. It stays in Atomic and is sent again on the next sync.`,
        );
      }
    }

    await applyPage(target, page, { existing: row, sent });

    return page;
  }

  const unsendable = (column: Column, name: string) =>
    warn(
      `"${column.spec.name}" of "${name}" was edited in Atomic to a value Notion ${
        linksPages(column)
          ? 'does not have: a row that is not in Notion'
          : 'cannot take'
      }. It stays in Atomic and was not sent.`,
    );

  /**
   * Whether a page can be the one that was asked for. A connection's pages
   * are made by its bot, so one a person made by hand is never it.
   */
  const isMade = (creating: Creating, page: Json): boolean =>
    isPlainObject(page.created_by) &&
    page.created_by.id === String(account.subject) &&
    pageTitle(page).trim() === creating.title.trim() &&
    Date.parse(String(page.created_time)) >=
      Date.parse(creating.since) - CREATED_MARGIN;

  /** Pages of the data source that can be the one asked for and are no row yet. */
  async function madeSince(target: Target, creating: Creating) {
    const result = await readAll(
      'pages',
      'page',
      { data_source_id: target.dataSource! },
      {
        ...LISTING_ORDER,
        filter: {
          timestamp: 'created_time',
          created_time: {
            on_or_after: new Date(
              Date.parse(creating.since) - CREATED_MARGIN,
            ).toISOString(),
          },
        },
      },
    );
    if (!result.complete)
      throw new Error(
        `whether Notion already has it is not known (${result.errors.join('; ') || 'incomplete'})`,
      );
    const found: Json[] = [];
    for (const { raw } of result.observations)
      if (isMade(creating, raw) && !(await findRow(String(raw.id))))
        found.push(raw);

    return found;
  }

  /** The page a person's row became, with `creating` as it was sent. */
  async function bindPage(
    target: Target,
    row: HostResource,
    page: Json,
    creating: Creating,
    fresh: boolean,
  ) {
    summary.pushed += 1;
    const id = String(page.id);
    const edited = text(page.last_edited_time);
    const readAt = now();
    const state: RowState = { v: 1, page: id, baseline: creating.baseline };
    if (edited && creating.body)
      state.body = { edited, hash: creating.body.hash, pushable: true };
    // First the identity, so that a failure after this never makes a second page.
    await nodes.patch(row, {
      [term('syncable-source-key')]: pageKey(id),
      [stateProperty]: state,
    });
    nodes.remember([row]);
    noteRow(id, row);

    if (edited && state.body && canReadBody) {
      const content = await contentOf(id).catch(unlessOver);
      const print = content && markdownPrint(content.markdown);

      // Found later, it may have been edited since: then it is read as such.
      if (print && (fresh || print === creating.body!.print)) {
        state.body = bodyAt({ ...state.body, remote: print }, edited, readAt);
        await nodes.patch(row, { [stateProperty]: state });
      }
    }

    waitingLinks.set(id, target);
    await applyPage(target, page, {
      existing: row,
      ...(fresh ? { sent: creating.baseline } : {}),
    });
  }

  /** A row a person added to the table in Atomic: a new page in the data source. */
  async function createPage(target: Target, row: HostResource) {
    const name = text(row.get(atomic.name)) ?? 'Untitled';
    const asked = creatingOf(row);

    if (asked) {
      const found = await madeSince(target, asked);

      if (found.length > 1) {
        warn(
          `More than one new page in Notion can be the row "${name}", so none was linked to it. Delete the row here, or rename the pages that are not it in Notion.`,
        );

        return;
      }

      if (found[0]) return bindPage(target, row, found[0], asked, false);

      if (now() - Date.parse(asked.since) < CREATE_WAIT) {
        warn(
          `Notion did not say whether it made a page for the row "${name}"; a later sync looks again.`,
        );

        return;
      }
    }

    if (readOnly) {
      waiting += 1;

      return;
    }

    const properties: Json = {};
    const baseline: Record<string, unknown> = {};

    for (const cell of cellsOf(target)) {
      const column = cell[0]!;
      if (
        !column.spec.writable ||
        cell.every(part => alike(part, row.get(part.property), undefined))
      )
        continue;
      const held = await heldValue(target, column, row, undefined);
      const value = held && writeValue(column.spec, held);

      if (value) {
        properties[column.spec.id] = value;
        for (const part of cell)
          baseline[part.property] = row.get(part.property);
      } else if (held || !linksPages(column)) unsendable(column, name);
      // A link to a row without a page follows once both have one.
    }

    const body =
      canWriteBody && store.documents
        ? await store.documents.getMarkdown(row.subject).catch(() => '')
        : '';
    const creating: Creating = {
      since: new Date(now()).toISOString(),
      title: text(row.get(atomic.name)) ?? '',
      baseline,
      ...(store.documents
        ? {
            body: {
              hash: sourceConfigFingerprint(body),
              print: markdownPrint(toNotion(body)),
            },
          }
        : {}),
    };
    // Before the request, so that a lost answer never leads to a second page.
    await nodes.patch(row, { [stateProperty]: { v: 1, creating } });
    const notMade = () => nodes.patch(row, {}, [stateProperty]);
    let response: Awaited<ReturnType<typeof request>>;

    try {
      response = await request('POST', '/pages', {
        body: {
          parent: { type: 'data_source_id', data_source_id: target.dataSource },
          properties,
          ...(body.trim()
            ? { markdown: toNotion(body), markdown_version: 'v2' }
            : {}),
        },
      });
    } catch (error) {
      if (codeOf(error) === 'needs-approval') await notMade();
      throw error;
    }

    const { status, body: page } = response;

    if (
      status >= 200 &&
      status < 300 &&
      isPlainObject(page) &&
      typeof page.id === 'string'
    )
      return bindPage(target, row, page, creating, true);

    const refused =
      status >= 400 && status < 500 && ![408, 409, 429].includes(status);
    if (refused) await notMade();
    warn(
      refused
        ? `Notion refused the new row "${name}" (${status}): ${errorText(page)}`
        : `Notion did not say whether it made a page for the row "${name}" (${status}); a later sync looks again.`,
    );
  }

  const errorText = (body: unknown): string =>
    (isPlainObject(body) && text(body.message)) || 'no reason given';

  // ---- Data sources ----

  const tables = new Map<string, RuntimeTable<NotionColumn>>();

  async function syncDataSource(found: Json, full: boolean) {
    const id = String(found.id);
    const path = `/data_sources/${encodeURIComponent(id)}`;
    // The data source's own read is its schema of record: the search result
    // may be older, and the reader derives the rows' class from this object.
    const response = await request('GET', path);

    if (
      response.status < 200 ||
      response.status >= 300 ||
      !isPlainObject(response.body)
    ) {
      warn(
        `The data source "${dataSourceTitle(found) || id}" could not be read (${response.status}); its table was left as it was.`,
      );
      summary.incomplete = true;

      return;
    }

    const dataSource = response.body;
    if (trashed(dataSource)) return;
    describers.set(path, dataSource);
    const derived = deriveRuntimeClass(runtime!, dataSource);
    const specs = notionColumns(derived, dataSource);
    const title = dataSourceTitle(dataSource) || 'Untitled';
    progress(`Reading ${title}…`);
    const shape = {
      id,
      parent: context.subject,
      name: title,
      description: `A row of the Notion data source ${title}.`,
      columns: specs,
      values: { [term('syncable-open-target')]: text(dataSource.url) },
    };
    let table = await ensureRuntimeTable(nodes, shape);
    tables.set(id, table);
    summary.tables += 1;
    const state = tableState(table.table);
    const run = new Date(runStarted).toISOString();
    // Without a read of every page behind it, a table cannot be read in part.
    const incremental =
      !full && !!state.since && !table.created && !!state.lastFull;
    const target = (): Target => ({
      dataSource: id,
      columns: table.columns,
      // A row is a page. The host picks a resource's page by its first
      // class, so the document class leads: opening a row shows its content.
      rowClasses: [atomic.document, table.rowClass, recordClass],
      parent: table.table.subject,
      interpret: page => members(page, derived),
    });

    // Everything the table holds: rows of earlier runs, and rows a person added.
    const held = await nodes.children(table.table.subject);
    const local: HostResource[] = [];
    const synced: { row: HostResource; page: string }[] = [];

    for (const row of held) {
      if (!row.hasClasses(table.rowClass)) continue;
      const known = rowState(row);

      if (known) {
        nodes.remember([row]);
        noteRow(known.page, row);
        synced.push({ row, page: known.page });
        // Work an earlier run left: it stopped at its deadline, or failed.
        if (known.links)
          pendingRelations.set(
            known.page,
            new Map(Object.entries(known.links)),
          );
        if (bodyDue(known, started)) bodyQueue.add(known.page);
      } else if (!nodes.keyOf(row)) local.push(row);
    }

    // An earlier slice of this run finished this table.
    if (state.done === run) return;

    // Go on with a read that did not reach its end, unless this run has to
    // read every page and that one asked for the edited ones only.
    const left = state.progress;
    const reading: TableProgress =
      left && (incremental || left.since === undefined)
        ? { ...left }
        : {
            began: new Date(started).toISOString(),
            ...(incremental
              ? {
                  since: new Date(
                    Date.parse(state.since!) - OVERLAP,
                  ).toISOString(),
                }
              : {}),
          };
    /** Page ids of the table's rows, as the next call will find them. */
    const gone = new Set<string>();
    const listedHere = new Set<string>();

    const pageIds = () =>
      [
        ...new Set([
          ...synced.map(item => item.page),
          ...[...listedHere].filter(page => rows.has(page)),
        ]),
      ]
        .filter(page => !gone.has(page))
        .sort();

    /** Pages the listing has shown; nothing when that is not known any more. */
    let seen: Set<string> | undefined =
      reading.since !== undefined
        ? undefined
        : reading.cursor || reading.listed
          ? unpackSeen(reading.seen, pageIds())
          : new Set();

    const keep = () => {
      if (seen) reading.seen = packSeen(pageIds(), seen);
      else delete reading.seen;

      return nodes.patch(table.table, {
        [stateProperty]: {
          ...state,
          v: 1,
          progress: reading,
        } satisfies TableState,
      });
    };

    // Edits made in Atomic first, so that the listing below sees their
    // result. Looking for them reads every row's content, so a large table
    // does it over several calls, row after row in a fixed order.
    if (reading.pushed !== true) {
      // New rows before edited ones, whose links may point at them.
      if (canCreate)
        for (const row of local) {
          if (cut()) {
            await keep();

            return;
          }

          await attempt(
            `The new row "${text(row.get(atomic.name)) ?? 'Untitled'}"`,
            () => createPage(target(), row),
          );
        }

      const ordered = [...synced].sort((a, b) =>
        a.row.subject < b.row.subject ? -1 : 1,
      );

      for (const { row } of ordered) {
        if (typeof reading.pushed === 'string' && row.subject <= reading.pushed)
          continue;

        if (cut()) {
          await keep();

          return;
        }

        const known = rowState(row);
        if (!known) continue;
        await attempt(
          `An edit of "${text(row.get(atomic.name)) ?? known.page}"`,
          () => pushRow(target(), row, known),
        );
        reading.pushed = row.subject;
      }

      reading.pushed = true;
    }

    /** Pages asked for whose answer was lost: not to be imported beside their row. */
    const unanswered = local
      .map(creatingOf)
      .filter((creating): creating is Creating => !!creating);

    // The listing, a window at a time: its pages are applied and the cursor
    // is kept before the next window is asked for, so a table of any size
    // gets further with every call.
    while (!reading.listed) {
      if (cut()) {
        await keep();

        return;
      }

      const paging: Paging = {
        requests: WINDOW_REQUESTS,
        ...(reading.cursor ? { start: reading.cursor } : {}),
      };
      const result = await readAll(
        'pages',
        'page',
        { data_source_id: id },
        {
          ...LISTING_ORDER,
          ...(reading.since
            ? {
                filter: {
                  timestamp: 'last_edited_time',
                  last_edited_time: { on_or_after: reading.since },
                },
              }
            : {}),
        },
        paging,
      );
      for (const message of result.warnings ?? []) warn(message);

      if (!result.complete) {
        summary.incomplete = true;
        warn(
          `${title} was not read to its end: ${result.errors.join('; ') || 'incomplete'}`,
        );

        // A cursor Notion no longer takes: the listing starts again. After
        // any other failure the next run goes on where this one is.
        if (reading.cursor && paging.status === 400) {
          delete reading.cursor;
          delete reading.skip;
          seen = reading.since === undefined ? new Set() : undefined;
        }

        await keep();

        return;
      }

      // A date that became a range needs its end column before the rows.
      const ranges = new Set<string>();

      for (const { raw } of result.observations) {
        const { values } = members(raw, derived);
        for (const spec of specs)
          if (
            spec.type === 'date' &&
            !spec.endOf &&
            isPlainObject(values[spec.id]) &&
            text((values[spec.id] as Json).end)
          )
            ranges.add(endColumn(spec.id));
      }

      if ([...ranges].some(column => !table.columns.has(column))) {
        table = await ensureRuntimeTable(nodes, { ...shape, include: ranges });
        tables.set(id, table);
      }

      for (const [index, { raw: page }] of result.observations.entries()) {
        const applied = index < (reading.skip ?? 0);

        // Stopped between two pages. The next call asks for this window
        // again (the order is fixed) and goes on at this page.
        if (!applied && cut()) {
          reading.skip = index;
          await keep();

          return;
        }

        if (typeof page.id !== 'string') continue;
        seen?.add(page.id);
        listedHere.add(page.id);
        if (applied) continue;

        if (
          unanswered.some(creating => isMade(creating, page)) &&
          !(await findRow(page.id))
        ) {
          reading.failed = true;
          continue;
        }

        try {
          await applyPage(target(), page);
        } catch (error) {
          unlessOver(error);
          reading.failed = true;
          summary.incomplete = true;
          warn(
            `"${pageTitle(page) || page.id}" could not be saved: ${messageOf(error)}`,
          );
        }
      }

      delete reading.skip;

      if (paging.next) {
        reading.cursor = paging.next;
        await keep();
      } else {
        delete reading.cursor;
        reading.listed = true;
      }
    }

    // Collection Completeness on this read: `absent: removed`, and only for
    // the whole collection, so only once a listing of every page has reached
    // its end, and only when every window of it is accounted for. A page it
    // no longer lists is read on its own: 404 means not shared (`notFound:
    // unavailable`), so the row stays; trashed or archived means removed.
    if (reading.since === undefined && reading.listed && seen) {
      let checks = 0;

      for (const { row, page: pageId } of synced) {
        if (seen.has(pageId) || gone.has(pageId)) continue;
        const current = rows.get(pageId);
        const known = current && rowState(current);
        if (current?.subject !== row.subject || !known) continue;

        if (cut()) {
          await keep();

          return;
        }

        if (++checks > MAX_ABSENCE_CHECKS) {
          warn(
            `More than ${MAX_ABSENCE_CHECKS} rows of ${title} are no longer listed by Notion; the rest are checked on the next full sync.`,
          );
          break;
        }

        const page = await freshPage(known.page);

        if (typeof page === 'number') {
          // Not asked again by a later call of this run.
          seen.add(pageId);

          if (page !== 404) {
            reading.failed = true;
            summary.incomplete = true;
            warn(
              `Some rows of ${title} could not be checked in Notion (${page}); the next sync looks again.`,
            );
            continue;
          }

          if (!known.unavailable)
            await nodes.patch(current, {
              [stateProperty]: { ...known, unavailable: true },
            });
          warn(
            `Some rows of ${title} are no longer shared with this connection; they stay in Atomic as they were.`,
          );
        } else if (trashed(page)) {
          await removeRow(current, known.page);
          gone.add(pageId);
        } else seen.add(pageId);
        // Otherwise it moved to another data source, whose own read places it.
      }
    }

    await nodes.patch(table.table, {
      [stateProperty]: {
        v: 1,
        since: reading.failed ? state.since : reading.began,
        lastFull:
          reading.since === undefined && !reading.failed
            ? reading.began
            : state.lastFull,
        done: run,
      } satisfies TableState,
    });
  }

  // ---- Pages outside data sources ----

  const titleColumn: Column = {
    spec: {
      id: 'title',
      name: 'Title',
      type: 'title',
      kind: 'name',
      writable: true,
    },
    property: atomic.name,
  };

  const titleMembers = (page: Json) => {
    const properties = isPlainObject(page.properties) ? page.properties : {};
    const title = Object.values(properties).find(
      member => isPlainObject(member) && member.type === 'title',
    );

    return {
      values: isPlainObject(title) ? { title: title.title } : {},
    };
  };

  async function syncWorkspacePages() {
    if (!isPlainObject((resources.page?.collections as Json)?.workspace_pages))
      return;
    if (cut()) return;
    progress('Reading pages…');
    const result = await readAll('workspace_pages', 'page');
    const { row: folder } = await nodes.ensure({
      key: nodes.key('pages'),
      kind: 'lens-folder',
      parent: context.subject,
      isA: [FOLDER],
      values: {},
      initial: { [atomic.name]: 'Pages' },
    });
    const target: Target = {
      columns: new Map([['title', titleColumn]]),
      rowClasses: [atomic.document, recordClass],
      parent: folder.subject,
      interpret: titleMembers,
    };
    // Search lists rows of data sources too; those belong to their table.
    const pages = new Map<string, Json>();

    for (const observation of result.observations) {
      const page = observation.raw;
      const parent = isPlainObject(page.parent) ? page.parent : {};
      if (typeof page.id !== 'string') continue;
      if (parent.type === 'data_source_id' || parent.type === 'database_id')
        continue;
      pages.set(page.id, page);
    }

    // Edits of a title or a body made in Atomic, before the pages are applied.
    for (const [id, page] of pages) {
      if (cut()) return;
      const row = await findRow(id);
      const known = row ? rowState(row) : undefined;
      if (!row || !known || trashed(page)) continue;

      // Search answered before the write: go on with the page as it is now.
      const fresh = await attempt(`An edit of "${pageTitle(page) || id}"`, () =>
        pushRow(target, row, known),
      );
      if (fresh) pages.set(id, fresh);
    }

    // A page under its parent page: parents first, whatever order search gave.
    const placed = new Set<string>();

    const place = async (id: string, depth = 0): Promise<void> => {
      if (placed.has(id)) return;
      placed.add(id);
      const page = pages.get(id)!;
      const parent = isPlainObject(page.parent) ? page.parent : {};
      const parentId =
        parent.type === 'page_id' ? text(parent.page_id) : undefined;
      if (parentId && pages.has(parentId) && depth < 64)
        await place(parentId, depth + 1);
      // The parent may also be a row of a data source, or not shared at all.
      const parentRow = parentId ? await findRow(parentId) : undefined;

      try {
        await applyPage(target, page, {
          parent: parentRow?.subject ?? folder.subject,
        });
      } catch (error) {
        unlessOver(error);
        summary.incomplete = true;
        warn(
          `"${pageTitle(page) || id}" could not be saved: ${messageOf(error)}`,
        );
      }
    };

    for (const id of pages.keys()) {
      if (cut()) return;
      await place(id);
    }

    if (!result.complete) {
      summary.incomplete = true;
      warn(
        `The workspace's pages were not read to their end: ${result.errors.join('; ') || 'incomplete'}`,
      );
    }
    // Search "is not guaranteed to return everything": a page it does not
    // list is never taken as removed.
  }

  // ---- Relations, once every row exists ----

  async function resolveRelations() {
    // Not before every table was read: the rows a cell points at may be in
    // one that is still to come. The cells are in each row's state.
    if (summary.more) return;

    for (const [id, target] of waitingLinks) {
      if (cut()) return;
      const row = rows.get(id);
      const known = row && rowState(row);
      if (known)
        await attempt(`A link of "${text(row.get(atomic.name)) ?? id}"`, () =>
          pushRow(target, row, known, true),
        );
    }

    for (const [id, links] of pendingRelations) {
      if (cut()) return;
      const held = rows.get(id);
      if (!held) continue;
      const row = await store.getResource(held.subject);
      const state = rowState(row);
      if (!state) continue;
      const values: Record<string, unknown> = {};

      for (const [property, pages] of links) {
        const subjects: string[] = [];

        for (const page of pages) {
          const target = await findRow(page);
          if (target) subjects.push(target.subject);
          else
            warn(
              'Some related pages are not shared with this connection; those links are left out, and such a cell is not written back.',
            );
        }

        if (
          !same(row.get(property) ?? [], state.baseline[property] ?? []) &&
          !same(row.get(property), subjects)
        )
          conflict(
            `A relation of "${text(row.get(atomic.name)) ?? id}" changed in both Atomic and Notion; Notion's value was kept.`,
          );
        values[property] = subjects;
      }

      // Linked as far as it can be: no cell is waiting any more.
      delete state.links;
      await nodes.patch(row, {
        ...values,
        [stateProperty]: {
          ...state,
          baseline: { ...state.baseline, ...values },
        },
      });
      noteRow(id, row);
      nodes.remember([row]);
    }

    // A relation column says which table its cells point into.
    for (const table of tables.values())
      for (const column of table.columns.values()) {
        const target = column.spec.target;
        const rowClass =
          target?.kind === 'user'
            ? userTable?.rowClass
            : target?.kind === 'page' && target.dataSource
              ? tables.get(target.dataSource)?.rowClass
              : undefined;
        if (!rowClass || column.property === atomic.name) continue;
        const property = await store.getResource(column.property);
        await nodes.patch(property, { [atomic.classtype]: rowClass });
      }
  }

  // ---- Content ----

  async function syncBodies() {
    if (!bodyQueue.size) return;

    if (!canReadBody) {
      warn(
        store.documents
          ? 'This integration catalog does not offer page content yet; only properties were synced.'
          : 'This Atomic Server cannot store page content yet; only properties were synced.',
      );

      return;
    }

    let done = 0;

    for (const id of bodyQueue) {
      if (cut()) return;
      const row = rows.get(id);
      const state = row && rowState(row);
      const edited = state?.edited;
      if (!row || !state || !edited) continue;
      progress(`Reading page content (${++done} of ${bodyQueue.size})…`);

      const files = { ...state.files };

      try {
        // The body as it is now, with its version: the write below only
        // lands on this one, so what someone types meanwhile is never lost.
        const held = store.documents!.read
          ? await store.documents!.read(row.subject)
          : { markdown: await store.documents!.getMarkdown(row.subject) };

        const readAt = now();
        const read = await contentOf(id);
        const remote = markdownPrint(read.markdown);
        const later = retryLater(state, edited, readAt);
        // Only for its missing files, and only while nobody edited it here.
        const forFiles =
          state.body?.remote === remote &&
          filesOpen(state.body) &&
          fileUrls(held.markdown).length > 0 &&
          sourceConfigFingerprint(held.markdown) === state.body.hash;
        delete state.bodyFailed;
        delete state.bodyRetry;

        // Only the page's properties changed, or nothing did: an edit made in
        // Atomic stays, to be sent.
        if (state.body?.remote === remote && !forFiles) {
          state.body = bodyAt(state.body, edited, readAt);
          state.body.files = 'settled';
          await nodes.patch(row, { [stateProperty]: state });
          continue;
        }

        const replacements = new Map<string, string>();
        let hosted = 0;
        let missing = 0;

        for (const url of fileUrls(read.markdown)) {
          hosted += 1;
          const fetchable = url.replace(/&amp;/g, '&');
          const key = new URL(fetchable).origin + new URL(fetchable).pathname;
          const subject = await importFile(
            { url: fetchable, key, name: fileName(fetchable) },
            row.subject,
            files,
          );

          if (!subject) {
            if (store.files?.importFromUrl) missing += 1;
            continue;
          }

          const file = await store.getResource(subject);
          const download = file.get(atomic.downloadUrl);
          replacements.set(url, text(download) ?? subject);
        }

        // Not one file more than last time: the body stays as it is.
        if (
          forFiles &&
          missing &&
          Object.keys(files).length === Object.keys(state.files ?? {}).length
        ) {
          await nodes.patch(row, {
            [stateProperty]: {
              ...state,
              ...later,
              body: bodyAt(
                { ...state.body!, files: 'missing' },
                edited,
                readAt,
              ),
            } satisfies RowState,
          });
          continue;
        }

        if (hosted && !store.files?.importFromUrl)
          warn(
            'This Atomic Server cannot copy files yet; images and files in page content keep their Notion links, which stop working after about an hour.',
          );
        // Notion's own tags (a callout, a toggle, an HTML table) as plain
        // Markdown: Atomic keeps a tag it is handed as text.
        const markdown = fromNotion(
          forAtomic(rewriteUrls(read.markdown, replacements)),
        );

        if (
          (state.body
            ? sourceConfigFingerprint(held.markdown) !== state.body.hash
            : held.markdown.trim()) &&
          normalizeMarkdown(held.markdown) !== normalizeMarkdown(markdown)
        )
          conflict(
            `The content of "${text(row.get(atomic.name)) ?? id}" changed in both Atomic and Notion; Notion's version was kept.`,
          );

        try {
          await lease?.tick();
          await store.documents!.setMarkdown(
            row.subject,
            markdown,
            'version' in held ? { ifVersion: held.version } : undefined,
          );
        } catch (error) {
          if (codeOf(error) !== 'conflict') throw error;
          // Someone typed in the page while Notion was read. Their text
          // stays, and the state is left as it was: the next run sees the
          // body as an edit made in Atomic and reads this page again.
          conflict(
            `"${text(row.get(atomic.name)) ?? id}" was being edited in Atomic while it was synced; the text was kept and the page is handled again next time.`,
          );
          continue;
        }

        // What Atomic gives back is what an edit is later compared against.
        const back = await store.documents!.getMarkdown(row.subject);
        // Only a page Atomic holds exactly as Notion sent it is written
        // back: anything converted on the way in (a callout, a toggle)
        // would come back to Notion as something lesser.
        const reason = read.hasUnknown
          ? 'Notion holds blocks of it that cannot be read here, which a replacement would delete'
          : hosted
            ? 'it holds files Notion hosts, which a replacement would turn into links'
            : normalizeMarkdown(back) !== normalizeMarkdown(read.markdown)
              ? 'Atomic cannot hold every block of it, which a replacement would lose'
              : undefined;
        if (hasUnknownTag(read.markdown) && read.unresolved)
          warn(
            'Some pages hold blocks this connection cannot read; they are linked from the page instead.',
          );
        await nodes.patch(row, {
          [stateProperty]: {
            ...state,
            ...(Object.keys(files).length ? { files } : {}),
            ...(missing ? later : {}),
            body: bodyAt(
              {
                files: missing ? 'missing' : 'settled',
                edited,
                hash: sourceConfigFingerprint(back),
                remote,
                pushable: !reason,
                ...(reason ? { reason } : {}),
              },
              edited,
              readAt,
            ),
          } satisfies RowState,
        });
        summary.bodies += 1;
      } catch (error) {
        if (error instanceof SyncBusyError) throw error;

        if (spent(error)) {
          // The files copied so far are kept, so a page with more files
          // than one run may copy still gets there.
          if (Object.keys(files).length > Object.keys(state.files ?? {}).length)
            await nodes.patch(row, {
              [stateProperty]: { ...state, files } satisfies RowState,
            });
          throw error;
        }

        summary.incomplete = true;
        warn(`Page content could not be read: ${messageOf(error)}`);

        // The next runs leave it alone for a while.
        try {
          const failed = rowState(row);
          if (failed)
            await nodes.patch(row, {
              [stateProperty]: {
                ...failed,
                ...retryLater(failed, edited, now()),
              } satisfies RowState,
            });
        } catch {
          // The row itself cannot be written: the warning says enough.
        }
      }
    }
  }

  // ---- The run ----

  const principal = await store.getResource(context.subject);
  const previous = principal.get(statusProperty);
  const { lease: _, ...before } = isPlainObject(previous) ? previous : {};
  const lastFull = Date.parse(String(before.lastFull ?? ''));
  // A run that stopped at its deadline goes on as the run it was.
  const resumed = before.more === true;
  const full =
    options.full === true ||
    (resumed && before.full === true) ||
    !Number.isFinite(lastFull) ||
    started - lastFull >= DAY;
  summary.full = full;
  const earlier = Date.parse(String(before.runStart ?? ''));
  runStarted = resumed && Number.isFinite(earlier) ? earlier : started;
  // What an earlier slice could not read still misses from this run.
  if (resumed && before.incomplete === true) summary.incomplete = true;

  try {
    await syncUsers();
    progress('Reading data sources…');
    const sources = await readAll('data_sources', 'data_source');

    if (!sources.complete) {
      summary.incomplete = true;
      warn(
        `The data sources were not read to their end: ${sources.errors.join('; ') || 'incomplete'}`,
      );
    }

    for (const observation of sources.observations) {
      if (cut()) break;
      if (typeof observation.raw.id !== 'string' || trashed(observation.raw))
        continue;

      try {
        await syncDataSource(observation.raw, full);
      } catch (error) {
        unlessOver(error);
        summary.incomplete = true;
        warn(
          `${dataSourceTitle(observation.raw) || 'A data source'} could not be synced: ${messageOf(error)}`,
        );
      }
    }

    await syncWorkspacePages();
    progress('Linking related rows…');
    await resolveRelations();
    await syncBodies();
    if (waiting)
      warn(
        `Edits made in Atomic wait to be sent (${waiting}): this sync may only read Notion. Sync from the account's page to send them.`,
      );
    summary.error = null;
    if (!summary.incomplete && !summary.more)
      summary.lastSuccess = new Date(now()).toISOString();
  } catch (error) {
    // The other run writes the status from here on.
    if (error instanceof SyncBusyError) throw error;

    if (spent(error)) {
      summary.more = true;
      summary.error = null;
    } else {
      summary.incomplete = true;
      summary.error = messageOf(error).slice(0, 1024);
    }
  }

  const status = lease.release({
    ...before,
    ...summary,
    more: summary.more === true,
    runStart: new Date(runStarted).toISOString(),
    ...(summary.lastSuccess ? {} : { lastSuccess: before.lastSuccess }),
    lastFull:
      full && !summary.incomplete && !summary.more
        ? new Date(runStarted).toISOString()
        : before.lastFull,
    rows: rows.size,
  });
  // With the write budget spent the status cannot be saved either; the
  // host runs the next slice by itself.
  await (summary.more ? status.catch(unlessOver) : status);
  progress('');
  if (summary.error) throw new Error(summary.error);

  return summary;
}
