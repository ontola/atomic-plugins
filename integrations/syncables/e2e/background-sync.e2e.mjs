#!/usr/bin/env node
// @wc-ignore-file
/**
 * Background Notion sync, end to end, against a real atomic-server:
 *
 *   node integrations/syncables/e2e/background-sync.e2e.mjs
 *
 * Needs an atomic-server with background runs (ontola/atomic-server#3113):
 * `ATOMIC_SERVER_BIN` (the binary) and `ATOMIC_BROWSER` (that checkout's
 * `browser/`, for Playwright and `@tomic/lib`). It is not a lane tier yet,
 * because the pinned atomic-server (`.atomic-server-ref`) is older.
 *
 * It starts the server on a fresh store, the mock integration proxy with a
 * whole Notion workspace behind it (`fixtures/notion-workspace`), and a
 * browser once: to install the package built from this checkout, connect
 * Notion, and turn "Keep in sync in the background" on, with the host's own
 * confirmation. Then the browser is closed and everything else happens with
 * nobody's tab open:
 *
 * 1. a database added in Notion becomes a table with rows and page content;
 * 2. a change made in Notion is picked up by the next run;
 * 3. an edit made in Atomic reaches Notion;
 * 4. the server is killed in the middle of a large sync and restarted: the
 *    sync goes on and no row exists twice;
 * 5. turned off, nothing runs any more.
 *
 * `SHOTS=<dir>` also saves screenshots (desktop and 390 px, scale 2).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixtures } from '../../localthought/fixtures/index.mjs';
import { mockProxy } from '../../localthought/mock-proxy.mjs';
import workspace, {
  addDatabase,
} from '../fixtures/notion-workspace/scenario.mjs';
import { packagePlugin } from '../app/package.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const BROWSER = resolve(
  process.env.ATOMIC_BROWSER ?? join(here, '../../../browser'),
);
const BIN = resolve(
  process.env.ATOMIC_SERVER_BIN ??
    join(BROWSER, '../target/debug/atomic-server'),
);
const SHOTS = process.env.SHOTS;
const LARGE = Number(process.env.LARGE_PAGES ?? 500);
const PORT = Number(process.env.E2E_SERVER_PORT ?? 19470);
const PROXY_PORT = Number(process.env.E2E_PROXY_PORT ?? 19472);
const ORIGIN = `http://localhost:${PORT}`;
const PROXY = `http://127.0.0.1:${PROXY_PORT}`;
const P = 'https://atomicdata.dev/properties/';
const I = 'https://atomicdata.dev/integrations/properties/';
const S = 'https://atomicdata.dev/syncables/v1/';

const require = createRequire(join(BROWSER, 'e2e/package.json'));
const { chromium } = require('@playwright/test');
const lib = await import(
  pathToFileURL(join(BROWSER, 'lib/dist/index.js')).href
);

const log = (...args) =>
  console.info(new Date().toISOString().slice(11, 19), ...args);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const results = [];

function check(name, ok, detail = '') {
  results.push({ name, ok });
  log(ok ? 'PASS' : 'FAIL', name, detail);
  if (!ok) process.exitCode = 1;
}

async function until(what, probe, { timeout = 120_000, every = 1000 } = {}) {
  const end = Date.now() + timeout;
  let last;

  for (;;) {
    try {
      last = await probe();
      if (last) return last;
    } catch (error) {
      last = error;
    }

    if (Date.now() > end)
      throw new Error(`Timed out waiting for ${what}: ${String(last)}`);
    await sleep(every);
  }
}

// ---- The three processes ----

const store = mkdtempSync(join(tmpdir(), 'syncables-background-'));
let server;

function startServer() {
  server = spawn(BIN, ['--port', String(PORT), '--integration-proxy', PROXY], {
    env: {
      ...process.env,
      ATOMIC_IP: process.env.ATOMIC_IP ?? '127.0.0.1',
      ATOMIC_DATA_DIR: join(store, 'data'),
      ATOMIC_CONFIG_DIR: join(store, 'config'),
      RUST_LOG: process.env.RUST_LOG ?? 'warn',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });

  // Gate on HTTP 200, not on the port: redb's lock outlives the socket.
  return until(
    'atomic-server',
    async () => (await fetch(ORIGIN, { redirect: 'manual' })).status === 200,
    { timeout: 120_000 },
  );
}

process.on('exit', () => server?.kill('SIGKILL'));

const killServer = signal =>
  new Promise(done => {
    server.once('exit', done);
    server.kill(signal);
  });

fixtures.notion = workspace;
const proxy = mockProxy({
  platforms: ['notion'],
  frontendOrigin: ORIGIN,
  baseUrl: PROXY,
});
await new Promise(done => proxy.listen(PROXY_PORT, '127.0.0.1', done));
const notion = proxy.fixtures.notion.notion;
const zip = await packagePlugin();
const version = JSON.parse(
  readFileSync(join(here, '../app/package.json'), 'utf8'),
).version;
await startServer();
log('server', ORIGIN, 'proxy', PROXY, 'store', store);

// ---- Once, with a browser: install, connect, turn it on ----

// A profile on disk, so the screenshots at the end can open the same
// signed-in app again after the browser has been closed in between.
const profile = mkdtempSync(join(tmpdir(), 'syncables-profile-'));
const context = await chromium.launchPersistentContext(profile, {
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
page.on('pageerror', error => log('pageerror', String(error).slice(0, 300)));
if (process.env.E2E_CONSOLE)
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()))
      log(message.type(), message.text().slice(0, 300));
  });

process.on('uncaughtException', async error => {
  console.error(error);
  await page
    .screenshot({ path: join(SHOTS ?? tmpdir(), 'failure.png') })
    .catch(() => undefined);
  console.error('at', page.url());
  console.error(
    await page
      .frameLocator('iframe[title="App"]')
      .locator('body')
      .innerText({ timeout: 3000 })
      .catch(() => '(no frame)'),
  );
  process.exit(1);
});

async function shoot(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, `${name}-desktop.png`) });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SHOTS, `${name}-mobile.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
}

await context.addInitScript(origin => {
  if (window === window.top)
    localStorage.setItem('integration-proxy-url', origin);
}, PROXY);
await context.route('**/integrations/catalog.json', route =>
  route.fulfill({
    json: [
      {
        [`${P}isA`]: [
          'https://atomicdata.dev/integrations/classes/PluginCatalogEntry',
        ],
        [`${P}shortname`]: 'syncables',
        [`${P}name`]: 'Syncables',
        [`${I}enabled`]: true,
        [`${I}listed`]: false,
        [`${I}version`]: version,
        [`${I}plugin-package`]: `packages/syncables/${version}/syncables.zip`,
        [`${I}plugin-package-integrity`]: `sha384-${createHash('sha384').update(zip).digest('base64')}`,
        [`${I}service-class`]: `${S}classes/platform`,
      },
    ],
  }),
);
await context.route('**/packages/syncables/**/syncables.zip', route =>
  route.fulfill({ body: zip, contentType: 'application/zip' }),
);
// The mock proxy has no service list; the Apps page asks for one.
await context.route(`${PROXY}/catalog/apps`, route =>
  route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: {
      version: 1,
      platforms: [
        { id: 'notion', name: 'Notion', description: 'Pages and databases' },
      ],
    },
  }),
);

