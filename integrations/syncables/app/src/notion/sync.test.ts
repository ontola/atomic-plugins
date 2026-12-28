import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OpenApiDocument } from 'syncables/browser';
import {
  fakeNotion,
  fakeStore,
  richText,
  type FakeNotion,
  type FakeStore,
} from './fakeNotion.js';
import { SyncBusyError } from '../lease.js';
import {
  supportsNotionWorkspace,
  syncNotionWorkspace,
  type WorkspaceSyncSummary,
  type WorkspaceSyncOptions,
} from './sync.js';

// oxlint-disable-next-line typescript/no-explicit-any
type Loose = any;

const P = 'https://atomicdata.dev/properties/';
const C = 'https://atomicdata.dev/classes/';
const D = 'https://atomicdata.dev/datatypes/';
const T = 'https://atomicdata.dev/syncables/v1/';

/** The catalog document as the proxy serves it: OAD plus this repo's overlays. */
const catalog = JSON.parse(
  readFileSync(
    new URL('../fixtures/notion-complete-catalog.json', import.meta.url),
    'utf8',
  ),
) as OpenApiDocument;

const schema = {
  classes: { 'syncable-record': T + 'classes/syncable-record' },
  properties: Object.fromEntries(
    [
      'syncable-source-key',
      'syncable-node-kind',
      'syncable-mirror-status',
      'syncable-open-target',
    ].map(name => [name, T + 'properties/' + name]),
  ),
};

const HOSTED =
  'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/abc/diagram.png?X-Amz-Expires=3600&X-Amz-Signature=sig1';

const plainText = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
  color: 'default',
};

const option = (id: string, name: string, color = 'default') => ({
  id,
  name,
  color,
});

/** A workspace with two related data sources, people, and loose pages. */
function workspace(): FakeNotion {
  const notion = fakeNotion();
  notion.users.push(
    {
      object: 'user',
      id: 'user-ann',
      type: 'person',
      name: 'Ann',
      avatar_url: 'https://example.com/ann.png',
      person: { email: 'ann@example.com' },
    },
    { object: 'user', id: 'user-bob', type: 'person', name: 'Bob', person: {} },
  );
  notion.addDataSource('ds-tasks', 'Tasks', {
    Task: { id: 'title', type: 'title', title: {} },
    Notes: { id: 'c-notes', type: 'rich_text', rich_text: {} },
    Estimate: { id: 'c-num', type: 'number', number: { format: 'number' } },
    Finished: { id: 'c-check', type: 'checkbox', checkbox: {} },
    Link: { id: 'c-url', type: 'url', url: {} },
    Mail: { id: 'c-mail', type: 'email', email: {} },
    Phone: { id: 'c-phone', type: 'phone_number', phone_number: {} },
    Stage: {
      id: 'c-select',
      type: 'select',
      select: {
        options: [
          option('o-low', 'Low', 'green'),
          option('o-high', 'High', 'red'),
        ],
      },
    },
    State: {
      id: 'c-status',
      type: 'status',
      status: {
        options: [
          option('s-todo', 'To do'),
          option('s-done', 'Complete', 'green'),
        ],
        groups: [],
      },
    },
    Labels: {
      id: 'c-multi',
      type: 'multi_select',
      multi_select: {
        options: [option('l-a', 'Alpha', 'blue'), option('l-b', 'Beta')],
      },
    },
    Due: { id: 'c-date', type: 'date', date: {} },
    Assignees: { id: 'c-people', type: 'people', people: {} },
    Project: {
      id: 'c-rel',
      type: 'relation',
      relation: {
        data_source_id: 'ds-projects',
        type: 'dual_property',
        dual_property: {},
      },
    },
    Attachments: { id: 'c-files', type: 'files', files: {} },
    Score: { id: 'c-formula', type: 'formula', formula: { expression: '1+1' } },
    Total: { id: 'c-rollup', type: 'rollup', rollup: {} },
    Ticket: { id: 'c-uid', type: 'unique_id', unique_id: { prefix: 'T' } },
    Made: { id: 'c-ctime', type: 'created_time', created_time: {} },
    Touched: { id: 'c-etime', type: 'last_edited_time', last_edited_time: {} },
    Maker: { id: 'c-cby', type: 'created_by', created_by: {} },
    Toucher: { id: 'c-eby', type: 'last_edited_by', last_edited_by: {} },
    Press: { id: 'c-button', type: 'button', button: {} },
  });
  notion.addDataSource('ds-projects', 'Projects', {
    Project: { id: 'title', type: 'title', title: {} },
    'Its tasks': {
      id: 'p-rel',
      type: 'relation',
      relation: {
        data_source_id: 'ds-tasks',
        type: 'dual_property',
        dual_property: {},
      },
    },
  });
  notion.addPage(
    'task-1',
    { type: 'data_source_id', data_source_id: 'ds-tasks' },
    {
      Task: { id: 'title', type: 'title', title: richText('Write the plan') },
      Notes: {
        id: 'c-notes',
        type: 'rich_text',
        rich_text: [
          {
            type: 'text',
            text: { content: 'Some ' },
            plain_text: 'Some ',
            annotations: {},
          },
          {
            type: 'text',
            text: { content: 'bold' },
            plain_text: 'bold',
            annotations: { bold: true },
          },
        ],
      },
      Estimate: { id: 'c-num', type: 'number', number: 3.5 },
      Finished: { id: 'c-check', type: 'checkbox', checkbox: true },
      Link: { id: 'c-url', type: 'url', url: 'https://example.com/plan' },
      Mail: { id: 'c-mail', type: 'email', email: 'plan@example.com' },
      Phone: {
        id: 'c-phone',
        type: 'phone_number',
        phone_number: '+31 6 1234',
      },
      Stage: {
        id: 'c-select',
        type: 'select',
        select: option('o-high', 'High', 'red'),
      },
      State: {
        id: 'c-status',
        type: 'status',
        status: option('s-todo', 'To do'),
      },
      Labels: {
        id: 'c-multi',
        type: 'multi_select',
        multi_select: [option('l-a', 'Alpha', 'blue'), option('l-b', 'Beta')],
      },
      Due: {
        id: 'c-date',
        type: 'date',
        date: { start: '2026-12-24', end: '2026-12-26', time_zone: null },
      },
      Assignees: {
        id: 'c-people',
        type: 'people',
        people: [
          { object: 'user', id: 'user-bob', name: 'Bob', type: 'person' },
          { object: 'user', id: 'user-bot', name: 'Importer', type: 'bot' },
        ],
      },
      Project: {
        id: 'c-rel',
        type: 'relation',
        relation: [{ id: 'project-1' }],
        has_more: false,
      },
      Attachments: {
        id: 'c-files',
        type: 'files',
        files: [
          {
            name: 'brief.pdf',
            type: 'file',
            file: {
              url: 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/f1/brief.pdf?X-Amz-Signature=s',
              expiry_time: '2026-12-01T11:00:00.000Z',
            },
          },
        ],
      },
      Score: {
        id: 'c-formula',
        type: 'formula',
        formula: { type: 'number', number: 2 },
      },
      Total: {
        id: 'c-rollup',
        type: 'rollup',
        rollup: {
          type: 'array',
          array: [
            { type: 'number', number: 1 },
            { type: 'title', title: richText('two') },
          ],
          function: 'show_original',
        },
      },
      Ticket: {
        id: 'c-uid',
        type: 'unique_id',
        unique_id: { prefix: 'T', number: 7 },
      },
      Made: {
        id: 'c-ctime',
        type: 'created_time',
        created_time: '2026-11-30T09:00:00.000Z',
      },
      Touched: {
        id: 'c-etime',
        type: 'last_edited_time',
        last_edited_time: '2026-12-01T10:00:00.000Z',
      },
      Maker: {
        id: 'c-cby',
        type: 'created_by',
        created_by: { object: 'user', id: 'user-ann' },
      },
      Toucher: {
        id: 'c-eby',
        type: 'last_edited_by',
        last_edited_by: { object: 'user', id: 'user-ann' },
      },
      Press: { id: 'c-button', type: 'button', button: {} },
    },
    `# Plan\n\nSee the diagram:\n\n![Diagram](${HOSTED.replace(/&/g, '&amp;')})\n`,
  );
  notion.addPage(
    'task-2',
    { type: 'data_source_id', data_source_id: 'ds-tasks' },
    {
      Task: { id: 'title', type: 'title', title: richText('Review') },
      Notes: { id: 'c-notes', type: 'rich_text', rich_text: [] },
      Estimate: { id: 'c-num', type: 'number', number: null },
      Finished: { id: 'c-check', type: 'checkbox', checkbox: false },
      Stage: { id: 'c-select', type: 'select', select: null },
      Labels: { id: 'c-multi', type: 'multi_select', multi_select: [] },
      Due: { id: 'c-date', type: 'date', date: null },
      Assignees: { id: 'c-people', type: 'people', people: [] },
      Project: { id: 'c-rel', type: 'relation', relation: [], has_more: false },
    },
    'Plain text body.\n',
  );
  notion.addPage(
    'project-1',
    { type: 'data_source_id', data_source_id: 'ds-projects' },
    {
      Project: { id: 'title', type: 'title', title: richText('Launch') },
      'Its tasks': {
        id: 'p-rel',
        type: 'relation',
        relation: [{ id: 'task-1' }],
        has_more: false,
      },
    },
  );
  // Search lists a child before its parent.
  notion.addPage(
    'page-child',
    { type: 'page_id', page_id: 'page-root' },
    { title: { id: 'title', type: 'title', title: richText('Meeting notes') } },
    'Agenda\n',
  );
  notion.addPage(
    'page-root',
    { type: 'workspace', workspace: true },
    { title: { id: 'title', type: 'title', title: richText('Handbook') } },
    'Welcome.\n',
  );
  notion.addPage(
    'page-in-row',
    { type: 'page_id', page_id: 'task-1' },
    {
      title: {
        id: 'title',
        type: 'title',
        title: richText('Sub page of a task'),
      },
    },
  );

  return notion;
}

function setup(
  notion = workspace(),
  options: Parameters<typeof fakeStore>[1] = {},
) {
  const drive = fakeStore(notion, options);
  let time = Date.parse('2026-12-01T12:00:00.000Z');
  const context = {
    subject: drive.principal,
    platform: 'notion',
    proxyOrigin: 'https://proxy.example',
    principal: {
      kind: 'authenticated',
      namespace: 'notion',
      subject: 'bot-1',
    } as const,
    connectionId: 'conn-1',
    document: catalog,
    schema,
  };

  const sync = (extra: WorkspaceSyncOptions = {}) => {
    // Each run starts five minutes after the last.
    time += 5 * 60_000;

    return syncNotionWorkspace(drive.store, context, {
      now: () => time,
      sleep: async () => undefined,
      minIntervalMs: 0,
      ...extra,
    });
  };

  return { notion, drive, sync, context };
}

