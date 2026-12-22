// @wc-ignore-file
/**
 * The Notion lens: what a data source's columns are in Atomic, and a page's
 * property values in both directions.
 *
 * The Syncables reader interprets a page's `properties` against its data
 * source (Runtime Schemas, `x-runtime-schema` in the catalog document): it
 * gives every value keyed by the column's stable id, and a select, status or
 * multi-select value as option ids. Those values are still Notion's shapes
 * (rich text arrays, `{ start, end }` dates, formula and rollup objects).
 * Turning them into Atomic values is this module, which holds every Notion
 * name so that `syncables/src` holds none.
 *
 * Reading gives neutral values (text, numbers, option ids, user ids, page
 * ids, file references); `sync.ts` binds the ids to Atomic resources.
 * Writing takes the same neutral values back to a Notion `properties`
 * payload, for the types Notion lets a client set.
 */
import type { RuntimeClass, RuntimeMembers } from 'syncables/browser';
import { isPlainObject } from '../util.js';
import type { ColumnSpec } from '../runtimeTables.js';
import {
  chunkRichText,
  markdownToRichText,
  richTextIsLossy,
  richTextToMarkdown,
  richTextToPlain,
} from './richText.js';

/** Notion property types a client may set (page property values reference). */
const WRITABLE = new Set([
  'title',
  'rich_text',
  'number',
  'checkbox',
  'url',
  'email',
  'phone_number',
  'select',
  'status',
  'multi_select',
  'date',
  'people',
  'relation',
]);

const KIND: Record<string, ColumnSpec['kind'] | undefined> = {
  title: 'name',
  rich_text: 'markdown',
  number: 'float',
  checkbox: 'boolean',
  url: 'string',
  email: 'string',
  phone_number: 'string',
  select: 'select',
  status: 'select',
  multi_select: 'multiSelect',
  date: 'timestamp',
  people: 'references',
  relation: 'references',
  files: 'files',
  formula: 'string',
  rollup: 'string',
  unique_id: 'string',
  verification: 'string',
  place: 'string',
  created_time: 'timestamp',
  last_edited_time: 'timestamp',
  created_by: 'reference',
  last_edited_by: 'reference',
  // A button holds no value.
  button: undefined,
};

/** A hex colour per Notion option colour name (the host derives the chip's shade from it). */
const OPTION_COLOURS: Readonly<Record<string, string>> = {
  default: '#8A8A8A',
  gray: '#8A8A8A',
  brown: '#A9825E',
  orange: '#CC7B54',
  yellow: '#CC9A44',
  green: '#6E9B7B',
  blue: '#4C6FA5',
  purple: '#7C7BB8',
  pink: '#B5657A',
  red: '#C0504D',
};

/** The id of the second column a date range needs: its end. */
export const endColumn = (id: string): string => `${id}:end`;

/** What a column's cells point at, when they are references. */
export type ReferenceTarget =
  | { kind: 'user' }
  | { kind: 'page'; dataSource?: string };

export interface NotionColumn extends ColumnSpec {
  /** Notion's property type. */
  type: string;
  /** The property's current name, which a write is keyed by. */
  key: string;
  target?: ReferenceTarget;
  /** The date column this one is the end of. */
  endOf?: string;
}

const definitionsById = (
  dataSource: unknown,
): Map<string, Record<string, unknown>> => {
  const out = new Map<string, Record<string, unknown>>();
  const properties = isPlainObject(dataSource)
    ? dataSource.properties
    : undefined;
  if (isPlainObject(properties))
    for (const definition of Object.values(properties))
      if (isPlainObject(definition) && typeof definition.id === 'string')
        out.set(definition.id, definition);

  return out;
};

/**
 * The columns of one data source: the class the reader derived from it
 * (ids, names, types, option names), with what only the data source object
 * itself carries (option colours, a relation's target).
 */