await page.goto(`${ORIGIN}/app/dev-drive`);
await page.waitForURL(/(?:did(?:%3A|:)ad|atomic)(?:%3A|:)/, {
  timeout: 90_000,
});
const secret = await until('the dev drive secret', () =>
  page.evaluate(() => localStorage.getItem('atomic-test.dev-drive-secret')),
);
await page.goto(`${ORIGIN}/app/apps`);
await page.getByRole('checkbox', { name: 'Show experimental apps' }).check();
await page
  .locator('[data-proxy-platform="notion"]')
  .getByRole('button', { name: 'Connect Notion' })
  .click();
const dialog = page.locator('dialog[open]');
await dialog.getByRole('button', { name: 'Install' }).click();
await page.waitForURL(/[?&]subject=/);
const platform = new URL(page.url()).searchParams.get('subject');
const frame = page.frameLocator('iframe[title="App"]');
await frame.getByRole('button', { name: 'Add account' }).click({
  timeout: 60_000,
});
// No connection yet: to the proxy's consent page and back.
await dialog.getByRole('button', { name: 'Connect' }).click();
await page.waitForURL(url => url.origin === PROXY, { timeout: 30_000 });
await page.locator('button[type="submit"]:not([name="cancel"])').click();
await page.waitForURL(url => url.origin === ORIGIN, { timeout: 60_000 });
// Back from the proxy the Platform lists the new account; open it.
await frame
  .getByRole('button', { name: 'Example workspace' })
  .click({ timeout: 90_000 });
