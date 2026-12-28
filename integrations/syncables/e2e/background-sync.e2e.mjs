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
 *
 * `E2E_PACKAGE=0.3.0` runs a published version of the package.
 *
 * `E2E_PROXY=real` puts the integration proxy itself in the place of the
 * mock: its router, PostgreSQL store, OAuth code flow, signatures and key
 * grants, with the catalog `E2E_CATALOG` composed from this checkout's
 * `overlays/`, and the same Notion workspace behind it as an HTTP server. The
 * proxy's binary cannot be pointed at a local provider, so this starts the
 * crate's harness test (`integration-proxy/src/local_harness.rs`); it needs
 * `TEST_DATABASE_URL` and a Rust toolchain. Notion's own authorization page
 * is answered in the browser. It also restarts the proxy between two runs.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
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
  addLinksDatabase,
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
/** A picture in a synced page, answered by the browser's route below. */
const PICTURE = 'https://pictures.example/chart.svg';
const PICTURE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240"><rect width="640" height="240" fill="#f3f1ea"/><g fill="#3b6fd4"><rect x="70" y="130" width="70" height="70"/><rect x="190" y="90" width="70" height="110"/><rect x="310" y="110" width="70" height="90"/><rect x="430" y="50" width="70" height="150"/></g><path d="M50 200h540" stroke="#555" stroke-width="2"/></svg>';
const LARGE = Number(process.env.LARGE_PAGES ?? 500);
const PORT = Number(process.env.E2E_SERVER_PORT ?? 19470);
const PROXY_PORT = Number(process.env.E2E_PROXY_PORT ?? 19472);
const ORIGIN = `http://localhost:${PORT}`;
const PROXY = `http://127.0.0.1:${PROXY_PORT}`;
const REAL = process.env.E2E_PROXY === 'real';
const UPSTREAM_PORT = PROXY_PORT + 1;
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

let notion;
let closeProxy;
/** Stops the proxy and starts it again; only the real one keeps state. */
let restartProxy;
/** What the provider was sent that is not an API call (the real proxy). */
const provider = { tokens: [], authorizations: new Set() };

