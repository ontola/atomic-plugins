// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { run as runInBackground } from '../background.js';
import {
  createSyncApp,
  view,
  type BackgroundState,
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
    expect(createSyncApp(connected.store, connected.context).workspace()).toBe(
      'Notion',
    );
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

  const STATUS = T + 'properties/syncable-mirror-status';
  const syncNow = (root: HTMLElement) =>
    [...root.querySelectorAll('button')]
      .find(button => button.textContent === 'Sync now')!
      .click();

  /** An account synced before, on a host with background runs. */
  function withBackground(state: Partial<BackgroundState>, claimed = true) {
    const made = setup(account);
    made.drive
      .get(made.drive.principal)
      .set(STATUS, { lastStart: '2026-12-01T12:00:00.000Z' });
    const now = { enabled: true, declared: {}, ...state };
    const background = {
      state: vi.fn(async () => now),
      enable: vi.fn(async () => now),
      disable: vi.fn(async () => now),
      start: vi.fn(async () => now),
      claim: vi.fn(async () => claimed),
      release: vi.fn(async () => undefined),
    };

    return {
      ...made,
      background,
      store: { ...made.store, background } as SyncAppStore,
    };
  }

  it('syncs in the page when the background may only read, and else asks it', async () => {
    const reading = withBackground({ externalWrites: false });
    const root = document.createElement('div');
    document.body.append(root);
    await view({ root, store: reading.store });
    syncNow(root);
    await vi.waitFor(() => expect(root.textContent).toContain('1 added'), {
      timeout: 10_000,
    });
    expect(reading.background.start).not.toHaveBeenCalled();
    expect(reading.background.claim).toHaveBeenCalled();
    expect(reading.background.release).toHaveBeenCalledTimes(1);

    const writing = withBackground({ externalWrites: true });
    root.replaceChildren();
    await view({ root, store: writing.store });
    syncNow(root);
    await vi.waitFor(() =>
      expect(writing.background.start).toHaveBeenCalledWith(false),
    );
    expect(writing.background.claim).not.toHaveBeenCalled();
    root.remove();
  });

  it('says so while another page syncs, and shows what that one did', async () => {
    const { drive, store, notion } = setup(account);
    const status = drive.get(drive.principal);
    status.set(STATUS, {
      lease: { owner: 'page:other', until: Date.now() + 60_000 },
    });
    const root = document.createElement('div');
    document.body.append(root);
    await view({ root, store });
    const line = 'Another page is syncing this account';
    await vi.waitFor(() => expect(root.textContent).toContain(line));
    // Asked for by hand it gives the same answer, and no error.
    syncNow(root);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(root.textContent).toContain(line);
    expect(root.querySelector('.error')).toBeNull();
    expect(notion.calls).toEqual([]);

    status.set(STATUS, {
      lastStart: '2026-12-01T12:00:00.000Z',
      lastSuccess: '2026-12-01T12:01:00.000Z',
      added: 7,
    });
    await vi.waitFor(() => expect(root.textContent).toContain('7 added'), {
      timeout: 5_000,
    });
    expect(root.textContent).not.toContain(line);
    root.remove();
  });

  it('does not start when the host gave the account to another frame', async () => {
    const { background, store, notion } = withBackground(
      { externalWrites: false },
      false,
    );
    const root = document.createElement('div');
    document.body.append(root);
    await view({ root, store });
    syncNow(root);
    await vi.waitFor(() => expect(background.claim).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(notion.calls).toEqual([]);
    // The claim is the other frame's: not this one's to give back.
    expect(background.release).not.toHaveBeenCalled();
    root.remove();
  });
});

describe('a background slice', () => {
  it('leaves an account alone that a page is syncing', async () => {
    const { drive, store, notion } = setup(account);
    const slice = {
      store: {
        ...store,
        proxy: {
          ...drive.store.proxy,
          document: async () => ({ text: JSON.stringify(catalog) }),
        },
      },
      target: drive.principal,
    } as unknown as Parameters<typeof runInBackground>[0];
    drive.get(drive.principal).set(T + 'properties/syncable-source-config', {
      version: 2,
      proxyOrigin: 'https://proxy.example',
      platform: 'notion',
      principal: { ...account, namespace: 'https://api.notion.com' },
      connectionId: 'c'.repeat(43),
    });
    const status = drive.get(drive.principal);
    status.set(T + 'properties/syncable-mirror-status', {
      lease: { owner: 'page:other', until: Date.now() + 60_000 },
    });

    expect(await runInBackground(slice)).toEqual({
      continue: false,
      status: { busy: true },
    });
    expect(notion.calls).toEqual([]);
    status.set(T + 'properties/syncable-mirror-status', {
      lease: { owner: 'run:other server', until: Date.now() - 1 },
    });
    expect((await runInBackground(slice)).status.added).toBe(1);
  });
});
