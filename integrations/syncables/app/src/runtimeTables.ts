// @wc-ignore-file
/**
 * Tables for records whose columns are defined at runtime (Runtime Schemas,
 * `x-runtime-schema`): one Atomic Table, one Class and one Property per
 * column for each describing object, such as a Notion data source.
 *
 * Nothing here knows a provider. A lens (`notion/lens.ts`) says what the
 * columns are; this module keeps the Atomic side in step with them:
 *
 * - every resource it makes is found again by a source key (the published
 *   `syncable-source-key` term), never by its name, so a rename in the
 *   provider renames the Property and keeps its cells;
 * - a Property is keyed by the column's stable id and its datatype: a column
 *   that changes type gets a new Property, and the old one keeps its values;
 * - an option column is the host's own select column: a Property that `isA`
 *   SelectProperty, datatype `resourceArray`, `classtype` Tag, whose
 *   `allowsOnly` lists one Tag per option (a child of the Property), so a
 *   cell shows a coloured chip and a rename or recolour leaves the rows alone.
 *
 * These Classes and Properties are data of the drive (the person's own
 * columns), unlike the fixed Syncables terms under
 * `https://atomicdata.dev/syncables/v1`.
 */
import { canonicalValue } from './sourceKey.js';
import type { SyncablePrincipal } from './sourceKey.js';
import type { HostResource, WorkspaceStore } from './hostTypes.js';

const P = 'https://atomicdata.dev/properties/';
const D = 'https://atomicdata.dev/datatypes/';
const C = 'https://atomicdata.dev/classes/';

export const atomic = {
  name: P + 'name',
  description: P + 'description',
  shortname: P + 'shortname',
  parent: P + 'parent',
  isA: P + 'isA',
  datatype: P + 'datatype',
  classtype: P + 'classtype',
  requires: P + 'requires',
  recommends: P + 'recommends',
  allowsOnly: P + 'allowsOnly',
  max: P + 'max',
  color: P + 'color',
  downloadUrl: P + 'downloadURL',
  class: C + 'Class',
  property: C + 'Property',
  table: C + 'Table',
  tag: C + 'Tag',
  selectProperty: C + 'SelectProperty',
  document: C + 'DocumentV2',
} as const;

export type ColumnKind =
  /** The record's title: Atomic's own `name`, no Property of its own. */
  | 'name'
  | 'markdown'
  | 'string'
  | 'float'
  | 'boolean'
  | 'timestamp'
  | 'select'
  | 'multiSelect'
  | 'reference'
  | 'references'
  | 'files';

export interface ColumnOption {
  id: string;
  name: string;
  /** A hex colour. */
  color?: string;
}

export interface ColumnSpec {
  /** The column's stable id in the provider. */
  id: string;
  name: string;
  description?: string;
  kind: ColumnKind;
  /** Whether the provider lets a client set the value. */
  writable: boolean;
  options?: ColumnOption[];
  /** Made only once a record holds a value for it. */
  optional?: boolean;
}

const DATATYPE: Record<Exclude<ColumnKind, 'name'>, string> = {
  markdown: D + 'markdown',
  string: D + 'string',
  float: D + 'float',
  boolean: D + 'boolean',
  timestamp: D + 'timestamp',
  select: D + 'resourceArray',
  multiSelect: D + 'resourceArray',
  reference: D + 'atomicURL',
  references: D + 'resourceArray',
  files: D + 'resourceArray',
};

/** A shortname as the host requires: lowercase ASCII letters and digits, dashes between. */
export function slug(name: string, fallback: string): string {
  const made = (text: string) =>
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '');

  return made(name) || made(fallback) || 'untitled';
}

export const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalValue(left)) ===
  JSON.stringify(canonicalValue(right));

/** Every resource with this value that can be read. */
export async function readAllWith<Row extends { error?: unknown }>(
  store: {
    query(args: {
      property: string;
      value: string;
      page: number;
      pageSize: number;
    }): Promise<string[]>;
    getMany(subjects: string[]): Promise<Row[]>;
  },
  args: { property: string; value: string },
): Promise<Exclude<Row, { error: string }>[]> {
  const subjects = new Set<string>();

  for (let page = 0; ; page++) {
    if (page === 1000)
      throw new Error('Atomic query limit reached; nothing was changed');
    const chunk = await store.query({ ...args, page, pageSize: 100 });
    for (const subject of chunk) subjects.add(subject);
    if (chunk.length < 100) break;
  }

  const all = [...subjects];
  const found: Exclude<Row, { error: string }>[] = [];
  for (let i = 0; i < all.length; i += 100)
    for (const row of await store.getMany(all.slice(i, i + 100)))
      if (!row.error) found.push(row as (typeof found)[number]);

  return found;
}

