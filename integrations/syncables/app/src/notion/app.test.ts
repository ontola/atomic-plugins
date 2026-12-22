// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createSyncApp,
  view,
  type SyncAppStore,
  type SyncAppViewContext,
} from '../builtinSyncApp.js';
import { publishedPlatform } from '../publishedSchema.js';
import { fakeNotion, fakeStore, richText } from './fakeNotion.js';

const T = 'https://atomicdata.dev/syncables/v1/';
const C = 'https://atomicdata.dev/classes/';
const catalog = JSON.parse(
  readFileSync(
    new NodeURL('../fixtures/notion-complete-catalog.json', import.meta.url),
    'utf8',
  ),
);

function setup(principal: SyncAppViewContext['principal']) {
  const notion = fakeNotion();
  notion.addDataSource('ds-1', 'Books', {
    Name: { id: 'title', type: 'title', title: {} },
    Pages: { id: 'c-pages', type: 'number', number: {} },
  });
  notion.addPage(
    'book-1',
    { type: 'data_source_id', data_source_id: 'ds-1' },
    {
      Name: { id: 'title', type: 'title', title: richText('Dune') },
      Pages: { id: 'c-pages', type: 'number', number: 612 },
    },
  );
  const drive = fakeStore(notion);
  const context: SyncAppViewContext = {
    subject: drive.principal,
    drive: 'https://drive.example',
    platform: 'notion',
    proxyOrigin: 'https://proxy.example',
    kind: 'principal',
    principal,
    connectionId: 'conn-1',
    document: catalog,
    proxyTransport: 'host',
    schema: {
      classes: { 'syncable-record': T + 'classes/syncable-record' },
      properties: Object.fromEntries(
        [
          'syncable-source-key',
          'syncable-node-kind',
          'syncable-mirror-status',
          'syncable-open-target',
        ].map(name => [name, T + 'properties/' + name]),
      ),
    },
  };
  const openResource = vi.fn(async () => undefined);
  const store = {
    ...drive.store,
    getContext: async () => context,
    execution: async () => ({ state: 'idle' }),
    ui: { openResource },
  } as unknown as SyncAppStore;

  return { notion, drive, context, store, openResource };
}

const account = {
  kind: 'authenticated',
  namespace: 'notion',
  subject: 'bot-1',
} as const;

describe('the Notion account page', () => {
  it('derives the published terms of the complete catalog document', () => {
    const published = publishedPlatform('notion', structuredClone(catalog));

    expect(Object.keys(published.index).sort()).toEqual([
      'data_source',
      'page',
      'user',
    ]);
  });

  it('offers the workspace sync for a connected account only', () => {
    const connected = setup(account);
    expect(
      createSyncApp(connected.store, connected.context).workspace()?.title,
    ).toBe('Notion');
    const anonymous = setup({ kind: 'public' });
    expect(
      createSyncApp(anonymous.store, anonymous.context).workspace(),
    ).toBeUndefined();
  });

  it('syncs a new account when its page opens, and lists its tables', async () => {
    const { drive, store, openResource } = setup(account);
    const root = document.createElement('div');
    await view({ root, store });

    expect(root.textContent).toContain('Notion workspace');
    expect(
      [...root.querySelectorAll('button')].map(button => button.textContent),
    ).toEqual(expect.arrayContaining(['Sync now', 'Full sync']));
    await vi.waitFor(() => expect(root.textContent).toContain('Last synced'), {
      timeout: 10_000,
    });
    expect(root.textContent).toContain('1 added');
    expect(
      drive.one('Dune').get(drive.one('Pages', C + 'Property').subject),
    ).toBe(612);
    // One table per data source: no generic "page" collection table.
    expect(drive.named('Books', C + 'Table')).toHaveLength(1);
    expect(
      [...drive.resources.values()].filter(values =>
        (
          values.get('https://atomicdata.dev/properties/isA') as string[]
        ).includes(C + 'Table'),
      ),
    ).toHaveLength(2);
    const books = [...root.querySelectorAll('button')].find(
      button => button.textContent === 'Books',
    )!;
    books.click();
    await vi.waitFor(() =>
      expect(openResource).toHaveBeenCalledWith(
        drive.one('Books', C + 'Table').subject,
      ),
    );
  });
});