const principal = await until('the account page', () => {
  const subject = new URL(page.url()).searchParams.get('subject');

  return subject && subject !== platform ? subject : undefined;
});
log('account', principal);

// A new account syncs once in the frame; wait for that to end.
await frame.getByText(/Last synced/).waitFor({ timeout: 180_000 });
const toggle = frame.locator('[data-background-toggle]');
await toggle.waitFor({ timeout: 30_000 });
check('the account page offers background sync', await toggle.isVisible());
await shoot('1-account-page-off');

await toggle.check();
await dialog.getByRole('heading', { name: /work in the background/ }).waitFor();
await dialog.getByTestId('background-external-writes').check();
await shoot('2-confirmation');
await dialog.getByTestId('background-allow').click();
await frame
  .locator('[data-background-status]')
  .filter({ hasText: /background/i })
  .waitFor({ timeout: 30_000 });
await until('the toggle to be on', () => toggle.isChecked());
await page.waitForTimeout(1500);
await shoot('3-account-page-on');

// ---- From here on, nobody has the app open ----

const agent = await lib.Agent.fromSecret(secret);
const atomic = new lib.Store({ serverUrl: ORIGIN, agent });
const read = subject =>
  atomic.fetchResourceFromServer(subject, { noWebSocket: true });

async function signed(path, body) {
  const url = `${ORIGIN}${path}`;
  const payload = JSON.stringify(body);
  const headers = await lib.signRequest(
    url,
    agent,
    { 'Content-Type': 'application/json' },
    { method: 'POST', body: payload },
  );
  const response = await fetch(url, { method: 'POST', headers, body: payload });
  const text = await response.text();

  if (!response.ok) throw new Error(`${path} ${response.status}: ${text}`);

  return text ? JSON.parse(text) : undefined;
}

const NAME = `${P}name`;
const drive = String((await read(platform)).get(`${P}parent`));

/** Subjects a query lists, read from the server as the person. */
async function query(property, value) {
  const found = [];

  for (let pageNo = 0; ; pageNo++) {
    const url = new URL(`${ORIGIN}/query`);
    url.searchParams.set('property', property);
    url.searchParams.set('value', value);
    url.searchParams.set('page_size', '100');
    url.searchParams.set('current_page', String(pageNo));
    const collection = await read(url.href);
    const members = collection.get(
      'https://atomicdata.dev/properties/collection/members',
    );
    if (!Array.isArray(members) || !members.length) break;
    found.push(
      ...members.map(member =>
        typeof member === 'string' ? member : member['@id'],
      ),
    );
    if (members.length < 100) break;
  }

  return found;
}

const children = parent => query(`${P}parent`, parent);
const installations = await query(
  `${P}isA`,
  'https://atomicdata.dev/classes/Installation',
);
const app = installations[0];
check('one Installation of the package', installations.length === 1, app);
const background = (op, more = {}) =>
  signed('/app-background', { drive, app, target: principal, op, ...more });
const body = async subject =>
  (await signed('/app-document-markdown', { subject })).markdown;