/** Sets what differs and saves once. True when anything changed. */
export async function saveChanges(
  row: Pick<HostResource, 'get' | 'set' | 'remove' | 'save'>,
  values: Record<string, unknown>,
  remove: readonly string[] = [],
  beforeWrite?: () => Promise<void>,
): Promise<boolean> {
  const changed = Object.entries(values).filter(
    ([property, value]) =>
      value !== undefined && !same(row.get(property), value),
  );
  const removed = remove.filter(
    property =>
      row.get(property) !== undefined &&
      !changed.some(([name]) => name === property),
  );
  for (const [property, value] of changed) row.set(property, value);
  for (const property of removed) row.remove(property);
  if (!changed.length && !removed.length) return false;
  await beforeWrite?.();
  await row.save();

  return true;
}

export interface NodeScope {
  proxyOrigin: string;
  platform: string;
  principal: SyncablePrincipal;
  /** The published `syncable-source-key` and `syncable-node-kind` terms. */
  sourceKeyProperty: string;
  nodeKindProperty: string;
  beforeWrite?: () => Promise<void>;
}

/** Finds and makes the resources a lens owns, each by its source key. */
export function createNodes(store: WorkspaceStore, scope: NodeScope) {
  const cache = new Map<string, HostResource>();

  /** The key of something this lens made that is not a provider record. */
  const key = (role: string, ...ids: string[]): string => {
    const serialized = JSON.stringify(
      canonicalValue({
        version: 3,
        kind: 'lens',
        proxyOrigin: scope.proxyOrigin,
        platform: scope.platform,
        principal: scope.principal,
        role,
        ids,
      }),
    );
    if (serialized.length > 2000)
      throw new Error(
        'The source identity exceeds the 2000 character query limit',
      );

    return serialized;
  };

  const children = (parent: string) =>
    readAllWith(store, { property: atomic.parent, value: parent });

  /** Remembers resources read in bulk, so later lookups need no query. */
  const remember = (rows: Iterable<HostResource>) => {
    for (const row of rows) {
      const saved = row.get(scope.sourceKeyProperty);
      if (typeof saved === 'string' && saved) cache.set(saved, row);
    }
  };

  async function find(sourceKey: string): Promise<HostResource | undefined> {
    const cached = cache.get(sourceKey);
    if (cached) return cached;
    const matches = await readAllWith(store, {
      property: scope.sourceKeyProperty,
      value: sourceKey,
    });
    if (matches.length > 1) throw new Error('The source identity is ambiguous');
    if (matches[0]) cache.set(sourceKey, matches[0]);

    return matches[0];
  }

  const patch = (
    row: HostResource,
    values: Record<string, unknown>,
    remove?: readonly string[],
  ) => saveChanges(row, values, remove, scope.beforeWrite);

  async function create(args: {
    key?: string;
    kind: string;
    parent: string;
    isA: string[];
    values: Record<string, unknown>;
  }): Promise<HostResource> {
    await scope.beforeWrite?.();
    const row = await store.newResource({
      parent: args.parent,
      isA: args.isA,
      propVals: {
        ...(args.key ? { [scope.sourceKeyProperty]: args.key } : {}),
        [scope.nodeKindProperty]: args.kind,
        ...Object.fromEntries(
          Object.entries(args.values).filter(
            ([, value]) => value !== undefined,
          ),
        ),
      },
    });
    if (args.key) cache.set(args.key, row);

    return row;
  }

  /** The resource with this key: made when absent, else brought up to date. */
  async function ensure(args: {
    key: string;
    kind: string;
    parent: string;
    isA: string[];
    values: Record<string, unknown>;
    /** Set on creation only: a person may change them afterwards. */
    initial?: Record<string, unknown>;
  }): Promise<{ row: HostResource; created: boolean; changed: boolean }> {
    const existing = await find(args.key);

    if (existing) {
      const classes = existing.get(atomic.isA);
      const missing = args.isA.filter(
        subject => !(Array.isArray(classes) && classes.includes(subject)),
      );
      const changed = await patch(existing, {
        ...args.values,
        ...(missing.length
          ? {
              [atomic.isA]: [
                ...(Array.isArray(classes) ? (classes as string[]) : []),
                ...missing,
              ],
            }
          : {}),
      });

      return { row: existing, created: false, changed };
    }

    const row = await create({
      ...args,
      values: { ...args.initial, ...args.values },
    });

    return { row, created: true, changed: false };
  }

  const keyOf = (row: HostResource): string | undefined => {
    const value = row.get(scope.sourceKeyProperty);

    return typeof value === 'string' && value ? value : undefined;
  };

  return {
    key,
    /** A resource's own source key, if it has one. */
    keyOf,
    /** What a lens made a resource as (`lens-table`, `lens-property`, ...). */
    kindOf: (row: HostResource) => row.get(scope.nodeKindProperty),
    /** Gives a resource a person made its source key. */
    adopt: async (row: HostResource, sourceKey: string) => {
      await patch(row, { [scope.sourceKeyProperty]: sourceKey });
      cache.set(sourceKey, row);
    },
    find,
    ensure,
    create,
    patch,
    children,
    remember,
    forget: (sourceKey: string) => cache.delete(sourceKey),
  };
}

