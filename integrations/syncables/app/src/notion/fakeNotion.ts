// @wc-ignore-file
/**
 * Test doubles for the Notion workspace sync: a Notion API that answers the
 * requests the sync sends through the proxy, and a view frame's `store`.
 * Used by tests only; the package build does not include this file.
 */
import type { HostResource, WorkspaceStore } from '../hostTypes.js';

// A test double of a JSON API: its bodies are whatever the test put there.
// oxlint-disable-next-line typescript/no-explicit-any
type Any = any;
type Json = Record<string, Any>;

export interface ProxyCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: Any;
}

const plain = (text: string) => [
  { type: 'text', text: { content: text }, plain_text: text, annotations: {} },
];

export const richText = plain;

/** A Notion API holding users, data sources, pages and their Markdown. */
export function fakeNotion(options: { now?: () => number } = {}) {
  const users: Json[] = [];
  const dataSources = new Map<string, Json>();
  const pages = new Map<string, Json>();
  const markdown = new Map<string, Json>();
  /** Answers for block ids passed to the Markdown endpoint. */
  const blocks = new Map<string, Json>();
  const calls: ProxyCall[] = [];
  /** Statuses to answer the next requests with, before the real answer. */
  const failures: { status: number; headers?: Record<string, string> }[] = [];
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  let created = 0;
  let usersStatus = 200;

  // Its own clock, a minute a change, unless it runs beside a real host.
  const stamp = () => new Date(options.now?.() ?? clock).toISOString();

  const tick = (minutes = 1) => {
    clock += minutes * 60_000;

    return stamp();
  };

  /** One page of `results`, as Notion pages a list: at most 100 at a time. */
  const list = (results: Json[], asked: Json = {}) => {
    const size = Math.min(Number(asked?.page_size) || 100, 100);
    const from = Number(asked?.start_cursor) || 0;
    const more = from + size < results.length;

    return {
      object: 'list',
      results: results.slice(from, from + size),
      has_more: more,
      next_cursor: more ? String(from + size) : null,
    };
  };

  const live = (page: Json) => !page.in_trash && !page.archived;

  function addDataSource(id: string, title: string, properties: Json) {
    const named: Json = {};
    for (const [name, definition] of Object.entries<Json>(properties))
      named[name] = { name, ...definition };
    const dataSource = {
      object: 'data_source',
      id,
      title: plain(title),
      url: `https://www.notion.so/${id}`,
      in_trash: false,
      archived: false,
      properties: named,
    };
    dataSources.set(id, dataSource);

    return dataSource;
  }

  function addPage(
    id: string,
    parent: Json,
    properties: Json,
    content?: string | Json,
  ) {
    const page = {
      object: 'page',
      id,
      created_time: stamp(),
      last_edited_time: stamp(),
      created_by: { object: 'user', id: 'user-ann' },
      last_edited_by: { object: 'user', id: 'user-ann' },
      parent,
      in_trash: false,
      archived: false,
      url: `https://www.notion.so/${id}`,
      properties,
    };
    pages.set(id, page);
    if (content !== undefined)
      markdown.set(
        id,
        typeof content === 'string'
          ? { markdown: content, truncated: false, unknown_block_ids: [] }
          : content,
      );

    return page;
  }

  /** A page's stored property for a column id, by the data source's names. */
  function member(page: Json, id: string): Json | undefined {
    return Object.values<Json>(page.properties).find(item => item.id === id);
  }

  function applyProperties(page: Json, payload: Json) {
    const dataSource = dataSources.get(page.parent?.data_source_id);

    for (const [key, value] of Object.entries<Json>(payload ?? {})) {
      let target = member(page, key) ?? page.properties[key];

      if (!target && dataSource) {
        const definition = Object.values<Json>(dataSource.properties).find(
          item => item.id === key || item.name === key,
        );
        if (!definition) throw new Error(`No property ${key}`);
        target = { id: definition.id, type: definition.type };
        page.properties[definition.name] = target;
      }

      if (!target) throw new Error(`No property ${key}`);
      const type = target.type;
      let next = value[type];

      if (type === 'title' || type === 'rich_text')
        next = (next as Json[]).map(item => ({
          annotations: {},
          plain_text: item.text?.content ?? '',
          ...item,
        }));

      if ((type === 'select' || type === 'status') && next) {
        const definition = Object.values<Json>(dataSource!.properties).find(
          item => item.id === target.id,
        )!;
        next = (definition[type].options as Json[]).find(
          option => option.id === next.id || option.name === next.name,
        ) ?? { id: `new-${next.name}`, name: next.name, color: 'default' };
      }

      target[type] = next;
    }
  }

  function handle(call: ProxyCall): { status: number; body: unknown } {
    const { method, path, body } = call;
    const notFound = {
      status: 404,
      body: { object: 'error', code: 'object_not_found', message: 'Not found' },
    };
    let match: RegExpExecArray | null;

    // The token's bot user: who a connection is (the catalog's principal).
    if (method === 'GET' && path === '/v1/users/me')
      return {
        status: 200,
        body: {
          object: 'user',
          id: 'bot-1',
          type: 'bot',
          name: 'Atomic',
          avatar_url: null,
          bot: { workspace_name: 'Example workspace' },
        },
      };

    if (method === 'GET' && path === '/v1/users')
      return usersStatus === 200
        ? { status: 200, body: list(users) }
        : {
            status: usersStatus,
            body: { message: 'Insufficient permissions' },
          };

    if (method === 'POST' && path === '/v1/search') {
      const kind = body?.filter?.value;

      return {
        status: 200,
        body: list(
          kind === 'data_source'
            ? [...dataSources.values()].filter(live)
            : [...pages.values()].filter(live),
          body,
        ),
      };
    }

    if (
      (match = /^\/v1\/data_sources\/([^/]+)$/.exec(path)) &&
      method === 'GET'
    ) {
      const found = dataSources.get(decodeURIComponent(match[1]!));

      return found ? { status: 200, body: found } : notFound;
    }

    if (
      (match = /^\/v1\/data_sources\/([^/]+)\/query$/.exec(path)) &&
      method === 'POST'
    ) {
      const id = decodeURIComponent(match[1]!);
      const since = body?.filter?.last_edited_time?.on_or_after;
      const made = body?.filter?.created_time?.on_or_after;

      return {
        status: 200,
        body: list(
          [...pages.values()].filter(
            page =>
              page.parent?.data_source_id === id &&
              live(page) &&
              (!since || page.last_edited_time >= since) &&
              (!made || page.created_time >= made),
          ),
          body,
        ),
      };
    }

    if ((match = /^\/v1\/pages\/([^/]+)\/markdown$/.exec(path))) {
      const id = decodeURIComponent(match[1]!);

      if (method === 'GET') {
        const found =
          blocks.get(id) ??
          (pages.has(id)
            ? (markdown.get(id) ?? {
                markdown: '',
                truncated: false,
                unknown_block_ids: [],
              })
            : undefined);

        return found
          ? { status: 200, body: { object: 'page_markdown', id, ...found } }
          : notFound;
      }

      const page = pages.get(id);
      if (!page) return notFound;
      const content = {
        markdown: body.replace_content.new_str,
        truncated: false,
        unknown_block_ids: [],
      };
      markdown.set(id, content);
      page.last_edited_time = tick();

      return { status: 200, body: { object: 'page_markdown', id, ...content } };
    }

    if ((match = /^\/v1\/pages\/([^/]+)$/.exec(path))) {
      const page = pages.get(decodeURIComponent(match[1]!));
      if (!page) return notFound;
      if (method === 'GET') return { status: 200, body: page };
      applyProperties(page, body.properties);
      page.last_edited_time = tick();

      return { status: 200, body: page };
    }

    if (method === 'POST' && path === '/v1/pages') {
      const page = addPage(`created-${++created}`, body.parent, {});
      page.created_by = { object: 'user', id: 'bot-1' };
      const dataSource = dataSources.get(body.parent.data_source_id)!;
      for (const definition of Object.values<Json>(dataSource.properties))
        if (definition.type === 'title')
          page.properties[definition.name] = {
            id: definition.id,
            type: 'title',
            title: [],
          };
      applyProperties(page, body.properties);
      page.last_edited_time = tick();
      page.created_time = page.last_edited_time;
      if (body.markdown)
        markdown.set(page.id, {
          markdown: body.markdown,
          truncated: false,
          unknown_block_ids: [],
        });

      return { status: 200, body: page };
    }

    return { status: 400, body: { message: `Unexpected ${method} ${path}` } };
  }

  return {
    users,
    dataSources,
    pages,
    markdown,
    blocks,
    calls,
    failures,
    addDataSource,
    addPage,
    member,
    tick,
    stamp,
    /** Changes a page as a person would in Notion. */
    edit(id: string, change: (page: Json) => void) {
      const page = pages.get(id)!;
      change(page);
      page.last_edited_time = tick();
    },
    refuseUsers(status: number) {
      usersStatus = status;
    },
    writes: () =>
      calls.filter(
        call => call.method === 'PATCH' || call.path === '/v1/pages',
      ),
    request(args: {
      path: string;
      method: string;
      query: Record<string, string>;
      body?: string;
    }) {
      const call: ProxyCall = {
        method: args.method,
        path: args.path,
        query: args.query,
        ...(args.body !== undefined ? { body: JSON.parse(args.body) } : {}),
      };
      calls.push(call);
      const failure = failures.shift();
      if (failure)
        return {
          status: failure.status,
          headers: failure.headers ?? {},
          body: { message: 'Rate limited' },
        };

      // Like the proxy, answer with a copy: a later edit never reaches back.
      return { headers: {}, ...structuredClone(handle(call)) };
    },
  };
}