/** The Property of a column, by its name. */
const column = (drive: FakeStore, name: string) =>
  drive.one(name, C + 'Property');
const cell = (drive: FakeStore, row: string, columnName: string) =>
  drive.one(row).get(column(drive, columnName).subject);

describe('the catalog document', () => {
  it('offers a workspace sync only with a runtime schema on pages', () => {
    expect(supportsNotionWorkspace(catalog)).toBe(true);
    const old = structuredClone(catalog) as unknown as Loose;
    delete old.components.crudResources.page['x-runtime-schema'];
    expect(supportsNotionWorkspace(old)).toBe(false);
    const other = structuredClone(catalog) as unknown as Loose;
    other.servers[0].url = 'https://api.example.com/v1';
    expect(supportsNotionWorkspace(other)).toBe(false);
    expect(supportsNotionWorkspace(undefined)).toBe(false);
  });
});

describe('a first sync', () => {
  it('makes a table, a class and a property per column for each data source', async () => {
    const { drive, sync } = setup();
    const summary = await sync();

    expect(summary).toMatchObject({
      incomplete: false,
      full: true,
      tables: 2,
      error: null,
    });
    expect(summary.conflicts).toEqual([]);

    for (const name of ['Tasks', 'Projects', 'People']) {
      const table = drive.one(name, C + 'Table');
      expect(table.get(P + 'parent')).toBe(drive.principal);
      const rowClass = drive.get(table.get(P + 'classtype') as string);
      expect(rowClass.hasClasses(C + 'Class')).toBe(true);
    }

    const datatype = (name: string) => column(drive, name).get(P + 'datatype');
    expect(datatype('Notes')).toBe(D + 'markdown');
    expect(datatype('Estimate')).toBe(D + 'float');
    expect(datatype('Finished')).toBe(D + 'boolean');
    expect(datatype('Link')).toBe(D + 'string');
    expect(datatype('Due')).toBe(D + 'timestamp');
    expect(datatype('Due (end)')).toBe(D + 'timestamp');
    expect(datatype('Assignees')).toBe(D + 'resourceArray');
    expect(datatype('Maker')).toBe(D + 'atomicURL');
    expect(datatype('Score')).toBe(D + 'string');
    // A button holds no value, and the title is Atomic's own name.
    expect(drive.named('Press')).toEqual([]);
    expect(drive.named('Task', C + 'Property')).toEqual([]);

    const tasks = drive.get(
      drive.one('Tasks', C + 'Table').get(P + 'classtype') as string,
    );
    const recommended = tasks.get(P + 'recommends') as string[];
    expect(recommended).toContain(column(drive, 'Estimate').subject);
    expect(recommended).toContain(column(drive, 'Stage').subject);
  });

  it('makes select, status and multi-select columns with a Tag per option', async () => {
    const { drive, sync } = setup();
    await sync();

    for (const name of ['Stage', 'State', 'Labels']) {
      const property = column(drive, name);
      expect(property.hasClasses(C + 'SelectProperty')).toBe(true);
      expect(property.get(P + 'datatype')).toBe(D + 'resourceArray');
      expect(property.get(P + 'classtype')).toBe(C + 'Tag');
    }

    const stage = column(drive, 'Stage');
    const high = drive.one('High', C + 'Tag');
    expect(high.get(P + 'parent')).toBe(stage.subject);
    expect(high.get(P + 'color')).toBe('#C0504D');
    expect(stage.get(P + 'allowsOnly')).toEqual([
      drive.one('Low', C + 'Tag').subject,
      high.subject,
    ]);
    expect(stage.get(P + 'max')).toBe(1);
    expect(column(drive, 'Labels').get(P + 'max')).toBeUndefined();
    expect(cell(drive, 'Write the plan', 'Stage')).toEqual([high.subject]);
    expect(cell(drive, 'Write the plan', 'State')).toEqual([
      drive.one('To do', C + 'Tag').subject,
    ]);
    expect(cell(drive, 'Write the plan', 'Labels')).toEqual([
      drive.one('Alpha', C + 'Tag').subject,
      drive.one('Beta', C + 'Tag').subject,
    ]);
  });

  it('converts every property type to an Atomic value', async () => {
    const { drive, sync } = setup();
    await sync();
    const value = (name: string) => cell(drive, 'Write the plan', name);
    const row = drive.one('Write the plan');

    expect(row.get(P + 'parent')).toBe(drive.one('Tasks', C + 'Table').subject);
    expect(row.hasClasses(schema.classes['syncable-record']!)).toBe(true);
    // That term names a resource in the drive, not a page at Notion.
    expect(row.get(schema.properties['syncable-open-target']!)).toBeUndefined();
    expect(value('Notes')).toBe('Some **bold**');
    expect(value('Estimate')).toBe(3.5);
    expect(value('Finished')).toBe(true);
    expect(value('Link')).toBe('https://example.com/plan');
    expect(value('Mail')).toBe('plan@example.com');
    expect(value('Phone')).toBe('+31 6 1234');
    expect(value('Due')).toBe(Date.parse('2026-12-24T00:00:00Z'));
    expect(value('Due (end)')).toBe(Date.parse('2026-12-26T00:00:00Z'));
    expect(value('Score')).toBe('2');
    expect(value('Total')).toBe('1, two');
    expect(value('Ticket')).toBe('T-7');
    expect(value('Made')).toBe(Date.parse('2026-11-30T09:00:00.000Z'));
    expect(value('Touched')).toBe(Date.parse('2026-12-01T10:00:00.000Z'));

    // Empty values are absent, not empty strings; a checkbox is always a boolean.
    const empty = (name: string) => cell(drive, 'Review', name);
    expect(empty('Notes')).toBeUndefined();
    expect(empty('Estimate')).toBeUndefined();
    expect(empty('Stage')).toBeUndefined();
    expect(empty('Due')).toBeUndefined();
    expect(empty('Finished')).toBe(false);
  });

  it('links people to rows of a People table, also those the workspace does not list', async () => {
    const { drive, sync } = setup();
    await sync();
    const people = drive.one('People', C + 'Table').subject;
    const ann = drive.one('Ann');
    const bob = drive.one('Bob');
    const bot = drive.one('Importer');

    for (const person of [ann, bob, bot])
      expect(person.get(P + 'parent')).toBe(people);
    expect(cell(drive, 'Ann', 'Email')).toBe('ann@example.com');
    expect(cell(drive, 'Write the plan', 'Assignees')).toEqual([
      bob.subject,
      bot.subject,
    ]);
    expect(cell(drive, 'Write the plan', 'Maker')).toBe(ann.subject);
    expect(cell(drive, 'Write the plan', 'Toucher')).toBe(ann.subject);
    expect(column(drive, 'Assignees').get(P + 'classtype')).toBe(
      drive.one('People', C + 'Table').get(P + 'classtype'),
    );
  });

  it('still syncs when the connection may not list users', async () => {
    const notion = workspace();
    notion.refuseUsers(403);
    const { drive, sync } = setup(notion);
    const summary = await sync();

    expect(summary.warnings.join(' ')).toMatch(
      /people of the workspace could not be listed/,
    );
    expect(cell(drive, 'Write the plan', 'Assignees')).toEqual([
      drive.one('Bob').subject,
      drive.one('Importer').subject,
    ]);
    expect(drive.one('Unknown person').get(P + 'parent')).toBe(
      drive.one('People', C + 'Table').subject,
    );
  });

  it('links relations in a second pass, once every row exists', async () => {
    const { drive, sync } = setup();
    await sync();
    const task = drive.one('Write the plan');
    const project = drive.one('Launch');

    // Tasks is read before Projects, so this cell waits for the project's row.
    expect(cell(drive, 'Write the plan', 'Project')).toEqual([project.subject]);
    expect(cell(drive, 'Launch', 'Its tasks')).toEqual([task.subject]);
    expect(column(drive, 'Project').get(P + 'classtype')).toBe(
      drive.one('Projects', C + 'Table').get(P + 'classtype'),
    );
    expect(column(drive, 'Its tasks').get(P + 'classtype')).toBe(
      drive.one('Tasks', C + 'Table').get(P + 'classtype'),
    );
  });

  it('copies the files of a files column into Atomic, under the row', async () => {
    const { drive, sync } = setup();
    await sync();
    const row = drive.one('Write the plan');
    const file = drive.one('brief.pdf');

    expect(file.get(P + 'parent')).toBe(row.subject);
    expect(cell(drive, 'Write the plan', 'Attachments')).toEqual([
      file.subject,
    ]);
    expect(drive.imports).toContainEqual({
      url: 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/f1/brief.pdf?X-Amz-Signature=s',
      parent: row.subject,
      filename: 'brief.pdf',
    });
  });

  it('stores page content as the document body, with its images copied into Atomic', async () => {
    const { drive, notion, sync } = setup();
    const summary = await sync();
    const row = drive.one('Write the plan');
    const image = drive.one('diagram.png');

    expect(summary.bodies).toBe(6);
    expect(drive.imports).toContainEqual({
      url: HOSTED,
      parent: row.subject,
      filename: 'diagram.png',
    });
    expect(drive.bodies.get(row.subject)).toBe(
      `# Plan\n\nSee the diagram:\n\n![Diagram](${image.get(P + 'downloadURL')})\n`,
    );
    expect(drive.bodies.get(drive.one('Review').subject)).toBe(
      'Plain text body.\n',
    );
    expect(
      notion.calls
        .filter(call => call.path.endsWith('/markdown'))
        .every(call => call.query.markdown_version === 'v2'),
    ).toBe(true);
  });

  it('imports a file once: a second sync copies nothing again and sends no body back', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const imported = drive.imports.length;
    const files = [...drive.resources.values()].filter(row =>
      row.get(P + 'downloadURL'),
    ).length;
    const calls = notion.calls.length;
    const summary = await sync();

    expect(imported).toBeGreaterThan(0);
    expect(drive.imports).toHaveLength(imported);
    expect(
      [...drive.resources.values()].filter(row => row.get(P + 'downloadURL')),
    ).toHaveLength(files);
    expect(summary.pushed).toBe(0);
    expect(
      notion.calls
        .slice(calls)
        .filter(
          call => call.method !== 'GET' && !/\/(search|query)$/.test(call.path),
        ),
    ).toEqual([]);
  });

  it('fetches the blocks Notion left out of a long page, and links what it may not read', async () => {
    const notion = workspace();
    notion.markdown.set('task-2', {
      markdown:
        'Start\n\n<unknown url="https://www.notion.so/x#block-a" alt="block-a"/>\n\n<unknown url="https://www.notion.so/x#block-b" alt="block-b"/>\n',
      truncated: true,
      unknown_block_ids: ['block-a', 'block-b'],
    });
    notion.blocks.set('block-a', {
      markdown: 'The missing part',
      truncated: false,
      unknown_block_ids: [],
    });
    const { drive, sync } = setup(notion);
    const summary = await sync();

    expect(drive.bodies.get(drive.one('Review').subject)).toBe(
      'Start\n\nThe missing part\n\n[This part of the page is only available in Notion](https://www.notion.so/x#block-b)\n',
    );
    expect(summary.warnings.join(' ')).toMatch(
      /blocks this connection cannot read/,
    );
  });

  it('puts pages outside data sources in a Pages folder, each under its parent page', async () => {
    const { drive, sync } = setup();
    await sync();
    const folder = drive.one('Pages', C + 'Folder');
    const root = drive.one('Handbook');
    const child = drive.one('Meeting notes');

    expect(folder.get(P + 'parent')).toBe(drive.principal);
    expect(root.get(P + 'parent')).toBe(folder.subject);
    expect(root.hasClasses(C + 'DocumentV2')).toBe(true);
    expect(child.get(P + 'parent')).toBe(root.subject);
    expect(drive.bodies.get(child.subject)).toBe('Agenda\n');
    // A page inside a database row hangs under that row.
    expect(drive.one('Sub page of a task').get(P + 'parent')).toBe(
      drive.one('Write the plan').subject,
    );
    // Search lists database rows too; they are not pages of the folder.
    expect(drive.named('Write the plan')).toHaveLength(1);
  });

  it('records the run on the account', async () => {
    const { drive, sync } = setup();
    await sync();
    const status = drive
      .get(drive.principal)
      .get(schema.properties['syncable-mirror-status']!) as Loose;

    expect(status).toMatchObject({
      added: 6,
      removed: 0,
      pushed: 0,
      tables: 2,
      incomplete: false,
      rows: 6,
    });
    expect(status.lastSuccess).toBeTruthy();
    expect(status.lastFull).toBe(status.lastStart);
  });
});