export type Nodes = ReturnType<typeof createNodes>;

/** A column as Atomic holds it. */
export interface BoundColumn<Spec extends ColumnSpec = ColumnSpec> {
  spec: Spec;
  /** The Property's subject; Atomic's `name` for the title column. */
  property: string;
  /** Option id to Tag subject, for an option column. */
  tagByOption?: Map<string, string>;
  /** Tag subject to its option: no `id` for a Tag a person made in Atomic. */
  optionByTag?: Map<string, { id?: string; name: string }>;
}

export interface RuntimeTable<Spec extends ColumnSpec = ColumnSpec> {
  table: HostResource;
  rowClass: string;
  /** By column id. An optional column is absent until `include` names it. */
  columns: Map<string, BoundColumn<Spec>>;
  created: boolean;
}

/**
 * Brings one describing object's Table, Class and Properties up to date
 * with `columns`. `include` names the optional columns to make.
 */
export async function ensureRuntimeTable<Spec extends ColumnSpec>(
  nodes: Nodes,
  args: {
    /** The describing object's stable id. */
    id: string;
    parent: string;
    name: string;
    description?: string;
    columns: readonly Spec[];
    include?: ReadonlySet<string>;
    /** Extra values for the Table itself. */
    values?: Record<string, unknown>;
  },
): Promise<RuntimeTable<Spec>> {
  const { row: table, created } = await nodes.ensure({
    key: nodes.key('table', args.id),
    kind: 'lens-table',
    parent: args.parent,
    isA: [atomic.table],
    values: { [atomic.name]: args.name, ...args.values },
    // A Table requires a `classtype`, and its row Class is made under it:
    // a stand-in until the Class exists, a few lines down.
    initial: { [atomic.classtype]: atomic.class },
  });
  const { row: klass } = await nodes.ensure({
    key: nodes.key('class', args.id),
    kind: 'lens-class',
    parent: table.subject,
    isA: [atomic.class],
    values: {
      [atomic.description]: args.description || `A row of ${args.name}.`,
    },
    initial: {
      [atomic.shortname]: slug(args.name, 'row'),
      [atomic.requires]: [atomic.name],
    },
  });
  const existing = await nodes.children(klass.subject);
  nodes.remember(existing);
  const taken = new Set(
    existing
      .map(row => row.get(atomic.shortname))
      .filter((name): name is string => typeof name === 'string'),
  );
  const bound = new Map<string, BoundColumn<Spec>>();
  const order: string[] = [];

  for (const spec of args.columns) {
    if (spec.kind === 'name') {
      bound.set(spec.id, { spec, property: atomic.name });
      continue;
    }

    const datatype = DATATYPE[spec.kind];
    const key = nodes.key('property', args.id, spec.id, datatype);
    if (
      spec.optional &&
      !args.include?.has(spec.id) &&
      !(await nodes.find(key))
    )
      continue;
    const select = spec.kind === 'select' || spec.kind === 'multiSelect';
    let shortname = slug(spec.name, 'column');
    for (let n = 2; taken.has(shortname); n++)
      shortname = `${slug(spec.name, 'column')}-${n}`;
    const { row: property, created: made } = await nodes.ensure({
      key,
      kind: 'lens-property',
      parent: klass.subject,
      isA: select
        ? [atomic.property, atomic.selectProperty]
        : [atomic.property],
      values: {
        // A rename in the provider renames the column; its shortname, which
        // filters and formulas may use, stays as it was made.
        [atomic.name]: spec.name,
        [atomic.datatype]: datatype,
        [atomic.description]: spec.description || spec.name,
        ...(select ? { [atomic.classtype]: atomic.tag } : {}),
        ...(spec.kind === 'select' ? { [atomic.max]: 1 } : {}),
      },
      initial: { [atomic.shortname]: shortname },
    });
    if (made) taken.add(shortname);
    const column: BoundColumn<Spec> = { spec, property: property.subject };
    if (select)
      Object.assign(column, await ensureTags(nodes, args.id, spec, property));
    bound.set(spec.id, column);
    order.push(property.subject);
  }

  // Columns the provider no longer has leave the Class (and so the table);
  // their Properties and cells stay. A person's own columns stay listed.
  const ours = new Set(
    existing
      .filter(row => nodes.kindOf(row) === 'lens-property')
      .map(row => row.subject),
  );
  const before = klass.get(atomic.recommends);
  const others = (Array.isArray(before) ? (before as string[]) : []).filter(
    subject => !ours.has(subject) && !order.includes(subject),
  );
  await nodes.patch(klass, { [atomic.recommends]: [...order, ...others] });
  await nodes.patch(table, { [atomic.classtype]: klass.subject });

  return { table, rowClass: klass.subject, columns: bound, created };
}