/** The table under the account with this name, and its rows by name. */
async function table(name) {
  for (const subject of await children(principal)) {
    const resource = await read(subject);
    if (resource.get(NAME) !== name) continue;
    const rows = new Map();
    let total = 0;

    for (const row of await children(subject)) {
      const found = await read(row);
      const isA = found.get(`${P}isA`) ?? [];
      // The table's own row Class lives under it too.
      if (isA.includes('https://atomicdata.dev/classes/Class')) continue;
      total += 1;
      rows.set(String(found.get(NAME)), found);
    }

    return { subject, rows, total };
  }

  return undefined;
}

const idle = async () => {
  const state = await background('state');

  return !state.running && !state.queued && state.lastSucceededAt
    ? state
    : undefined;
};

/** Asks for a run now and waits until one that started after this ends. */
async function runNow() {
  // A run that was already going does not count: one that starts from now.
  await until('the runner to be idle', idle, { timeout: 900_000 });
  const before = Date.now();
  await background('start');

  return until(
    'a background run',
    async () => {
      const state = await idle();
      if (state?.lastError) throw new Error(state.lastError);

      return state && state.lastStartedAt >= before ? state : undefined;
    },
    { timeout: 900_000, every: 2000 },
  );
}

let state = await background('state');
check(
  'background sync is on, for the person who turned it on, writes included',
  state.enabled && state.actor === agent.subject && state.externalWrites,
  JSON.stringify({ interval: state.intervalSeconds, actor: state.actor }),
);
const accountUrl = page.url();
await context.close();
log('browser closed');

// 1. A database added in Notion becomes a table with rows and content.
const requestsBefore = notion.calls.length;
addDatabase(notion, 'ds-notes', 'Notes', 30, { id: 'ds-projects', count: 4 });
state = await runNow();
let notes = await table('Notes');
check(
  '1. a new database becomes a table with its rows',
  notes?.total === 30 && notes.rows.size === 30,
  `${notes?.total} rows, ${notion.calls.length - requestsBefore} requests to Notion`,
);
const note7 = notes.rows.get('Notes 7');
check(
  '1. a row is a document with the page content',
  (note7.get(`${P}isA`) ?? []).includes(
    'https://atomicdata.dev/classes/DocumentV2',
  ) && (await body(note7.subject)).includes('Notes for item 7 of Notes.'),
);
const projects = await table('Projects');
const cells = note7.getPropVals();
const linked = (
  cells instanceof Map ? [...cells.values()] : Object.values(cells)
).some(
  value =>
    Array.isArray(value) &&
    value.includes(projects.rows.get('Projects 3')?.subject),
);
check('1. a relation points at the row of the other table', linked);

// 2. A change made in Notion is picked up by the next run.
notion.edit('ds-notes-page-4', notionPage => {
  notionPage.properties.Name.title = [
    {
      type: 'text',
      text: { content: 'Renamed in Notion' },
      plain_text: 'Renamed in Notion',
      annotations: {},
    },
  ];
});
notion.markdown.set('ds-notes-page-4', {
  markdown: 'Rewritten in Notion.\n',
  truncated: false,
  unknown_block_ids: [],
});
await runNow();
notes = await table('Notes');
const renamed = notes.rows.get('Renamed in Notion');
check(
  '2. a change in Notion reaches Atomic: title and content',
  !!renamed &&
    notes.total === 30 &&
    (await body(renamed.subject)).includes('Rewritten in Notion.'),
);

// 3. An edit made in Atomic reaches Notion.
const edited = notes.rows.get('Notes 9');
edited.set(NAME, 'Edited in Atomic', false);
await edited.save();
await runNow();
const remote = notion.pages.get('ds-notes-page-8');
check(
  '3. an edit in Atomic reaches Notion',
  remote.properties.Name.title
    .map(part => part.plain_text ?? part.text?.content)
    .join('') === 'Edited in Atomic',
  JSON.stringify(remote.properties.Name.title).slice(0, 120),
);