describe('a later sync', () => {
  it('changes nothing when nothing changed, and asks only for pages edited since', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const saves = drive.saved.length;
    notion.calls.length = 0;
    const summary = await sync();

    expect(summary).toMatchObject({
      full: false,
      added: 0,
      changed: 0,
      removed: 0,
      pushed: 0,
      bodies: 0,
    });
    // Only what the run itself records: that it has the account, each
    // table's read mark, and its status.
    expect(drive.saved.slice(saves)).toEqual([
      drive.principal,
      drive.one('Tasks', C + 'Table').subject,
      drive.one('Projects', C + 'Table').subject,
      drive.principal,
    ]);
    expect(
      notion.calls.filter(call => call.path.endsWith('/markdown')),
    ).toEqual([]);
    expect(notion.writes()).toEqual([]);
    const query = notion.calls.find(
      call => call.path === '/v1/data_sources/ds-tasks/query',
    )!;
    expect(query.body).toEqual({
      page_size: 100,
      // A fixed order, so that a cursor kept between two calls stays valid.
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
      filter: {
        timestamp: 'last_edited_time',
        // The start of the last run, less the overlap for minute rounding.
        last_edited_time: { on_or_after: '2026-12-01T12:03:00.000Z' },
      },
    });
  });

  it('applies a page edited in Notion, and fetches its content again', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    notion.tick(180);
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 8;
      page.properties.Task.title = richText('Review twice');
    });
    notion.markdown.get('task-2')!.markdown = 'A new body.\n';
    notion.calls.length = 0;
    const summary = await sync();
    const row = drive.one('Review twice');

    expect(summary).toMatchObject({ added: 0, changed: 1, bodies: 1 });
    expect(row.get(column(drive, 'Estimate').subject)).toBe(8);
    expect(drive.bodies.get(row.subject)).toBe('A new body.\n');
    expect(
      notion.calls.filter(call => call.path.endsWith('/markdown')),
    ).toHaveLength(1);
  });

  it('renames a column and an option without making new ones', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const estimate = column(drive, 'Estimate').subject;
    const high = drive.one('High', C + 'Tag').subject;
    const tasks = notion.dataSources.get('ds-tasks')!;
    tasks.properties.Effort = { ...tasks.properties.Estimate, name: 'Effort' };
    delete tasks.properties.Estimate;
    tasks.properties.Stage.select.options[1].name = 'Urgent';
    const page = notion.pages.get('task-1')!;
    page.properties.Effort = page.properties.Estimate;
    delete page.properties.Estimate;
    await sync({ full: true });

    expect(column(drive, 'Effort').subject).toBe(estimate);
    expect(drive.named('Estimate')).toEqual([]);
    expect(column(drive, 'Effort').get(P + 'shortname')).toBe('estimate');
    expect(drive.one('Urgent', C + 'Tag').subject).toBe(high);
    expect(cell(drive, 'Write the plan', 'Effort')).toBe(3.5);
  });

  it('removes a row whose page went to the trash, and keeps one that is no longer shared', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    notion.pages.get('task-2')!.in_trash = true;
    notion.pages.delete('project-1');
    const summary = await sync({ full: true });

    expect(summary.removed).toBe(1);
    expect(drive.named('Review')).toEqual([]);
    expect(drive.named('Launch')).toHaveLength(1);
    expect(summary.warnings.join(' ')).toMatch(/no longer shared/);
  });

  it('does not take a page as removed on an incremental run', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    notion.pages.get('task-2')!.in_trash = true;
    const summary = await sync();

    expect(summary.removed).toBe(0);
    expect(drive.named('Review')).toHaveLength(1);
  });
});