async function ensureTags(
  nodes: Nodes,
  tableId: string,
  spec: ColumnSpec,
  property: HostResource,
): Promise<Pick<BoundColumn, 'tagByOption' | 'optionByTag'>> {
  const tagByOption = new Map<string, string>();
  const optionByTag = new Map<string, { id?: string; name: string }>();
  const children = (await nodes.children(property.subject)).filter(row =>
    row.hasClasses(atomic.tag),
  );
  nodes.remember(children);
  const keys = new Map(
    (spec.options ?? []).map(option => [
      nodes.key('option', tableId, spec.id, option.id),
      option,
    ]),
  );
  const unkeyed = children.filter(row => !keys.has(nodes.keyOf(row) ?? ''));
  const used = new Set(
    children
      .map(row => row.get(atomic.shortname))
      .filter((name): name is string => typeof name === 'string'),
  );
  const allowed: string[] = [];

  for (const [key, option] of keys) {
    // An option a person made in Atomic, which the provider now has too
    // (a write created it there): the same Tag, from here on by its id.
    const adopt = (await nodes.find(key))
      ? undefined
      : unkeyed.find(
          row => !nodes.keyOf(row) && row.get(atomic.name) === option.name,
        );

    if (adopt) {
      await nodes.adopt(adopt, key);
      unkeyed.splice(unkeyed.indexOf(adopt), 1);
    }

    let shortname = slug(option.name, `option-${option.id}`);
    for (let n = 2; used.has(shortname); n++)
      shortname = `${slug(option.name, `option-${option.id}`)}-${n}`;
    const { row: tag, created } = await nodes.ensure({
      key,
      kind: 'lens-option',
      parent: property.subject,
      isA: [atomic.tag],
      values: {
        [atomic.name]: option.name,
        ...(option.color ? { [atomic.color]: option.color } : {}),
      },
      initial: { [atomic.shortname]: shortname },
    });
    if (created) used.add(shortname);
    tagByOption.set(option.id, tag.subject);
    optionByTag.set(tag.subject, { id: option.id, name: option.name });
    allowed.push(tag.subject);
  }

  // Tags a person added in Atomic stay offered; a write sends their name,
  // and the provider makes the option.
  for (const row of unkeyed) {
    if (nodes.keyOf(row)) continue;
    const name = row.get(atomic.name);
    if (typeof name !== 'string' || !name) continue;
    optionByTag.set(row.subject, { name });
    allowed.push(row.subject);
  }

  await nodes.patch(property, { [atomic.allowsOnly]: allowed });

  return { tagByOption, optionByTag };
}