export function notionColumns(
  derived: RuntimeClass,
  dataSource: unknown,
): NotionColumn[] {
  const definitions = definitionsById(dataSource);
  const columns: NotionColumn[] = [];

  for (const [id, property] of Object.entries(derived.properties)) {
    const kind = KIND[property.type];
    if (!kind) continue;
    const definition = definitions.get(id);
    const detail = isPlainObject(definition?.[property.type])
      ? (definition![property.type] as Record<string, unknown>)
      : {};
    const colours = new Map<string, string>();
    if (Array.isArray(detail.options))
      for (const option of detail.options)
        if (isPlainObject(option) && typeof option.id === 'string')
          colours.set(option.id, String(option.color ?? 'default'));
    const target: ReferenceTarget | undefined =
      property.type === 'relation'
        ? {
            kind: 'page',
            ...(typeof detail.data_source_id === 'string'
              ? { dataSource: detail.data_source_id }
              : {}),
          }
        : ['people', 'created_by', 'last_edited_by'].includes(property.type)
          ? { kind: 'user' }
          : undefined;

    columns.push({
      id,
      name: property.name,
      key: property.name,
      type: property.type,
      kind,
      writable: WRITABLE.has(property.type),
      ...(typeof property.description === 'string' && property.description
        ? { description: property.description }
        : {}),
      ...(property.options
        ? {
            options: Object.entries(property.options).map(([option, name]) => ({
              id: option,
              name: name ?? option,
              color:
                OPTION_COLOURS[colours.get(option) ?? 'default'] ??
                OPTION_COLOURS.default!,
            })),
          }
        : {}),
      ...(target ? { target } : {}),
    });

    // A date may be a range: its end is a column of its own, shown after it.
    if (property.type === 'date')
      columns.push({
        id: endColumn(id),
        name: `${property.name} (end)`,
        key: property.name,
        type: 'date',
        kind: 'timestamp',
        writable: true,
        endOf: id,
        optional: true,
      });
  }

  return columns;
}

/** A file a cell holds: where to fetch it now, and what stays the same about it. */
export interface FileReference {
  name: string;
  url: string;
  /** The URL without its query: a pre-signed URL's signature changes per read. */
  key: string;
  /** Hosted by Notion: its URL expires, about an hour after the read. */
  hosted: boolean;
}

/** Values by column id. Option, user and page values are still Notion ids. */
export type NeutralValue =
  | string
  | number
  | boolean
  | string[]
  | FileReference[]
  | undefined;

export interface ReadValues {
  values: Record<string, NeutralValue>;
  /** Columns whose value Markdown cannot hold in full; never written back. */
  lossy: string[];
  /** Columns whose relation list Notion cut (`has_more`). */
  truncated: string[];
}

/** Milliseconds since the epoch for a Notion date or date-time, or undefined. */
export function notionTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + 'T00:00:00Z')
    : Date.parse(value);

  return Number.isFinite(ms) ? ms : undefined;
}

const isDateOnly = (value: unknown): boolean =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

const withoutQuery = (url: string): string => {
  try {
    const parsed = new URL(url);

    return parsed.origin + parsed.pathname;
  } catch {
    return url;
  }
};

function fileReferences(value: unknown): FileReference[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap(file => {
    if (!isPlainObject(file)) return [];
    const hosted = isPlainObject(file.file) ? file.file.url : undefined;
    const external = isPlainObject(file.external)
      ? file.external.url
      : undefined;
    const url = typeof hosted === 'string' ? hosted : external;
    if (typeof url !== 'string' || !url.startsWith('https://')) return [];

    return [
      {
        name: typeof file.name === 'string' && file.name ? file.name : 'file',
        url,
        key: withoutQuery(url),
        hosted: typeof hosted === 'string',
      },
    ];
  });
}

const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(item =>
        isPlainObject(item) && typeof item.id === 'string' ? [item.id] : [],
      )
    : [];