// 4. Killed in the middle of a large sync, restarted: it goes on, no doubles.
// `LARGE_PAGES=0` leaves this part out.
if (LARGE > 0) {
  addDatabase(notion, 'ds-big', 'Archive', LARGE);
  await background('start');
  const partial = await until(
    'the large sync to be under way',
    async () => {
      const found = await table('Archive');

      return found && found.total >= Math.min(120, LARGE / 4)
        ? found
        : undefined;
    },
    { timeout: 600_000, every: 3000 },
  );
  await killServer('SIGKILL');
  log(`killed the server with ${partial.total} of ${LARGE} rows`);
  check('4. the kill came mid-sync', partial.total < LARGE, `${partial.total}`);
  await sleep(8000);
  await startServer();
  log('server restarted');
  state = await until(
    'the large sync to finish after the restart',
    async () => {
      const now = await background('state');
      log(
        '  slice',
        JSON.stringify(now.result),
        now.running ? 'running' : now.queued ? 'queued' : 'idle',
        now.lastError ?? '',
      );

      return idle();
    },
    { timeout: 1_800_000, every: 10_000 },
  );
  const archive = await table('Archive');
  check(
    '4. after the restart every page is a row, once',
    archive.total === LARGE && archive.rows.size === LARGE,
    `${archive.total} rows, ${archive.rows.size} different names`,
  );
  let withBody = 0;
  for (const [name, row] of archive.rows)
    if (
      (await body(row.subject)).includes(
        `Notes for item ${name.split(' ')[1]} of Archive.`,
      )
    )
      withBody += 1;
  check('4. every row has its page content', withBody === LARGE, `${withBody}`);
  const keys = new Set(
    [...archive.rows.values()].map(row =>
      row.get(`${S}properties/syncable-source-key`),
    ),
  );
  check(
    '4. no page was imported twice',
    keys.size === LARGE,
    `${keys.size} source keys`,
  );
}

// 5. Turned off: nothing runs any more.
await background('disable');
state = await background('state');
const quiet = notion.calls.length;
notion.edit('ds-notes-page-1', notionPage => {
  notionPage.properties.Name.title = [
    {
      type: 'text',
      text: { content: 'After turning off' },
      plain_text: 'After turning off',
      annotations: {},
    },
  ];
});
const refused = await background('start').then(
  () => false,
  error => /not turned on/.test(String(error)),
);
await sleep(30_000);
notes = await table('Notes');
check(
  '5. turned off: no run, no request to Notion, "run now" refused',
  !state.enabled &&
    refused &&
    notion.calls.length === quiet &&
    !notes.rows.has('After turning off'),
  `${notion.calls.length - quiet} requests`,
);

log(
  results.every(result => result.ok) ? 'ALL PASSED' : 'FAILED',
  `${results.filter(result => result.ok).length}/${results.length}`,
);

// Screenshots of the result, after every check: the browser opens again
// only here.
if (SHOTS) {
  for (const [suffix, viewport] of [
    ['desktop', { width: 1280, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    const view = await chromium.launchPersistentContext(profile, {
      deviceScaleFactor: 2,
      viewport,
    });
    const tab = view.pages()[0] ?? (await view.newPage());

    const open = async (subject, name, text) => {
      const url = new URL(accountUrl);
      url.searchParams.set('subject', subject);
      await tab.goto(url.href);
      await tab
        .getByText(text)
        .first()
        .waitFor({ timeout: 60_000 })
        .catch(error => log('screenshot without', text, String(error)));
      await tab.waitForTimeout(1500);
      await tab.screenshot({ path: join(SHOTS, `${name}-${suffix}.png`) });
    };

    await open(notes.subject, '4-synced-table', 'Notes 7');
    await open(
      notes.rows.get('Notes 7').subject,
      '5-synced-page',
      'Notes for item 7 of Notes.',
    );
    await view.close();
  }
}

await killServer('SIGTERM');
proxy.close();
rmSync(store, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(process.exitCode ?? 0);