describe('edits made in Atomic', () => {
  const edited = async () => {
    const made = setup();
    await made.sync();
    made.notion.calls.length = 0;

    return made;
  };

  const set = (
    drive: FakeStore,
    row: string,
    columnName: string,
    value: unknown,
  ) => drive.one(row).set(column(drive, columnName).subject, value);

  it('sends changed cells as one PATCH keyed by column id', async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Write the plan');
    row.set(P + 'name', 'Write the plan again');
    const name = 'Write the plan again';
    set(drive, name, 'Notes', 'Now *italic* and [a link](https://example.com)');
    set(drive, name, 'Estimate', 5);
    set(drive, name, 'Finished', false);
    set(drive, name, 'Link', 'https://example.com/v2');
    set(drive, name, 'Stage', [drive.one('Low', C + 'Tag').subject]);
    set(drive, name, 'State', [drive.one('Complete', C + 'Tag').subject]);
    set(drive, name, 'Labels', [drive.one('Beta', C + 'Tag').subject]);
    set(drive, name, 'Due (end)', Date.parse('2026-12-28T00:00:00Z'));
    set(drive, name, 'Assignees', [drive.one('Ann').subject]);
    set(drive, name, 'Project', []);
    // Read-only in Notion: an edit of these stays in Atomic until the next read.
    set(drive, name, 'Score', '99');
    const summary = await sync();
    const patches = notion.calls.filter(call => call.method === 'PATCH');

    expect(patches).toHaveLength(1);
    expect(patches[0]!.path).toBe('/v1/pages/task-1');
    expect(patches[0]!.body).toEqual({
      properties: {
        title: {
          title: [{ type: 'text', text: { content: 'Write the plan again' } }],
        },
        'c-notes': {
          rich_text: [
            { type: 'text', text: { content: 'Now ' }, annotations: plainText },
            {
              type: 'text',
              text: { content: 'italic' },
              annotations: { ...plainText, italic: true },
            },
            {
              type: 'text',
              text: { content: ' and ' },
              annotations: plainText,
            },
            {
              type: 'text',
              text: { content: 'a link', link: { url: 'https://example.com' } },
              annotations: plainText,
            },
          ],
        },
        'c-num': { number: 5 },
        'c-check': { checkbox: false },
        'c-url': { url: 'https://example.com/v2' },
        'c-select': { select: { id: 'o-low' } },
        'c-status': { status: { id: 's-done' } },
        'c-multi': { multi_select: [{ id: 'l-b' }] },
        'c-date': { date: { start: '2026-12-24', end: '2026-12-28' } },
        'c-people': { people: [{ object: 'user', id: 'user-ann' }] },
        'c-rel': { relation: [] },
      },
    });
    expect(summary).toMatchObject({ pushed: 1, conflicts: [] });
    // The read before the write is the catalog's write precondition.
    const order = notion.calls.map(call => `${call.method} ${call.path}`);
    expect(order.indexOf('GET /v1/pages/task-1')).toBeLessThan(
      order.indexOf('PATCH /v1/pages/task-1'),
    );
    // The row ends as Notion has the page, read-only cells included.
    expect(cell(drive, name, 'Score')).toBe('2');
    expect(cell(drive, name, 'Estimate')).toBe(5);

    // And the next run has nothing left to send.
    notion.calls.length = 0;
    const again = await sync();
    expect(again.pushed).toBe(0);
    expect(notion.writes()).toEqual([]);
  });

  it("keeps Notion's value when a cell changed on both sides, and still sends the others", async () => {
    const { drive, notion, sync } = await edited();
    set(drive, 'Review', 'Estimate', 1);
    set(drive, 'Review', 'Finished', true);
    notion.tick(180);
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 13;
    });
    const summary = await sync();
    const patches = notion.calls.filter(call => call.method === 'PATCH');

    expect(summary.conflicts).toEqual([
      '"Estimate" of "Review" changed in both Atomic and Notion; Notion\'s value was kept.',
    ]);
    expect(patches.map(call => call.body)).toEqual([
      { properties: { 'c-check': { checkbox: true } } },
    ]);
    expect(cell(drive, 'Review', 'Estimate')).toBe(13);
    expect(cell(drive, 'Review', 'Finished')).toBe(true);
  });

  it('replaces the page content in Notion when only Atomic changed it', async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Review');
    drive.bodies.set(
      row.subject,
      'Plain text body.\n\nAnd a second paragraph.\n',
    );
    const summary = await sync();
    const patches = notion.calls.filter(call => call.method === 'PATCH');

    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      path: '/v1/pages/task-2/markdown',
      body: {
        markdown_version: 'v2',
        type: 'replace_content',
        replace_content: {
          new_str: 'Plain text body.\n\nAnd a second paragraph.\n',
        },
      },
    });
    expect(JSON.stringify(patches[0]!.body)).not.toContain(
      'allow_deleting_content',
    );
    expect(summary).toMatchObject({ pushed: 1, conflicts: [], bodies: 0 });

    // The write moved last_edited_time; the next run neither sends nor fetches again.
    notion.calls.length = 0;
    const again = await sync();
    expect(again).toMatchObject({ pushed: 0, bodies: 0 });
    expect(
      notion.calls.filter(call => call.path.endsWith('/markdown')),
    ).toEqual([]);
  });

  it("keeps Notion's content when the page changed there too", async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Review');
    drive.bodies.set(row.subject, 'My local rewrite.\n');
    notion.tick(180);
    notion.edit('task-2', () => undefined);
    notion.markdown.get('task-2')!.markdown = 'Rewritten in Notion.\n';
    const summary = await sync();

    expect(notion.calls.filter(call => call.method === 'PATCH')).toEqual([]);
    expect(summary.conflicts).toContain(
      'The content of "Review" changed in both Atomic and Notion; Notion\'s version was kept.',
    );
    expect(drive.bodies.get(row.subject)).toBe('Rewritten in Notion.\n');
  });

  it('keeps what someone types while the page is synced, and handles it next time', async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Review');
    notion.tick(180);
    notion.edit('task-2', () => undefined);
    notion.markdown.get('task-2')!.markdown = 'Rewritten in Notion.\n';
    // Someone types after the body was read and before it is written.
    const documents = drive.store.documents!;
    const read = documents.read!;

    documents.read = async subject => {
      const held = await read(subject);
      if (subject === row.subject)
        drive.bodies.set(row.subject, 'Typed meanwhile.\n');

      return held;
    };

    const summary = await sync();
    expect(drive.bodies.get(row.subject)).toBe('Typed meanwhile.\n');
    expect(summary).toMatchObject({ bodies: 0, incomplete: false });
    expect(summary.conflicts.join(' ')).toMatch(
      /"Review" was being edited in Atomic while it was synced; the text was kept/,
    );
    expect(notion.calls.filter(call => call.method === 'PATCH')).toEqual([]);

    // The next run finds an edit made in Atomic on a page that changed in
    // Notion too, and says which side it kept.
    documents.read = read;
    const next = await sync();
    expect(next.conflicts).toContain(
      'The content of "Review" changed in both Atomic and Notion; Notion\'s version was kept.',
    );
    expect(drive.bodies.get(row.subject)).toBe('Rewritten in Notion.\n');
  });

  it('writes over the body unconditionally on a host without versions', async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Review');
    delete drive.store.documents!.read;
    notion.tick(180);
    notion.edit('task-2', () => undefined);
    notion.markdown.get('task-2')!.markdown = 'Rewritten in Notion.\n';

    expect((await sync()).bodies).toBe(1);
    expect(drive.bodies.get(row.subject)).toBe('Rewritten in Notion.\n');
  });

  it('stores a callout as a note and never sends such a page back', async () => {
    const notion = workspace();
    notion.markdown.set('task-2', {
      markdown:
        '<callout icon="💡" color="blue">\n\tMind **this**\n</callout>\n<toggle>\n\tHidden\n</toggle>\n',
      truncated: false,
      unknown_block_ids: [],
    });
    const { drive, sync } = setup(notion);
    await sync();
    const row = drive.one('Review');
    expect(drive.bodies.get(row.subject)).toBe(
      '> [!NOTE]\n> Mind **this**\n\nHidden\n',
    );

    notion.calls.length = 0;
    drive.bodies.set(row.subject, '> [!NOTE]\n> Mind **that**\n\nHidden\n');
    const summary = await sync();

    expect(notion.calls.filter(call => call.method === 'PATCH')).toEqual([]);
    expect(summary.warnings.join(' ')).toMatch(
      /content of "Review" was edited in Atomic but is not sent to Notion: Atomic cannot hold every block/,
    );
  });

  it('sends a note written in Atomic to Notion as a callout', async () => {
    const { drive, notion, sync } = await edited();
    const row = drive.one('Review');
    notion.calls.length = 0;
    drive.bodies.set(row.subject, 'Text.\n\n> [!NOTE]\n> Mind this\n');
    await sync();

    expect(
      notion.calls
        .filter(call => call.method === 'PATCH')
        .map(call => (call.body as Loose).replace_content?.new_str),
    ).toEqual(['Text.\n\n<callout>\n\tMind this\n</callout>\n']);
  });

  it('stops where the host says its budget is spent, and goes on from there', async () => {
    const { drive, sync } = setup();
    const files = drive.store.files!;
    const importFromUrl = files.importFromUrl;

    files.importFromUrl = async () => {
      throw Object.assign(new Error('this slice imported enough'), {
        code: 'rate-limited',
      });
    };

    const first = await sync();
    // Not a failure, and nothing is reported as one.
    expect(first).toMatchObject({ more: true, incomplete: false, error: null });
    expect(first.warnings.join(' ')).not.toMatch(/could not/);
    expect(
      drive.bodies.get(drive.one('Write the plan').subject),
    ).toBeUndefined();

    files.importFromUrl = importFromUrl;
    const next = await sync();
    expect(next.more).not.toBe(true);
    expect(next.incomplete).toBe(false);
    expect(drive.bodies.get(drive.one('Write the plan').subject)).toContain(
      'https://drive.example/download/',
    );
  });

  /** Files are refused, as by a host that was not allowed to contact Notion's. */
  function refuseFiles(drive: FakeStore) {
    const files = drive.store.files!;
    const importFromUrl = files.importFromUrl;

    files.importFromUrl = async () => {
      throw Object.assign(new Error('has to be allowed first'), {
        code: 'forbidden',
      });
    };

    return () => {
      files.importFromUrl = importFromUrl;
    };
  }

  it('copies the files of a page later when the host refused them at first', async () => {
    const { drive, sync } = setup();
    const allow = refuseFiles(drive);
    const first = await sync();
    const page = drive.one('Write the plan').subject;
    expect(first.warnings.join(' ')).toMatch(/has to be allowed first/);
    expect(drive.bodies.get(page)).toContain('amazonaws.com');

    // Not on every run, and a body that got no file is not written again.
    expect((await sync()).bodies).toBe(0);
    expect((await sync()).bodies).toBe(0);
    expect((await sync()).bodies).toBe(0);

    allow();
    for (let run = 0; run < 6; run++) await sync();
    expect(drive.bodies.get(page)).toContain('https://drive.example/download/');
    expect(drive.bodies.get(page)).not.toContain('amazonaws.com');
    expect((await sync({ full: true })).bodies).toBe(0);
  });

  it.each([
    ['images', '!['],
    ['links', '['],
  ])(
    'copies the files of a page that 0.3.0 stored without them, as %s, and leaves its other pages alone',
    async (_name, kept) => {
      const { drive, sync } = setup();
      const allow = refuseFiles(drive);
      const documents = drive.store.documents!;
      const setMarkdown = documents.setMarkdown;
      // A server may keep a link in the place of an image from elsewhere.
      documents.setMarkdown = (subject, markdown, ...rest) =>
        setMarkdown(subject, markdown.replaceAll('![', kept), ...rest);
      await sync();
      allow();

      // 0.3.0 kept no note of a file it could not copy.
      for (const values of drive.resources.values())
        for (const [property, value] of values)
          if ((value as Loose | undefined)?.body?.files) {
            const { bodyFailed: _f, bodyRetry: _r, ...state } = value as Loose;
            const { files: _, ...body } = state.body;
            values.set(property, { ...state, body });
          }

      const page = drive.one('Write the plan').subject;
      expect(drive.bodies.get(page)).toContain('amazonaws.com');
      documents.setMarkdown = setMarkdown;
      expect((await sync()).bodies).toBe(1);
      expect(drive.bodies.get(page)).toContain(
        'https://drive.example/download/',
      );
      expect((await sync()).bodies).toBe(0);
    },
  );

  it('keeps an edit made in a page that still misses its files', async () => {
    const { drive, sync } = setup();
    const allow = refuseFiles(drive);
    await sync();
    const page = drive.one('Write the plan').subject;
    drive.bodies.set(page, 'Typed in Atomic.\n');

    allow();
    await sync({ full: true });
    for (let run = 0; run < 6; run++) await sync();
    expect(drive.bodies.get(page)).toBe('Typed in Atomic.\n');
  });

  it('never replaces content that held blocks it could not read', async () => {
    const notion = workspace();
    notion.markdown.set('task-2', {
      markdown:
        'Start\n\n<unknown url="https://www.notion.so/x#block-b" alt="block-b"/>\n',
      truncated: true,
      unknown_block_ids: ['block-b'],
    });
    const { drive, sync } = setup(notion);
    await sync();
    notion.calls.length = 0;
    drive.bodies.set(drive.one('Review').subject, 'Replaced.\n');
    const summary = await sync();

    expect(notion.calls.filter(call => call.method === 'PATCH')).toEqual([]);
    expect(summary.warnings.join(' ')).toMatch(
      /content of "Review" was edited in Atomic but is not sent to Notion: Notion holds blocks/,
    );
  });

  it('does not replace content that holds files Notion hosts', async () => {
    const { drive, notion, sync } = await edited();
    drive.bodies.set(
      drive.one('Write the plan').subject,
      '# Plan\n\nNo image any more.\n',
    );
    const summary = await sync();

    expect(notion.calls.filter(call => call.method === 'PATCH')).toEqual([]);
    expect(summary.warnings.join(' ')).toMatch(/holds files Notion hosts/);
  });

  it('creates a page for a row added in Atomic, once', async () => {
    const { drive, notion, sync } = await edited();
    const table = drive.one('Tasks', C + 'Table');
    const subject = drive.add(
      table.subject,
      [table.get(P + 'classtype') as string],
      {
        [P + 'name']: 'Made in Atomic',
        [column(drive, 'Estimate').subject]: 2,
        [column(drive, 'Stage').subject]: [
          drive.one('High', C + 'Tag').subject,
        ],
        [column(drive, 'Due').subject]: Date.parse('2027-01-05T09:30:00Z'),
        [column(drive, 'Project').subject]: [drive.one('Launch').subject],
      },
    );
    drive.bodies.set(subject, 'Body of the new row.\n');
    const summary = await sync();
    const posts = notion.calls.filter(
      call => call.method === 'POST' && call.path === '/v1/pages',
    );

    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      parent: { type: 'data_source_id', data_source_id: 'ds-tasks' },
      properties: {
        title: {
          title: [{ type: 'text', text: { content: 'Made in Atomic' } }],
        },
        'c-num': { number: 2 },
        'c-select': { select: { id: 'o-high' } },
        'c-date': { date: { start: '2027-01-05T09:30:00.000Z', end: null } },
        'c-rel': { relation: [{ id: 'project-1' }] },
      },
      markdown: 'Body of the new row.\n',
      markdown_version: 'v2',
    });
    expect(summary.pushed).toBe(1);
    expect(drive.named('Made in Atomic')).toHaveLength(1);
    expect(drive.one('Made in Atomic').subject).toBe(subject);
    expect(
      drive
        .one('Made in Atomic')
        .hasClasses(schema.classes['syncable-record']!),
    ).toBe(true);

    notion.calls.length = 0;
    const again = await sync();
    expect(notion.writes()).toEqual([]);
    expect(again.added).toBe(0);
    expect(drive.named('Made in Atomic')).toHaveLength(1);
  });

  it('sends a renamed workspace page, and its content', async () => {
    const { drive, notion, sync } = await edited();
    const page = drive.one('Handbook');
    page.set(P + 'name', 'Team handbook');
    drive.bodies.set(page.subject, 'Welcome, all.\n');
    const summary = await sync();
    const patches = notion.calls.filter(call => call.method === 'PATCH');

    expect(patches.map(call => call.path)).toEqual([
      '/v1/pages/page-root/markdown',
      '/v1/pages/page-root',
    ]);
    expect(patches[1]!.body).toEqual({
      properties: {
        title: {
          title: [{ type: 'text', text: { content: 'Team handbook' } }],
        },
      },
    });
    expect(summary).toMatchObject({ pushed: 2, conflicts: [] });
    expect(drive.one('Team handbook').subject).toBe(page.subject);
  });
});