/** A read-only value as the text Notion would show for it. */
export function displayText(type: string, value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;

  switch (type) {
    case 'title':
    case 'rich_text':
      return richTextToPlain(value) || undefined;
    case 'string':
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return typeof value === 'string' && value ? value : undefined;
    case 'number':
      return typeof value === 'number' ? String(value) : undefined;
    case 'boolean':
    case 'checkbox':
      return typeof value === 'boolean' ? String(value) : undefined;
    case 'select':
    case 'status':
      return isPlainObject(value) && typeof value.name === 'string'
        ? value.name
        : undefined;
    case 'multi_select':
      return (
        (Array.isArray(value) ? value : [])
          .map(option => displayText('select', option))
          .filter(Boolean)
          .join(', ') || undefined
      );
    case 'date':
      return isPlainObject(value) && typeof value.start === 'string'
        ? value.start + (typeof value.end === 'string' ? ` → ${value.end}` : '')
        : undefined;
    case 'people':
      return (
        (Array.isArray(value) ? value : [])
          .map(user =>
            isPlainObject(user) && typeof user.name === 'string'
              ? user.name
              : '',
          )
          .filter(Boolean)
          .join(', ') || undefined
      );
    case 'created_by':
    case 'last_edited_by':
      return isPlainObject(value) && typeof value.name === 'string'
        ? value.name
        : undefined;
    case 'unique_id':
      return isPlainObject(value) && typeof value.number === 'number'
        ? (typeof value.prefix === 'string' && value.prefix
            ? value.prefix + '-'
            : '') + String(value.number)
        : undefined;
    case 'verification':
      return isPlainObject(value) && typeof value.state === 'string'
        ? value.state
        : undefined;
    case 'place':
      return isPlainObject(value)
        ? [value.name, value.address].find(
            (part): part is string => typeof part === 'string' && !!part,
          )
        : undefined;
    case 'formula':
      return isPlainObject(value) && typeof value.type === 'string'
        ? displayText(value.type, value[value.type])
        : undefined;

    case 'rollup': {
      if (!isPlainObject(value) || typeof value.type !== 'string')
        return undefined;
      if (value.type !== 'array')
        return displayText(value.type, value[value.type]);

      return (
        (Array.isArray(value.array) ? value.array : [])
          .map(item =>
            isPlainObject(item) && typeof item.type === 'string'
              ? displayText(item.type, item[item.type])
              : undefined,
          )
          .filter(Boolean)
          .join(', ') || undefined
      );
    }

    default:
      return undefined;
  }
}

/**
 * One page's values, by column id, from the members the reader interpreted.
 * A column the page has no value for is absent, and so cleared in Atomic.
 */
export function readValues(
  columns: readonly NotionColumn[],
  members: Pick<RuntimeMembers, 'values'>,
  page: unknown,
): ReadValues {
  const result: ReadValues = { values: {}, lossy: [], truncated: [] };
  const raw =
    isPlainObject(page) && isPlainObject(page.properties)
      ? page.properties
      : {};

  for (const column of columns) {
    if (column.endOf) continue;
    const value = Object.hasOwn(members.values, column.id)
      ? members.values[column.id]
      : undefined;
    let out: NeutralValue;

    switch (column.type) {
      case 'title':
        out = richTextToPlain(value) || undefined;
        break;
      case 'rich_text':
        out = richTextToMarkdown(value) || undefined;
        if (richTextIsLossy(value)) result.lossy.push(column.id);
        break;
      case 'number':
        out = typeof value === 'number' ? value : undefined;
        break;
      case 'checkbox':
        out = value === true;
        break;
      case 'url':
      case 'email':
      case 'phone_number':
        out = typeof value === 'string' && value ? value : undefined;
        break;
      case 'select':
      case 'status':
        // The reader gives the option's id.
        out = typeof value === 'string' && value ? [value] : undefined;
        break;
      case 'multi_select':
        out =
          Array.isArray(value) && value.length
            ? value.filter((id): id is string => typeof id === 'string')
            : undefined;
        break;

      case 'date': {
        const date = isPlainObject(value) ? value : {};
        out = notionTime(date.start);
        const end = notionTime(date.end);
        if (end !== undefined) result.values[endColumn(column.id)] = end;
        break;
      }

      case 'created_time':
      case 'last_edited_time':
        out = notionTime(value);
        break;
      case 'people':
        out = ids(value).length ? ids(value) : undefined;
        break;
      case 'created_by':
      case 'last_edited_by':
        out = ids([value]).length ? ids([value]) : undefined;
        break;

      case 'relation': {
        out = ids(value).length ? ids(value) : undefined;
        const member = Object.values(raw).find(
          item => isPlainObject(item) && item.id === column.id,
        );
        if (isPlainObject(member) && member.has_more === true)
          result.truncated.push(column.id);
        break;
      }

      case 'files': {
        const files = fileReferences(value);
        out = files.length ? files : undefined;
        break;
      }

      default:
        out = displayText(column.type, value);
    }

    if (out !== undefined) result.values[column.id] = out;
  }

  return result;
}