export type FakeNotion = ReturnType<typeof fakeNotion>;

const P = 'https://atomicdata.dev/properties/';

/** A view frame's store over an in-memory drive. Values cross it as copies. */
export function fakeStore(
  notion: FakeNotion,
  options: { documents?: boolean; files?: boolean; destroy?: boolean } = {},
) {
  const resources = new Map<string, Map<string, unknown>>();
  const bodies = new Map<string, string>();
  const imports: { url: string; parent: string; filename?: string }[] = [];
  let made = 0;
  let saves = 0;
  /** The subject of every save, in order. */
  const saved: string[] = [];

  const wrap = (subject: string): HostResource => {
    const values = resources.get(subject)!;
    const resource: HostResource = {
      subject,
      get: property =>
        values.has(property)
          ? structuredClone(values.get(property))
          : undefined,
      set: (property, value) => values.set(property, structuredClone(value)),
      remove: property => values.delete(property),
      hasClasses: (...classes) =>
        classes.every(item =>
          ((values.get(P + 'isA') as string[]) ?? []).includes(item),
        ),
      save: async () => {
        saves += 1;
        saved.push(subject);
      },
    };

    if (options.destroy !== false)
      resource.destroy = async () => {
        resources.delete(subject);
        saves += 1;
      };

    return resource;
  };

  const add = (
    parent: string | undefined,
    isA: string[],
    propVals: Record<string, unknown>,
  ) => {
    const subject = `https://drive.example/r/${++made}`;
    resources.set(
      subject,
      new Map<string, unknown>([
        ...(parent ? [[P + 'parent', parent] as const] : []),
        [P + 'isA', isA],
        ...Object.entries(structuredClone(propVals)),
      ]),
    );

    return subject;
  };

  const principal = add(
    undefined,
    ['https://atomicdata.dev/syncables/v1/classes/principal'],
    {
      [P + 'name']: 'Ann at Notion',
    },
  );

  const store: WorkspaceStore = {
    async query({ property, value, page = 0, pageSize = 100 }) {
      const found = [...resources]
        .filter(([, values]) => values.get(property) === value)
        .map(([subject]) => subject);

      return found.slice(page * pageSize, (page + 1) * pageSize);
    },
    async getResource(subject) {
      if (!resources.has(subject)) throw new Error(`No resource ${subject}`);

      return wrap(subject);
    },
    async getMany(subjects) {
      return subjects.map(subject =>
        resources.has(subject)
          ? wrap(subject)
          : { subject, error: 'Not found' },
      );
    },
    async newResource({ parent, isA, propVals }) {
      saves += 1;

      return wrap(add(parent, isA, propVals));
    },
    proxy: { request: async args => notion.request(args) },
  };

  if (options.documents !== false)
    store.documents = {
      getMarkdown: async subject => bodies.get(subject) ?? '',
      read: async subject => ({
        markdown: bodies.get(subject) ?? '',
        version: `v:${bodies.get(subject) ?? ''}`,
      }),
      setMarkdown: async (subject, text, write) => {
        if (
          write?.ifVersion !== undefined &&
          write.ifVersion !== `v:${bodies.get(subject) ?? ''}`
        )
          throw Object.assign(new Error('The body was edited since'), {
            code: 'conflict',
          });
        bodies.set(subject, text);
      },
    };

  if (options.files !== false)
    store.files = {
      importFromUrl: async ({ url, parent, filename }) => {
        imports.push({ url, parent, ...(filename ? { filename } : {}) });
        const subject = add(parent, ['https://atomicdata.dev/classes/File'], {
          [P + 'name']: filename ?? 'file',
        });
        resources
          .get(subject)!
          .set(
            P + 'downloadURL',
            `https://drive.example/download/${subject.split('/').pop()}`,
          );

        return { subject };
      },
    };

  /** Every resource with this name (and class, when given). */
  const named = (name: string, isA?: string): HostResource[] =>
    [...resources]
      .filter(
        ([, values]) =>
          values.get(P + 'name') === name &&
          (!isA || ((values.get(P + 'isA') as string[]) ?? []).includes(isA)),
      )
      .map(([subject]) => wrap(subject));

  return {
    store,
    principal,
    resources,
    bodies,
    imports,
    saves: () => saves,
    saved,
    get: (subject: string) => wrap(subject),
    named,
    /** The one resource with this name. */
    one(name: string, isA?: string): HostResource {
      const found = named(name, isA);
      if (found.length !== 1)
        throw new Error(`${found.length} resources named "${name}"`);

      return found[0]!;
    },
    /** A row a person adds in Atomic. */
    add,
  };
}

export type FakeStore = ReturnType<typeof fakeStore>;