describe('the host and the provider', () => {
  it('syncs properties on a host without documents or files, and says what it left out', async () => {
    const { drive, notion, sync } = setup(workspace(), {
      documents: false,
      files: false,
      destroy: false,
    });
    const summary = await sync();

    expect(summary).toMatchObject({ added: 6, bodies: 0, incomplete: false });
    expect(cell(drive, 'Write the plan', 'Estimate')).toBe(3.5);
    expect(cell(drive, 'Write the plan', 'Attachments')).toBeUndefined();
    expect(
      notion.calls.filter(call => call.path.endsWith('/markdown')),
    ).toEqual([]);
    expect(summary.warnings.join(' ')).toMatch(/cannot copy files yet/);
    expect(summary.warnings.join(' ')).toMatch(/cannot store page content yet/);

    notion.pages.get('task-2')!.in_trash = true;
    const later = await sync({ full: true });
    expect(later.removed).toBe(0);
    expect(later.warnings.join(' ')).toMatch(
      /does not let the plugin delete rows/,
    );
  });

  it('paces requests and waits out a 429', async () => {
    const notion = workspace();
    const drive = fakeStore(notion);
    let time = 1_800_000_000_000;
    const sleeps: number[] = [];
    notion.failures.push({ status: 429, headers: { 'Retry-After': '2' } });
    const summary = await syncNotionWorkspace(
      drive.store,
      {
        subject: drive.principal,
        platform: 'notion',
        proxyOrigin: 'https://proxy.example',
        principal: {
          kind: 'authenticated',
          namespace: 'notion',
          subject: 'bot-1',
        },
        document: catalog,
        schema,
      },
      {
        now: () => time,
        sleep: async ms => {
          sleeps.push(ms);
          time += ms;
        },
      },
    );

    expect(summary.incomplete).toBe(false);
    // Between taking the account and reading back who has it.
    expect(sleeps.shift()).toBe(1000);
    expect(sleeps[0]).toBe(2000);
    // After the first, every request waits for its turn: 350 ms apart.
    expect(sleeps.filter(ms => ms === 350).length).toBe(
      notion.calls.length - 2,
    );
  });

  it('reports a data source it could not read to its end, and does not remove rows for it', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const request = notion.request;
    notion.request = args =>
      args.path === '/v1/data_sources/ds-tasks/query'
        ? { status: 500, headers: {}, body: { message: 'Internal error' } }
        : request(args);
    const summary = await sync({ full: true });

    expect(summary.incomplete).toBe(true);
    expect(summary.lastSuccess).toBeUndefined();
    expect(summary.removed).toBe(0);
    expect(drive.named('Review')).toHaveLength(1);
  });
});

describe('a run with a deadline', () => {
  /** Two related data sources, 150 and 3 rows, every row with content. */
  function large(): FakeNotion {
    const notion = fakeNotion();
    notion.addDataSource('ds-items', 'Items', {
      Item: { id: 'title', type: 'title', title: {} },
      Group: {
        id: 'i-rel',
        type: 'relation',
        relation: { data_source_id: 'ds-groups' },
      },
    });
    notion.addDataSource('ds-groups', 'Groups', {
      Group: { id: 'title', type: 'title', title: {} },
    });
    for (let n = 0; n < 150; n++)
      notion.addPage(
        `item-${n}`,
        { type: 'data_source_id', data_source_id: 'ds-items' },
        {
          Item: { id: 'title', type: 'title', title: richText(`Item ${n}`) },
          Group: {
            id: 'i-rel',
            type: 'relation',
            relation: [{ id: `group-${n % 3}` }],
            has_more: false,
          },
        },
        `Body of item ${n}.\n`,
      );
    for (let n = 0; n < 3; n++)
      notion.addPage(
        `group-${n}`,
        { type: 'data_source_id', data_source_id: 'ds-groups' },
        {
          Group: { id: 'title', type: 'title', title: richText(`Group ${n}`) },
        },
      );

    return notion;
  }

  it('stops between pages, and later runs finish without doing anything twice', async () => {
    const { drive, context, notion } = setup(large());
    let time = Date.parse('2026-12-02T12:00:00.000Z');
    const state = () =>
      drive
        .get(drive.principal)
        .get(schema.properties['syncable-mirror-status']!) as Loose;
    const summaries = [];

    for (let slice = 0; slice < 40; slice++) {
      // Every look at the clock costs 100 ms; a slice is half a minute.
      const deadline = time + 30_000;
      const summary = await syncNotionWorkspace(drive.store, context, {
        now: () => (time += 100),
        sleep: async () => undefined,
        minIntervalMs: 0,
        deadline,
      });
      summaries.push(summary);
      if (!summary.more) break;
      expect(summary.lastSuccess).toBeUndefined();
      expect(state().more).toBe(true);
      expect(state().lastSuccess).toBeUndefined();
    }

    expect(summaries.length).toBeGreaterThan(2);
    expect(summaries.at(-1)).toMatchObject({ incomplete: false, error: null });
    expect(summaries.at(-1)!.more).toBeUndefined();
    expect(state().more).toBe(false);
    expect(state().lastSuccess).toBeDefined();
    expect(state().lastFull).toBe(state().runStart);
    // Every row once, with its content and its link.
    expect(summaries.reduce((sum, s) => sum + s.added, 0)).toBe(153);
    expect(summaries.reduce((sum, s) => sum + s.bodies, 0)).toBe(153);
    const group = column(drive, 'Group');

    for (let n = 0; n < 150; n++) {
      const row = drive.one(`Item ${n}`);
      expect(drive.bodies.get(row.subject)).toContain(`Body of item ${n}.`);
      expect(row.get(group.subject)).toEqual([
        drive.one(`Group ${n % 3}`, C + 'DocumentV2').subject,
      ]);
    }

    // Nothing is left to do: the next run reads only what changed.
    const calls = notion.calls.length;
    time += 5 * 60_000;
    const after = await syncNotionWorkspace(drive.store, context, {
      now: () => time,
      sleep: async () => undefined,
      minIntervalMs: 0,
    });
    expect(after).toMatchObject({
      added: 0,
      changed: 0,
      bodies: 0,
      full: false,
    });
    expect(notion.calls.length - calls).toBeLessThan(10);
  });

  it('reads content again that an earlier run could not read', async () => {
    const { drive, sync, notion } = setup(large());
    await sync();
    notion.markdown.set('item-7', {
      markdown: 'A new body of item 7.\n',
      truncated: false,
      unknown_block_ids: [],
    });
    // Notion's clock: between the first run and the second.
    notion.tick(126);
    notion.edit('item-7', () => undefined);
    const documents = drive.store.documents!;
    const setMarkdown = documents.setMarkdown;

    documents.setMarkdown = async (subject, markdown) => {
      if (markdown.includes('item 7.')) throw new Error('No room');

      return setMarkdown(subject, markdown);
    };

    const failed = await sync();
    expect(failed).toMatchObject({ incomplete: true, bodies: 0, full: false });
    documents.setMarkdown = setMarkdown;
    // Not on every run: the row says the read failed for this version, and
    // when to try again. The page is not listed as changed any more.
    expect((await sync()).bodies).toBe(0);
    expect((await sync()).bodies).toBe(0);
    // A quarter of an hour later an ordinary run reads it, without a full sync.
    const retried = await sync();
    expect(retried).toMatchObject({
      bodies: 1,
      full: false,
      incomplete: false,
    });
    expect(drive.bodies.get(drive.one('Item 7').subject)).toContain(
      'A new body of item 7.',
    );
    expect((await sync()).bodies).toBe(0);
  });

  it('waits twice as long after each failed read of the same content, and a full sync tries at once', async () => {
    const { drive, sync, notion } = setup(large());
    await sync();
    notion.tick(126);
    notion.edit('item-7', () => undefined);
    notion.markdown.get('item-7')!.markdown = 'A new body of item 7.\n';
    const documents = drive.store.documents!;
    const setMarkdown = documents.setMarkdown;
    let attempts = 0;

    documents.setMarkdown = async (subject, markdown) => {
      if (markdown.includes('item 7.')) {
        attempts += 1;
        throw new Error('No room');
      }

      return setMarkdown(subject, markdown);
    };

    // Runs are five minutes apart: tried at 0, then after 15, then after 30.
    for (let run = 0; run < 12; run++) await sync();
    expect(attempts).toBe(3);
    await sync({ full: true });
    expect(attempts).toBe(4);
  });

  /** One data source of `count` rows; every look at the clock costs 40 ms. */
  function sliced(count: number) {
    const notion = fakeNotion();
    notion.addDataSource('ds-log', 'Log', {
      Entry: { id: 'title', type: 'title', title: {} },
    });
    for (let n = 0; n < count; n++)
      notion.addPage(
        `entry-${n}`,
        { type: 'data_source_id', data_source_id: 'ds-log' },
        {
          Entry: { id: 'title', type: 'title', title: richText(`Entry ${n}`) },
        },
      );
    const { drive, context } = setup(notion);
    let time = Date.parse('2026-12-02T12:00:00.000Z');

    /** One call with a deadline `budget` ms ahead; `fresh` starts a new run. */
    const slice = (
      budget: number,
      extra: WorkspaceSyncOptions = {},
      fresh = false,
    ) => {
      if (fresh) time += 5 * 60_000;
      const deadline = time + budget;

      return syncNotionWorkspace(drive.store, context, {
        now: () => (time += 40),
        sleep: async () => undefined,
        minIntervalMs: 0,
        deadline,
        ...extra,
      });
    };

    /** Calls until the run says it is done. */
    const run = async (
      budget: number,
      extra: WorkspaceSyncOptions = {},
      fresh = true,
    ) => {
      const summaries: WorkspaceSyncSummary[] = [];

      for (let n = 0; n < 400; n++) {
        summaries.push(await slice(budget, extra, fresh && n === 0));
        if (!summaries.at(-1)!.more) return summaries;
      }

      throw new Error('The run never finished');
    };

    const listings = () =>
      notion.calls.filter(
        call => call.path === '/v1/data_sources/ds-log/query',
      );

    return { notion, drive, run, slice, listings };
  }

  it('reads a table too large to list in one slice, a window at a time, without starting over', async () => {
    // A slice has time for about 60 rows; the table has 400.
    const { notion, drive, run, listings } = sliced(400);
    const summaries = await run(8_000);

    expect(summaries.length).toBeGreaterThan(5);
    expect(summaries.at(-1)).toMatchObject({ incomplete: false, error: null });
    expect(summaries.reduce((sum, s) => sum + s.added, 0)).toBe(400);
    // Some 60 rows a slice, then the links and pages outside the table:
    // no slice went to rows an earlier one had done.
    expect(summaries.length).toBeLessThan(40);
    // The listing began once; every other request went on from a cursor,
    // and no cursor was asked for more often than a cut window is re-read.
    const starts = listings().map(call => call.body.start_cursor);
    // (the first window twice: the first slice was cut inside it).
    expect(
      starts.filter(cursor => cursor === undefined).length,
    ).toBeLessThanOrEqual(2);
    expect(starts.length).toBeLessThan(10 + 2 * summaries.length);
    for (let n = 0; n < 400; n += 97)
      expect(drive.one(`Entry ${n}`)).toBeDefined();
    expect(notion.writes()).toEqual([]);
  }, 60_000);

  it('takes a page as removed only once the whole listing is in, however many slices that took', async () => {
    const { notion, drive, run } = sliced(400);
    await run(8_000);
    notion.pages.get('entry-350')!.in_trash = true;
    // Never listed again, but still there: no longer shared.
    const kept = notion.pages.get('entry-20')!;
    notion.pages.delete('entry-20');
    const summaries = await run(8_000, { full: true });

    expect(summaries.length).toBeGreaterThan(3);
    // Not before the last window: until then a row not yet listed is no
    // sign of anything.
    for (const summary of summaries.slice(0, -1))
      expect(summary.removed).toBe(0);
    expect(summaries.at(-1)!.removed).toBe(1);
    expect(drive.named('Entry 350')).toEqual([]);
    expect(drive.named('Entry 20')).toHaveLength(1);
    expect(drive.named('Entry 0')).toHaveLength(1);
    expect(drive.named('Entry 399')).toHaveLength(1);
    notion.pages.set('entry-20', kept);
  }, 60_000);

  it('removes nothing when the rows are not the ones the listing began with', async () => {
    const { notion, drive, run, slice, listings } = sliced(400);
    await run(8_000);
    notion.pages.get('entry-350')!.in_trash = true;
    const before = listings().length;
    let first = await slice(8_000, { full: true }, true);
    // Until the listing is a few windows in.
    while (listings().length < before + 3) first = await slice(8_000);
    expect(first.more).toBe(true);
    // A person deletes a synced row between two slices: which rows the
    // first windows showed can no longer be told from what was kept.
    drive.resources.delete(drive.one('Entry 3').subject);
    const rest = await run(8_000, {}, false);

    expect(rest.at(-1)).toMatchObject({ incomplete: false, removed: 0 });
    expect(drive.named('Entry 350')).toHaveLength(1);
    // The next full run, in one go or not, removes it.
    const next = await run(8_000, { full: true });
    expect(next.reduce((sum, s) => sum + s.removed, 0)).toBe(1);
    expect(drive.named('Entry 350')).toEqual([]);
  }, 60_000);

  it('sends an edit made in Atomic also when it is found in a later slice', async () => {
    const { notion, drive, run } = sliced(400);
    await run(8_000);
    // The last rows the push looks at: well past the first slice.
    const subjects = Array.from({ length: 400 }, (_, n) =>
      drive.one(`Entry ${n}`),
    ).sort((a, b) => (a.subject < b.subject ? -1 : 1));
    const late = subjects.at(-1)!;
    const name = String(late.get(P + 'name'));
    late.set(P + 'name', `${name} (edited)`);
    const summaries = await run(8_000);

    expect(summaries.length).toBeGreaterThan(2);
    expect(summaries[0]!.pushed).toBe(0);
    expect(summaries.reduce((sum, s) => sum + s.pushed, 0)).toBe(1);
    const page = [...notion.pages.values()].find(
      candidate =>
        candidate.properties.Entry.title[0].plain_text === `${name} (edited)`,
    );
    expect(page).toBeDefined();
    expect(notion.writes()).toHaveLength(1);
  }, 60_000);
});