/** An option a cell holds: Notion's id, or only a name for one made in Atomic. */
export interface OptionChoice {
  id?: string;
  name: string;
}

/** The value of one edited cell, in the terms a write needs. */
export type WriteValue =
  | { kind: 'text'; value: string | undefined }
  | { kind: 'number'; value: number | undefined }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'options'; value: OptionChoice[] }
  | { kind: 'ids'; value: string[] }
  | {
      kind: 'date';
      start: number | undefined;
      end: number | undefined;
      /** Whether Notion last held this value as a date without a time. */
      dateOnly: boolean;
    };

const option = (choice: OptionChoice) =>
  choice.id ? { id: choice.id } : { name: choice.name };

const dateText = (ms: number, dateOnly: boolean): string => {
  const iso = new Date(ms).toISOString();

  return dateOnly && iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
};

/**
 * The Notion value for one column, as `PATCH /pages/{id}` and `POST /pages`
 * take it under `properties`. Undefined for a type a client cannot set, or a
 * value of the wrong kind: the column is then left out of the write.
 */
export function writeValue(
  column: Pick<NotionColumn, 'type' | 'writable'>,
  value: WriteValue,
): Record<string, unknown> | undefined {
  if (!column.writable) return undefined;

  switch (column.type) {
    case 'title':
      return value.kind === 'text'
        ? {
            title: chunkRichText([
              { type: 'text', text: { content: value.value ?? '' } },
            ]),
          }
        : undefined;
    case 'rich_text':
      return value.kind === 'text'
        ? { rich_text: chunkRichText(markdownToRichText(value.value ?? '')) }
        : undefined;
    case 'number':
      return value.kind === 'number'
        ? { number: value.value ?? null }
        : undefined;
    case 'checkbox':
      return value.kind === 'boolean' ? { checkbox: value.value } : undefined;
    case 'url':
    case 'email':
    case 'phone_number':
      return value.kind === 'text'
        ? { [column.type]: value.value || null }
        : undefined;
    case 'select':
    case 'status':
      // One option at most; more is refused before it gets here.
      return value.kind === 'options' && value.value.length <= 1
        ? { [column.type]: value.value[0] ? option(value.value[0]) : null }
        : undefined;
    case 'multi_select':
      return value.kind === 'options'
        ? { multi_select: value.value.map(option) }
        : undefined;
    case 'date':
      if (value.kind !== 'date') return undefined;
      // An end without a start is no date; Notion would refuse it.
      if (value.start === undefined)
        return value.end === undefined ? { date: null } : undefined;

      return {
        date: {
          start: dateText(value.start, value.dateOnly),
          end:
            value.end === undefined
              ? null
              : dateText(value.end, value.dateOnly),
        },
      };
    case 'people':
      return value.kind === 'ids'
        ? { people: value.value.map(id => ({ object: 'user', id })) }
        : undefined;
    case 'relation':
      return value.kind === 'ids'
        ? { relation: value.value.map(id => ({ id })) }
        : undefined;
    default:
      return undefined;
  }
}

/** Whether Notion holds this page's date column without a time. */
export function dateOnlyIn(page: unknown, columnId: string): boolean {
  const properties = isPlainObject(page) ? page.properties : undefined;
  if (!isPlainObject(properties)) return true;
  const member = Object.values(properties).find(
    item => isPlainObject(item) && item.id === columnId,
  );
  const date = isPlainObject(member) ? member.date : undefined;

  // No date yet: a new one is a date without a time when it falls on midnight UTC.
  return isPlainObject(date) ? isDateOnly(date.start) : true;
}

/** A page's title, wherever its title property is: for a page outside a data source. */
export function pageTitle(page: unknown): string {
  const properties = isPlainObject(page) ? page.properties : undefined;
  if (!isPlainObject(properties)) return '';
  const title = Object.values(properties).find(
    item => isPlainObject(item) && item.type === 'title',
  );

  return isPlainObject(title) ? richTextToPlain(title.title) : '';
}

/** A data source's title. */
export function dataSourceTitle(dataSource: unknown): string {
  return isPlainObject(dataSource) ? richTextToPlain(dataSource.title) : '';
}