if (REAL) {
  // Notion itself, as an HTTP server: the fake the mock proxy has inside.
  notion = workspace.create().notion;
  const upstream = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://notion.invalid');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');

    const answer = (status, value, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(value ?? null));
    };

    // The proxy's test hook sends every token request to `/token`.
    if (url.pathname === '/token') {
      provider.tokens.push({ authorization: req.headers.authorization, text });

      return answer(200, {
        access_token: 'fake-notion-access-token',
        token_type: 'bearer',
        bot_id: 'bot-1',
        workspace_id: 'workspace-1',
        workspace_name: 'Example workspace',
        owner: { type: 'user', user: { object: 'user', id: 'user-ann' } },
      });
    }

    provider.authorizations.add(req.headers.authorization);
    const result = notion.request({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      ...(req.method === 'GET' ? {} : { body: text || '{}' }),
    });
    answer(result.status, result.body, result.headers);
  });
  await new Promise(done => upstream.listen(UPSTREAM_PORT, '127.0.0.1', done));

  const crate = resolve(here, '../../../integration-proxy');
  const harness =
    process.env.PROXY_HARNESS_BIN ??
    execFileSync('cargo', ['test', '--no-run', '--message-format=json'], {
      cwd: crate,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
      .split('\n')
      .filter(line => line.startsWith('{'))
      .map(line => JSON.parse(line))
      .find(
        message =>
          message.reason === 'compiler-artifact' &&
          message.executable &&
          message.target.kind.includes('lib'),
      ).executable;
  let child;

  const start = () => {
    child = spawn(harness, ['local_harness', '--ignored', '--nocapture'], {
      env: {
        ...process.env,
        HARNESS_PORT: String(PROXY_PORT),
        HARNESS_UPSTREAM: `http://127.0.0.1:${UPSTREAM_PORT}`,
        HARNESS_CATALOG:
          process.env.E2E_CATALOG ??
          'catalog/2026-12-22-storage-metadata-notion-complete.json',
        OAUTH_NOTION_CLIENT_ID: 'fixture-client',
        OAUTH_NOTION_CLIENT_SECRET: 'fixture-secret',
        RUST_LOG: process.env.PROXY_LOG ?? 'warn',
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    return until(
      'the integration proxy',
      async () => (await fetch(`${PROXY}/healthz`)).ok,
    );
  };

  const stop = () =>
    new Promise(done => {
      child.once('exit', done);
      child.kill('SIGKILL');
    });
  process.on('exit', () => child?.kill('SIGKILL'));
  await start();

  restartProxy = async () => {
    await stop();
    await start();
  };

  closeProxy = async () => {
    await stop();
    upstream.close();
  };
} else {
  fixtures.notion = workspace;
  const proxy = mockProxy({
    platforms: ['notion'],
    frontendOrigin: ORIGIN,
    baseUrl: PROXY,
  });
  await new Promise(done => proxy.listen(PROXY_PORT, '127.0.0.1', done));
  notion = proxy.fixtures.notion.notion;
  closeProxy = () => proxy.close();
}

// `E2E_PACKAGE=0.3.0` tests a published version instead of this checkout.
const published = process.env.E2E_PACKAGE;
const zip = published
  ? readFileSync(
      join(here, `../../../packages/syncables/${published}/syncables.zip`),
    )
  : await packagePlugin();
const version =
  published ??
  JSON.parse(readFileSync(join(here, '../app/package.json'), 'utf8')).version;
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
// Notion's own authorization page is not ours to run: answer it as Notion
// does after a yes, with a code for the redirect address the proxy gave.
if (REAL)
  await context.route('https://api.notion.com/v1/oauth/authorize**', route => {
    const asked = new URL(route.request().url());
    const back = new URL(asked.searchParams.get('redirect_uri'));
    back.searchParams.set('code', 'fake-authorization-code');
    back.searchParams.set('state', asked.searchParams.get('state'));
    provider.authorize = Object.fromEntries(asked.searchParams);

    return route.fulfill({ status: 302, headers: { location: back.href } });
  });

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
// The server may ask first whether the app may contact another server.
await until(
  'the first sync',
  async () => {
    const allow = dialog.getByRole('button', { name: 'Allow', exact: true });

    if (await allow.isVisible()) {
      log('asked:', (await dialog.innerText()).replace(/\s+/g, ' '));
      await allow.click();
    }

    return frame.getByText(/Last synced/).isVisible();
  },
  { timeout: 180_000 },
);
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

  // `busy`: a run that was killed still holds the account for a moment, so
  // this one did nothing and the next interval goes on.
  return !state.running &&
    !state.queued &&
    state.lastSucceededAt &&
    !state.result?.busy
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
addLinksDatabase(notion);
// One page with a picture, linked from outside Notion: the link is kept as
// it is. (A file Notion hosts is copied into Atomic; this server refuses to
// fetch from a local host, so that path is tested in atomic-server and in
// `sync.test.ts`.)
notion.markdown.set('ds-notes-page-6', {
  markdown: `Notes for item 7 of Notes.\n\n![A chart](${PICTURE})\n\n- first point\n- second point\n`,
  truncated: false,
  unknown_block_ids: [],
});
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
// A server that saves only what is on servers the person was shown keeps a
// link to the picture; an older one keeps the picture.
check(
  '1. a picture in the page is in the document, or a link to it',
  (await body(note7.subject)).includes(`[A chart](${PICTURE})`),
  await body(note7.subject),
);
const links = await table('Links');
log('result', JSON.stringify(state.result));
for (const name of [
  // 0.3.0 wrote these two as Markdown images, which such a server refuses.
  ...(published === '0.3.0' ? [] : ['Exclamation', 'Tag']),
  'Address',
  'File',
  'Body',
])
  check(
    `1. a row that names another server is saved: ${name}`,
    !!links?.rows.get(name),
  );

for (const [name, row] of links?.rows ?? []) {
  const values = row.getPropVals();
  log(
    `  ${name}`,
    JSON.stringify(
      (values instanceof Map
        ? [...values.values()]
        : Object.values(values)
      ).filter(value => /example\.com|pictures|notion\.so/.test(String(value))),
    ),
    JSON.stringify(await body(row.subject)),
  );
}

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

if (REAL) {
  const token = provider.tokens[0];
  check(
    'real proxy: the OAuth code was exchanged once, as the registered client',
    provider.tokens.length === 1 &&
      provider.authorize?.client_id === 'fixture-client' &&
      new URL(provider.authorize.redirect_uri).origin === PROXY &&
      /^Basic /.test(token.authorization ?? '') &&
      token.text.includes('fake-authorization-code'),
    `${provider.tokens.length} token requests`,
  );
  check(
    'real proxy: Notion only ever saw the token the proxy keeps',
    provider.authorizations.size === 1 &&
      provider.authorizations.has('Bearer fake-notion-access-token'),
    [...provider.authorizations]
      .map(value => String(value).slice(0, 12))
      .join(),
  );
  // Everything the proxy knows is in PostgreSQL; the server only holds the
  // key grant it was handed when background sync was turned on.
  await restartProxy();
  log('proxy restarted');
}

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

if (REAL)
  check(
    'real proxy: after its restart the stored key grant still reads and writes',
    provider.tokens.length === 1 && provider.authorizations.size === 1,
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
    await view.route(PICTURE, route =>
      route.fulfill({ contentType: 'image/svg+xml', body: PICTURE_SVG }),
    );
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
await closeProxy();
rmSync(store, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(process.exitCode ?? 0);