/** Puts `answer` before Notion's own answer; undefined lets a call through. */
function intercept(
  notion: FakeNotion,
  answer: (
    call: { method: string; path: string },
    real: () => ReturnType<FakeNotion['request']>,
  ) => ReturnType<FakeNotion['request']> | undefined,
): () => void {
  const request = notion.request;

  notion.request = args => answer(args, () => request(args)) ?? request(args);

  return () => {
    notion.request = request;
  };
}

const failed = (status: number, message = 'Not now') => ({
  status,
  headers: {},
  body: { message },
});

const setCell = (
  drive: FakeStore,
  row: string,
  columnName: string,
  value: unknown,
) => drive.one(row).set(column(drive, columnName).subject, value);

const notionValue = (notion: FakeNotion, page: string, id: string): Loose =>
  notion.member(notion.pages.get(page)!, id);

/** The pages Notion holds with this title. */
const titled = (notion: FakeNotion, title: string) =>
  [...notion.pages.values()].filter(page =>
    Object.values<Loose>(page.properties).some(
      item =>
        item.type === 'title' &&
        item.title.map((part: Loose) => part.plain_text).join('') === title,
    ),
  );

const addRow = (
  drive: FakeStore,
  tableName: string,
  name: string,
  values: Record<string, unknown> = {},
) => {
  const table = drive.one(tableName, C + 'Table');

  return drive.add(table.subject, [table.get(P + 'classtype') as string], {
    [P + 'name']: name,
    ...values,
  });
};

const STATUS = schema.properties['syncable-mirror-status']!;

describe('an edit in Atomic that has not reached Notion', () => {
  const synced = async () => {
    const made = setup();
    await made.sync();

    return made;
  };

  it('stays in a run that may only read, a full one too, and goes out later', async () => {
    const { drive, notion, sync } = await synced();
    setCell(drive, 'Review', 'Estimate', 21);
    addRow(drive, 'Tasks', 'Made here');
    const restore = intercept(notion, ({ method, path }) => {
      if (method === 'PATCH' || path === '/v1/pages')
        throw Object.assign(new Error('not allowed to change data'), {
          code: 'needs-approval',
        });

      return undefined;
    });

    for (const full of [true, false, true]) {
      const summary = await sync({ full });
      expect(cell(drive, 'Review', 'Estimate')).toBe(21);
      expect(summary).toMatchObject({ conflicts: [], incomplete: false });
      expect(summary.warnings.join(' ')).toMatch(/wait to be sent \(2\)/);
    }

    restore();
    expect(await sync()).toMatchObject({ pushed: 2, conflicts: [] });
    expect(notionValue(notion, 'task-2', 'c-num').number).toBe(21);
    expect(titled(notion, 'Made here')).toHaveLength(1);
  });

  it.each([502, 429, 400])(
    'stays when Notion answers the write with %i, and is sent again',
    async status => {
      const { drive, notion, sync } = await synced();
      setCell(drive, 'Review', 'Estimate', 21);
      const restore = intercept(notion, ({ method }) =>
        method === 'PATCH' ? failed(status) : undefined,
      );
      const summary = await sync({ full: true });

      expect(cell(drive, 'Review', 'Estimate')).toBe(21);
      expect(summary.conflicts).toEqual([]);
      expect(summary.warnings.join(' ')).toMatch(/stays in Atomic/);
      restore();
      await sync();
      expect(notionValue(notion, 'task-2', 'c-num').number).toBe(21);
    },
  );

  it('stays when it was made while the run was reading the table', async () => {
    const { drive, notion, sync } = await synced();
    let typed = false;
    const restore = intercept(notion, ({ path }) => {
      if (path === '/v1/data_sources/ds-tasks/query' && !typed) {
        typed = true;
        setCell(drive, 'Review', 'Estimate', 21);
        setCell(drive, 'Write the plan', 'Estimate', 22);
      }

      return undefined;
    });
    notion.tick(180);
    notion.edit('task-1', page => {
      page.properties.Estimate.number = 99;
    });
    const summary = await sync({ full: true });

    expect(cell(drive, 'Review', 'Estimate')).toBe(21);
    // The one Notion changed as well is a conflict, and said to be.
    expect(cell(drive, 'Write the plan', 'Estimate')).toBe(99);
    expect(summary.conflicts).toEqual([
      '"Estimate" of "Write the plan" changed in both Atomic and Notion; Notion\'s value was kept.',
    ]);
    restore();
    await sync();
    expect(notionValue(notion, 'task-2', 'c-num').number).toBe(21);
  });

  it('is no conflict when both sides made the same edit', async () => {
    const { drive, notion, sync } = await synced();
    setCell(drive, 'Review', 'Estimate', 13);
    notion.tick(180);
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 13;
    });
    notion.calls.length = 0;

    expect(await sync()).toMatchObject({ pushed: 0, conflicts: [] });
    expect(notion.writes()).toEqual([]);
    // From here on it is what the two sides agree on.
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 14;
    });
    expect(await sync({ full: true })).toMatchObject({ conflicts: [] });
    expect(cell(drive, 'Review', 'Estimate')).toBe(14);
  });

  it('weighs a date range as one value', async () => {
    const { drive, notion, sync } = await synced();
    const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
    setCell(drive, 'Write the plan', 'Due (end)', day('2026-12-30'));
    notion.tick(180);
    notion.edit('task-1', page => {
      page.properties.Due.date.start = '2026-12-25';
    });
    const summary = await sync();

    expect(summary.conflicts).toEqual([
      '"Due" of "Write the plan" changed in both Atomic and Notion; Notion\'s value was kept.',
    ]);
    expect(cell(drive, 'Write the plan', 'Due')).toBe(day('2026-12-25'));
    expect(cell(drive, 'Write the plan', 'Due (end)')).toBe(day('2026-12-26'));

    // Only the end, and Notion does not answer: both columns stay as they are.
    setCell(drive, 'Write the plan', 'Due (end)', day('2026-12-31'));
    const restore = intercept(notion, ({ method }) =>
      method === 'PATCH' ? failed(503) : undefined,
    );
    await sync({ full: true });
    restore();
    expect(cell(drive, 'Write the plan', 'Due (end)')).toBe(day('2026-12-31'));
    await sync();
    expect(notionValue(notion, 'task-1', 'c-date').date).toMatchObject({
      start: '2026-12-25',
      end: '2026-12-31',
    });
  });

  it('gives way, with a note, where it can never be sent', async () => {
    const notion = workspace();
    notion.pages.get('task-1')!.properties.Notes.rich_text.push({
      type: 'mention',
      plain_text: '@Ann',
      annotations: {},
    });
    notion.pages.get('task-2')!.properties.Task.title = [
      {
        type: 'text',
        text: { content: 'Review', link: { url: 'https://example.com' } },
        plain_text: 'Review',
        href: 'https://example.com',
        annotations: {},
      },
    ];
    const { drive, sync } = setup(notion);
    await sync();
    setCell(drive, 'Write the plan', 'Notes', 'Rewritten');
    setCell(drive, 'Write the plan', 'Score', '99');
    drive.one('Review').set(P + 'name', 'Reviewed');
    notion.calls.length = 0;
    const summary = await sync({ full: true });

    expect(notion.writes()).toEqual([]);
    expect(cell(drive, 'Write the plan', 'Notes')).toBe('Some **bold**@Ann');
    expect(cell(drive, 'Write the plan', 'Score')).toBe('2');
    // A title's link would be gone after a rename.
    expect(drive.named('Review')).toHaveLength(1);
    expect(summary.conflicts).toEqual([]);
    const notes = summary.warnings.join('\n');
    expect(notes).toMatch(/"Notes" of "Write the plan" .*holds more in Notion/);
    expect(notes).toMatch(/"Score" of "Write the plan" .*cannot be set/);
    expect(notes).toMatch(/"Task" of "Reviewed" .*holds more in Notion/);
  });

  it('is told apart from a value the host gives back differently', async () => {
    const { drive, notion, sync } = setup();
    // A host that keeps texts without their outer spaces.
    const getResource = drive.store.getResource;
    const trim = (value: unknown) =>
      typeof value === 'string' ? value.trim() : value;

    drive.store.getResource = async subject => {
      const row = await getResource(subject);
      const set = row.set.bind(row);
      row.set = (property, value) => set(property, trim(value));

      return row;
    };

    await sync();
    notion.tick(125);
    notion.edit('task-2', page => {
      page.properties.Notes.rich_text = richText('Spaced ');
    });
    await sync();
    expect(cell(drive, 'Review', 'Notes')).toBe('Spaced');
    notion.calls.length = 0;
    await sync();
    expect(notion.writes()).toEqual([]);
    setCell(drive, 'Review', 'Notes', 'Edited');

    expect(await sync()).toMatchObject({ pushed: 1, conflicts: [] });
    expect(
      notionValue(notion, 'task-2', 'c-notes').rich_text[0].text.content,
    ).toBe('Edited');
  });

  it('keeps an empty title and an unticked box from counting as edits', async () => {
    const { drive, notion, sync } = await synced();
    notion.tick(125);
    notion.edit('task-2', page => {
      page.properties.Task.title = [];
    });
    await sync();
    drive.one('Untitled').remove(column(drive, 'Finished').subject);
    notion.calls.length = 0;
    await sync({ full: true });
    expect(notion.writes()).toEqual([]);
  });
});

describe('links between rows made in Atomic', () => {
  it('reach Notion in the same run, across tables and between two new rows', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const project = addRow(drive, 'Projects', 'New project');
    const task = addRow(drive, 'Tasks', 'New task', {
      [column(drive, 'Project').subject]: [project],
    });
    // The other way round as well: neither can be made with its link.
    drive.get(project).set(column(drive, 'Its tasks').subject, [task]);
    setCell(drive, 'Review', 'Project', [drive.one('Launch').subject, project]);
    const summary = await sync();
    const [newTask] = titled(notion, 'New task');
    const [newProject] = titled(notion, 'New project');

    expect(summary.conflicts).toEqual([]);
    expect(summary.warnings).toEqual([]);
    expect(notion.member(newTask!, 'c-rel')!.relation).toEqual([
      { id: newProject!.id },
    ]);
    expect(notion.member(newProject!, 'p-rel')!.relation).toEqual([
      { id: newTask!.id },
    ]);
    expect(notionValue(notion, 'task-2', 'c-rel').relation).toEqual([
      { id: 'project-1' },
      { id: newProject!.id },
    ]);
    expect(cell(drive, 'New task', 'Project')).toEqual([project]);
    expect(cell(drive, 'New project', 'Its tasks')).toEqual([task]);
    expect(cell(drive, 'Review', 'Project')).toHaveLength(2);

    notion.calls.length = 0;
    await sync();
    expect(notion.writes()).toEqual([]);
  });

  it('stay in Atomic while Notion has no page for the other row', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const project = addRow(drive, 'Projects', 'Refused project');
    setCell(drive, 'Review', 'Project', [project]);
    const restore = intercept(notion, ({ path }) =>
      path === '/v1/pages' ? failed(400) : undefined,
    );
    const summary = await sync({ full: true });

    expect(cell(drive, 'Review', 'Project')).toEqual([project]);
    expect(summary.warnings.join(' ')).toMatch(
      /"Project" of "Review" .*a row that is not in Notion/,
    );
    restore();
    await sync();
    expect(notionValue(notion, 'task-2', 'c-rel').relation).toEqual([
      { id: titled(notion, 'Refused project')[0]!.id },
    ]);
  });

  it('are not sent for a relation that names a page Atomic does not have', async () => {
    const notion = workspace();
    notion.pages.get('task-2')!.properties.Project.relation = [
      { id: 'project-1' },
      { id: 'not-shared' },
    ];
    const { drive, sync } = setup(notion);
    await sync();
    expect(cell(drive, 'Review', 'Project')).toHaveLength(1);
    setCell(drive, 'Review', 'Project', []);
    notion.calls.length = 0;
    const summary = await sync();

    expect(notion.writes()).toEqual([]);
    expect(summary.warnings.join(' ')).toMatch(/holds more in Notion/);
    expect(cell(drive, 'Review', 'Project')).toHaveLength(1);
  });
});

describe('a new row whose page may or may not exist in Notion', () => {
  const posts = (notion: FakeNotion) =>
    notion.calls.filter(
      call => call.method === 'POST' && call.path === '/v1/pages',
    );

  /** Notion makes the page, and its answer never arrives. */
  const loseAnswers = (notion: FakeNotion, status?: number) =>
    intercept(notion, ({ path }, real) => {
      if (path !== '/v1/pages') return undefined;
      real();
      if (status) return failed(status);
      throw new Error('The connection was closed');
    });

  it.each([502, undefined])(
    'is one page and one row after a lost answer (%s)',
    async status => {
      const { drive, notion, sync } = setup();
      await sync();
      const subject = addRow(drive, 'Tasks', 'Lost', {
        [column(drive, 'Estimate').subject]: 4,
      });
      drive.bodies.set(subject, 'Its body.\n');
      // The fake's clock, near the runs'.
      notion.tick(128);
      const restore = loseAnswers(notion, status);
      await sync({ full: true });
      restore();
      // Not imported beside the row it belongs to.
      expect(drive.named('Lost')).toHaveLength(1);
      // An edit made meanwhile is one, and not a conflict.
      setCell(drive, 'Lost', 'Estimate', 5);
      const next = await sync();

      expect(posts(notion)).toHaveLength(1);
      expect(next.conflicts).toEqual([]);
      expect(titled(notion, 'Lost')).toHaveLength(1);
      expect(drive.one('Lost').subject).toBe(subject);
      await sync({ full: true });
      expect(notion.member(titled(notion, 'Lost')[0]!, 'c-num')!.number).toBe(
        5,
      );
      expect(drive.named('Lost')).toHaveLength(1);
      expect(drive.bodies.get(subject)).toBe('Its body.\n');
    },
  );

  it('is adopted after the run ended before it could save the page id', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    addRow(drive, 'Tasks', 'Cut off');
    notion.tick(128);
    let made = false;
    const restore = intercept(notion, ({ path }, real) => {
      if (path !== '/v1/pages') return undefined;
      made = true;

      return real();
    });
    const getMany = drive.store.getMany;

    // The host's write budget ends exactly after the request.
    drive.store.getMany = async subjects =>
      (await getMany(subjects)).map(row => {
        if (row.error !== undefined) return row;
        const save = row.save.bind(row);
        const set = row.set.bind(row);
        const staged = new Map<string, unknown>();
        row.set = (property, value) => staged.set(property, value);

        row.save = async () => {
          if (made)
            throw Object.assign(new Error('budget'), { code: 'rate-limited' });
          for (const [property, value] of staged) set(property, value);
          staged.clear();

          return save();
        };

        return row;
      });

    expect((await sync()).more).toBe(true);
    restore();
    drive.store.getMany = getMany;
    await sync();
    await sync({ full: true });

    expect(posts(notion)).toHaveLength(1);
    expect(drive.named('Cut off')).toHaveLength(1);
  });

  it('is asked for again only once it is clear that Notion did not make it', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    addRow(drive, 'Tasks', 'Never arrived');
    notion.tick(128);
    let time = Date.parse('2026-12-01T12:15:00.000Z');

    const at = (minutes: number) => {
      time += minutes * 60_000;

      return { now: () => time };
    };

    const restore = intercept(notion, ({ path }) =>
      path === '/v1/pages' ? failed(503) : undefined,
    );
    await sync(at(0));
    restore();
    notion.calls.length = 0;
    // Right after, it could still turn up.
    await sync(at(1));
    expect(posts(notion)).toHaveLength(0);
    await sync(at(5));
    expect(posts(notion)).toHaveLength(1);
    await sync(at(5));
    expect(posts(notion)).toHaveLength(1);
    expect(titled(notion, 'Never arrived')).toHaveLength(1);
  });

  it('is never linked to a page someone made by hand with the same title', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const subject = addRow(drive, 'Tasks', 'Same name', {
      [column(drive, 'Estimate').subject]: 4,
    });
    notion.tick(128);
    let time = Date.parse('2026-12-01T12:15:00.000Z');
    const restore = intercept(notion, ({ path }) =>
      path === '/v1/pages' ? failed(503) : undefined,
    );
    await sync({ now: () => time });
    restore();
    notion.addPage(
      'by-hand',
      { type: 'data_source_id', data_source_id: 'ds-tasks' },
      { Task: { id: 'title', type: 'title', title: richText('Same name') } },
    );
    time += 5 * 60_000;
    const summary = await sync({ now: () => time, full: true });

    // The row keeps its values and gets a page; the other page gets a row.
    expect(summary.conflicts).toEqual([]);
    expect(titled(notion, 'Same name')).toHaveLength(2);
    expect(drive.named('Same name')).toHaveLength(2);
    expect(
      drive.resources.get(subject)!.get(column(drive, 'Estimate').subject),
    ).toBe(4);
  });

  it('is not guessed when more than one page can be it', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    addRow(drive, 'Tasks', 'Twice');
    notion.tick(128);
    const restore = loseAnswers(notion, 502);
    await sync();
    restore();
    notion.addPage(
      'also-made',
      { type: 'data_source_id', data_source_id: 'ds-tasks' },
      { Task: { id: 'title', type: 'title', title: richText('Twice') } },
    );
    notion.edit('also-made', page => {
      page.created_by = { object: 'user', id: 'bot-1' };
    });
    const summary = await sync({ full: true });

    expect(posts(notion)).toHaveLength(1);
    expect(drive.named('Twice')).toHaveLength(1);
    expect(summary.warnings.join(' ')).toMatch(
      /More than one new page in Notion can be the row "Twice"/,
    );
    // Renamed in Notion, the other one is a row of its own.
    notion.edit('also-made', page => {
      page.properties.Task.title = richText('Another');
    });
    await sync();
    expect(drive.named('Twice')).toHaveLength(1);
    expect(drive.named('Another')).toHaveLength(1);
    expect(titled(notion, 'Twice')).toHaveLength(1);
  });

  it('is sent again at once after a clear refusal', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const subject = addRow(drive, 'Tasks', 'Refused');
    const restore = intercept(notion, ({ path }) =>
      path === '/v1/pages' ? failed(400, 'No') : undefined,
    );
    const before = drive.resources.get(subject)!.size;
    const summary = await sync();
    expect(summary.warnings.join(' ')).toMatch(/refused the new row "Refused"/);
    // Nothing is left on the row.
    expect(drive.resources.get(subject)!.size).toBe(before);
    restore();
    await sync();
    expect(titled(notion, 'Refused')).toHaveLength(1);
  });
});

describe('page content that changed in Notion without its time saying so', () => {
  it('is not replaced: the edit in Atomic is a conflict', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const row = drive.one('Review');
    // In the minute of the last read: `last_edited_time` stays the same.
    notion.markdown.get('task-2')!.markdown = 'Typed on in Notion.\n';
    drive.bodies.set(row.subject, 'Rewritten in Atomic.\n');
    notion.calls.length = 0;
    const summary = await sync();

    expect(notion.writes()).toEqual([]);
    expect(notion.markdown.get('task-2')!.markdown).toBe(
      'Typed on in Notion.\n',
    );
    expect(drive.bodies.get(row.subject)).toBe('Typed on in Notion.\n');
    expect(summary.conflicts).toEqual([
      'The content of "Review" changed in both Atomic and Notion; Notion\'s version was kept.',
    ]);
  });

  it('is read once more after that minute, and then not again', async () => {
    const { drive, notion, sync } = setup();
    // Edited at 12:04, read at 12:05.
    notion.tick(123);
    notion.edit('task-2', () => undefined);
    await sync();
    notion.markdown.get('task-2')!.markdown = 'Typed on in Notion.\n';
    const reads = () =>
      notion.calls.filter(call => call.path === '/v1/pages/task-2/markdown')
        .length;
    const first = reads();
    expect(await sync()).toMatchObject({ bodies: 1, conflicts: [] });
    expect(drive.bodies.get(drive.one('Review').subject)).toBe(
      'Typed on in Notion.\n',
    );
    expect(reads()).toBe(first + 1);
    await sync();
    expect(reads()).toBe(first + 1);
  });

  it('is treated as changed when nothing is known of the last read', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const row = drive.one('Review');
    const [property, state] = [...drive.resources.get(row.subject)!].find(
      ([, value]) => (value as Loose)?.page === 'task-2',
    ) as [string, Loose];
    delete state.body.remote;
    row.set(property, state);
    drive.bodies.set(row.subject, 'Rewritten in Atomic.\n');
    notion.calls.length = 0;
    const summary = await sync();

    expect(notion.writes()).toEqual([]);
    expect(summary.conflicts).toHaveLength(1);
    expect(drive.bodies.get(row.subject)).toBe('Plain text body.\n');
  });

  it('lets an edit through when only a property changed in Notion', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    drive.bodies.set(drive.one('Review').subject, 'Rewritten in Atomic.\n');
    notion.tick(125);
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 3;
    });
    const summary = await sync();

    expect(summary).toMatchObject({ conflicts: [], pushed: 1 });
    expect(notion.markdown.get('task-2')!.markdown).toBe(
      'Rewritten in Atomic.\n',
    );
    expect(cell(drive, 'Review', 'Estimate')).toBe(3);
  });

  it('stays unsent after a refusal, also when the page is read again', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const row = drive.one('Review');
    drive.bodies.set(row.subject, 'Rewritten in Atomic.\n');
    const restore = intercept(notion, ({ method }) =>
      method === 'PATCH' ? failed(503) : undefined,
    );
    notion.tick(125);
    notion.edit('task-2', () => undefined);
    expect((await sync({ full: true })).conflicts).toEqual([]);
    expect(drive.bodies.get(row.subject)).toBe('Rewritten in Atomic.\n');
    restore();
    await sync();
    expect(notion.markdown.get('task-2')!.markdown).toBe(
      'Rewritten in Atomic.\n',
    );
  });
});

describe('two runs of one account', () => {
  const lease = (drive: FakeStore) =>
    (drive.get(drive.principal).get(STATUS) as Loose)?.lease;

  it('never sync at once: a second first sync makes nothing', async () => {
    const { drive, notion, sync } = setup();
    // Each gives way at every wait, as two tabs do.
    const sleep = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    const results = await Promise.allSettled([
      sync({ owner: 'page:a', sleep }),
      sync({ owner: 'page:b', sleep }),
    ]);

    expect(results.map(result => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(
      (results.find(result => result.status === 'rejected') as Loose).reason,
    ).toBeInstanceOf(SyncBusyError);
    for (const name of ['Tasks', 'Projects', 'People'])
      expect(drive.named(name, C + 'Table')).toHaveLength(1);
    expect(drive.named('Review')).toHaveLength(1);
    expect(notion.calls.filter(call => call.path === '/v1/users')).toHaveLength(
      1,
    );
    // Given back at the end.
    expect(lease(drive)).toBeUndefined();
    await sync({ owner: 'page:b' });
  });

  it('wait for a lease that is held, not for one that ran out or is their own', async () => {
    const { drive, sync } = setup();
    const now = Date.parse('2026-12-01T12:00:00.000Z');
    const hold = (owner: string, until: number) =>
      drive.get(drive.principal).set(STATUS, { lease: { owner, until } });
    const at = { now: () => now };

    hold('page:a', now + 80_000);
    await expect(sync({ ...at, owner: 'page:b' })).rejects.toBeInstanceOf(
      SyncBusyError,
    );
    expect(drive.named('Tasks')).toEqual([]);
    // The next slice after one that was killed.
    hold('background', now + 80_000);
    await sync({ ...at, owner: 'background' });
    expect(drive.named('Tasks')).toHaveLength(1);
    // A tab that was closed.
    hold('page:a', now - 1);
    await sync({ ...at, owner: 'page:b' });
  });

  it('renews its lease, and stops without another write once it is lost', async () => {
    const { drive, notion, sync } = setup();
    let time = Date.parse('2026-12-01T12:00:00.000Z');
    let until = 0;
    let taken = -1;
    let requests = 0;
    const restore = intercept(notion, () => {
      time += 20_000;
      requests += 1;
      expect(lease(drive).until).toBeGreaterThan(time - 20_000);
      until = Math.max(until, lease(drive).until);

      if (requests === 12) {
        drive
          .get(drive.principal)
          .set(STATUS, { lease: { owner: 'page:b', until: time + 90_000 } });
        taken = drive.saves();
      }

      return undefined;
    });

    await expect(
      sync({ owner: 'page:a', now: () => time }),
    ).rejects.toBeInstanceOf(SyncBusyError);
    restore();
    expect(until).toBeGreaterThan(Date.parse('2026-12-01T12:03:00.000Z'));
    // Within one renewal: what it was busy with, and nothing of the status.
    expect(drive.saves() - taken).toBeLessThan(6);
    expect(lease(drive).owner).toBe('page:b');
  });

  it('stops when the host gives the account to another frame', async () => {
    const { drive, notion, sync } = setup();
    let time = Date.parse('2026-12-01T12:00:00.000Z');
    intercept(notion, () => {
      time += 20_000;

      return undefined;
    });
    let claims = 0;

    await expect(
      sync({
        now: () => time,
        claim: async () => ++claims < 3,
      }),
    ).rejects.toBeInstanceOf(SyncBusyError);
    expect(claims).toBe(3);
    expect(drive.get(drive.principal).get(STATUS)).not.toHaveProperty(
      'lastStart',
    );
  });
});

describe('a read that failed in part', () => {
  it('is done again by the next run: a page that was not saved', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    notion.tick(123);
    notion.edit('task-2', page => {
      page.properties.Estimate.number = 8;
    });
    const subject = drive.one('Review').subject;
    const getResource = drive.store.getResource;

    drive.store.getResource = async wanted => {
      if (wanted === subject) throw new Error('No answer');

      return getResource(wanted);
    };

    expect((await sync()).incomplete).toBe(true);
    drive.store.getResource = getResource;
    // Later than the overlap reaches.
    await sync({ now: () => Date.parse('2026-12-01T13:00:00.000Z') });
    expect(cell(drive, 'Review', 'Estimate')).toBe(8);
  });

  it('counts for the whole run, also when a later slice ends it', async () => {
    const { drive, sync } = setup();
    await sync();
    const status = drive.get(drive.principal).get(STATUS) as Loose;
    drive.get(drive.principal).set(STATUS, {
      ...status,
      more: true,
      full: true,
      incomplete: true,
      lastFull: undefined,
    });
    const summary = await sync();
    expect(summary.incomplete).toBe(true);
    expect(
      (drive.get(drive.principal).get(STATUS) as Loose).lastFull,
    ).toBeUndefined();
    // The next run is a new one, and reads everything.
    expect(await sync()).toMatchObject({ full: true, incomplete: false });
  });

  it('says a row is no longer shared only when Notion does not know it', async () => {
    const { drive, notion, sync } = setup();
    await sync();
    const page = notion.pages.get('project-1')!;
    page.parent = { type: 'data_source_id', data_source_id: 'elsewhere' };
    const restore = intercept(notion, ({ method, path }) =>
      method === 'GET' && path === '/v1/pages/project-1'
        ? failed(500)
        : undefined,
    );
    const summary = await sync({ full: true });
    const unavailable = () =>
      [...drive.resources.get(drive.one('Launch').subject)!.values()].some(
        value => (value as Loose)?.unavailable,
      );

    expect(unavailable()).toBe(false);
    expect(summary.warnings.join(' ')).toMatch(/could not be checked/);
    restore();
    notion.pages.delete('project-1');
    await sync({ full: true });
    expect(unavailable()).toBe(true);
  });

  it.each([
    [502, true],
    [400, false],
  ])('goes on from its cursor after a %i: %s', async (status, resumes) => {
    const notion = fakeNotion();
    notion.addDataSource('ds-log', 'Log', {
      Entry: { id: 'title', type: 'title', title: {} },
    });
    for (let n = 0; n < 250; n++)
      notion.addPage(
        `entry-${n}`,
        { type: 'data_source_id', data_source_id: 'ds-log' },
        {
          Entry: { id: 'title', type: 'title', title: richText(`E ${n}`) },
        },
      );
    const { drive, sync } = setup(notion);
    let asked = 0;
    const restore = intercept(notion, ({ path }) =>
      path.endsWith('/query') && ++asked === 2 ? failed(status) : undefined,
    );
    expect((await sync()).incomplete).toBe(true);
    restore();
    notion.calls.length = 0;
    await sync();
    const first = notion.calls.find(call => call.path.endsWith('/query'))!;

    expect(first.body.start_cursor).toBe(resumes ? '100' : undefined);
    expect(drive.named('E 249')).toHaveLength(1);
  });
});
