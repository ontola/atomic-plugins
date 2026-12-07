// @wc-ignore-file
/**
 * Bank statements (`integrations/money/`), end to end on the generic host
 * file entry point (atomic-server#1653): the importer is discovered on the
 * Integrations page, set up, and fed synthetic MT940 and camt.053 files
 * through the host's file picker, preview and approval.
 *
 * Publication is test-side: a maintainer's step (publish `plugin.js` from a
 * draft to this server's integration store) that has no generic
 * catalog-to-store path yet (atomic-plugins#94). Everything after it is what
 * a person does: find "Bank statements" among the community plugins, create
 * a draft, set it up, import, reload, import again.
 *
 * A second test installs the Money drive app (`app/`) from the catalog, as a
 * person does, and imports into the table that install gave it: on first
 * open the app made it a table of the shared `bank-transaction-v1` class
 * (ontola/atomic-plugins#177 item 8) and writes the rows itself, at the
 * published property subjects, with no importer involved. The pinned server
 * and the browser fetch those terms from GitHub Pages themselves, as in
 * production; `beforeAll` first checks Pages serves them with the committed
 * bytes (`ontology-kit/served.mjs`), so an unpublished term fails here with
 * a message, not deep in a write. This needs network access to
 * https://ontola.github.io.
 *
 * A third test adds that same app as a view of the importer's table (the
 * app's first open listed the importer's class in its `renders`, so Add view
 * offers it), imports through it with the host's review
 * (atomic-server#1774), reads the statements table (#1768) and saves a
 * category after the person allows editing in the host's bar (#1788).
 *
 * Needs an atomic-server with manifest `accepts`/`destination` and the
 * PluginPage Import tab (atomic-server#1691, for #1653; in the pinned
 * `.atomic-server-ref`); against a host without them, publishing fails on
 * the unknown manifest field. Run it the way CI does:
 *   node integrations/tooling/run-lane.mjs money --tier e2e
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import {
  before,
  createFromCatalog,
} from '../../../browser/e2e/tests/test-utils';
import { enableIntegrationDiscovery } from '../../../browser/e2e/tests/integration-settings-utils';
import { appVersion } from '../../tooling/apps.mjs';

/**
 * The catalog's version of the Money app (integrations/catalog.json), read at
 * load by `appVersion`, so a version bump needs no edit here.
 */
const VERSION = appVersion('money');
const APP_FRAME = 'iframe[title="App"]';
const CLASSTYPE = 'https://atomicdata.dev/properties/classtype';
const IS_A = 'https://atomicdata.dev/properties/isA';

const read = (name: string) =>
  readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const bundle = read('plugin.js');
const mt940 = read('fixtures/synthetic.mt940');
const camt = read('fixtures/synthetic.camt053.xml');

test.describe('money integration', () => {
  test.beforeAll(async () => {
    const served = (await import(
      '../../../ontology-kit/served.mjs' as string
    )) as {
      classTermPaths(name: string): string[];
      servedProblems(paths: string[]): Promise<string[]>;
      notServedMessage(problems: string[]): string;
    };
    const problems = await served.servedProblems(
      served.classTermPaths('bank-transaction-v1'),
    );
    if (problems.length) throw new Error(served.notServedMessage(problems));
  });
  test.beforeEach(before);
  test.beforeEach(async ({ page }) => {
    await enableIntegrationDiscovery(page);
  });

  test('Bank statements: discover, set up, import, reimport and refuse bad files', async ({
    page,
  }) => {
    // Set up creates eleven properties, a class, a table and a view, each its
    // own signed commit; the removed mt940.spec.ts measured 25–35s for that
    // step under load.
    test.setTimeout(300_000);
    const main = page.getByRole('main');

    // Maintainer: publish the committed bundle to this server's store.
    const release = await publishBundle(page);

    // User: discover it and create a draft from the release.
    await page
      .getByRole('checkbox', { name: 'Show experimental apps' })
      .check();
    const card = releaseCard(page, release);
    await expect(card.getByText('Unverified', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Open', exact: true }).click();
    await page
      .locator('dialog[open]')
      .getByRole('button', { name: 'Create draft', exact: true })
      .click();
    await expect(
      main.getByRole('heading', { name: 'Bank statements', level: 1 }),
    ).toBeVisible({ timeout: 45_000 });
    const importer = page.url();

    // A file importer has no Run button, schedule or trigger: only Import.
    await expect(
      page.getByRole('tab', { name: 'Import', exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole('button', { name: 'Run', exact: true }),
    ).toHaveCount(0);
    await main.getByRole('button', { name: 'Set up', exact: true }).click();
    const file = main.getByLabel('File to import');
    await expect(file).toBeVisible({ timeout: 120_000 });

    // Refused before anything is planned, let alone written.
    for (const [name, text, message] of [
      [
        'unbalanced.mt940',
        mt940.replace('107,66', '107,67'),
        'does not reconcile',
      ],
      ['notes.txt', 'Not a bank statement\n', 'MT940'],
      ['broken.xml', '<Document><Stmt></Document>', 'Malformed camt.053'],
      ['long.mt940', `:20:X\n${'x'.repeat(600_000)}\n`, 'smaller than 512 KB'],
      ['many.mt940', manyTransactions(501), 'at most 500 transactions'],
      ['huge.xml', 'x'.repeat(5_000_001), 'accepts at most'],
    ] as const) {
      await file.setInputFiles({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(text),
      });
      await preview(page);
      await expect(main.getByRole('alert')).toContainText(message, {
        timeout: 60_000,
      });
      await expect(page.locator('dialog[open]')).toHaveCount(0);
    }

    // Nothing above was written: the first real import still proposes both.
    await choose(page, 'statement.mt940', mt940);
    await preview(page);
    const dialog = page.locator('dialog[open]');
    // Two transactions, and the statement they came from (#1768).
    await expect(
      dialog.getByRole('button', { name: 'Apply 3 changes' }),
    ).toBeVisible({ timeout: 120_000 });
    await expect(dialog.getByText(/1 statements reconciled/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Apply 3 changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });

    // Persisted: the rows are there after a full reload.
    await page.reload();
    await main.getByRole('link', { name: 'Open workspace' }).click();
    await expect(
      main.getByText('Fixture lunch', { exact: false }).first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      main.getByText('-12.34', { exact: true }).first(),
    ).toBeVisible();

    // Edit one imported row locally.
    const lunch = await rowNamed(page, 'Fixture lunch');
    await page.goto(showUrl(page, lunch));
    const edited = await page.evaluate(async subject => {
      const store = window.store!;
      const row = await store.getResource(subject);
      const [property] = Object.entries(row.getPropVals()).find(
        ([key, value]) =>
          value === 'Fixture lunch' &&
          key !== 'https://atomicdata.dev/properties/name',
      )!;
      await row.set(property, 'Lunch with a client (edited here)');
      await row.save();

      return property;
    }, lunch);

    // Reimport: nothing new, and the local edit survives.
    await page.goto(importer);
    await choose(page, 'statement.mt940', mt940);
    await preview(page);
    await expect(
      dialog.getByText(/2 previously imported transactions skipped/),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      dialog.getByRole('button', { name: /^Apply \d+ changes?$/ }),
    ).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    expect(await valueOf(page, lunch, edited)).toBe(
      'Lunch with a client (edited here)',
    );

    // The bank changing a transaction it already sent is a conflict, shown
    // and blocked, not an overwrite.
    await choose(
      page,
      'changed.mt940',
      mt940.replace('Fixture lunch', 'Fixture dinner'),
    );
    await preview(page);
    await expect(dialog.getByText('This import is paused')).toBeVisible({
      timeout: 60_000,
    });
    await expect(dialog.getByText(/Source value/).first()).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: /^Apply \d+ changes?$/ }),
    ).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    expect(await valueOf(page, lunch, edited)).toBe(
      'Lunch with a client (edited here)',
    );

    // camt.053 of the same period: identities are per format, so two new
    // rows, and a statement row of its own.
    await choose(page, 'statement.xml', camt);
    await preview(page);
    await expect(
      dialog.getByRole('button', { name: 'Apply 3 changes' }),
    ).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Apply 3 changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await choose(page, 'statement.xml', camt);
    await preview(page);
    await expect(
      dialog.getByText(/2 previously imported transactions skipped/),
    ).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    // An older MT940 export in Windows-1252: the host decodes it, so the
    // narrative arrives as "Café", not as a replacement character.
    const legacy = mt940
      .replace(/TEST-1/g, 'CP-1')
      .replace(/TEST-2/g, 'CP-2')
      .replace('Fixture lunch', 'Café lunch');
    await page
      .getByRole('main')
      .getByLabel('File to import')
      .setInputFiles({
        name: 'legacy.sta',
        mimeType: 'text/plain',
        buffer: Buffer.from(legacy, 'latin1'),
      });
    await preview(page);
    await expect(
      dialog.getByRole('button', { name: 'Apply 2 changes' }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(dialog.getByText('"Café lunch"').first()).toBeVisible();
  });

  test('Money app installed from the catalog: imports into its own bank-transaction-v1 table, no importer', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const terms = (await import(
      '../../../ontology-kit/terms.mjs' as string
    )) as {
      classes: Record<string, { subject: string }>;
      properties: Record<string, { subject: string }>;
    };
    const shared = terms.classes['bank-transaction-v1'].subject;

    // The person installs Money from the catalog. It opens on a table of its
    // own, which its first open turns into a Bank transactions table of the
    // shared class, listing that class in what it renders.
    await installFromCatalog(page);
    const app = page.frameLocator(APP_FRAME);
    await expect(
      app.getByRole('heading', { name: 'Bring in your bank transactions' }),
    ).toBeVisible({ timeout: 60_000 });
    const installed = new URL(page.url()).searchParams.get('subject')!;
    const own = await tableOf(page);
    await expect
      .poll(() => classtypeOf(page, own), { timeout: 30_000 })
      .toBe(shared);
    await expect
      .poll(() => rendersOf(page, installed, shared), { timeout: 30_000 })
      .toBe(true);

    // Import from inside the app: check, preview, then the app's own writes
    // (no importer, so no host review). Nothing is written before Import.
    const input = app.locator('input[type="file"]');
    const sheet = app.getByRole('dialog', { name: 'Import statement' });
    await input.setInputFiles({
      name: 'statement.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940),
    });
    await expect(sheet.getByRole('tab', { name: 'New 2' })).toBeVisible({
      timeout: 30_000,
    });
    expect(await rowsOf(page, own)).toEqual([]);
    await sheet.getByRole('button', { name: 'Import 2 transactions' }).click();
    await expect(sheet).toBeHidden({ timeout: 60_000 });
    await expect(app.getByRole('status').first()).toContainText('Imported 2', {
      timeout: 60_000,
    });
    // The shared sync-status card (Q-084) dates the import and stays
    // read-only: there is no provider to send anything to.
    const syncCard = app.getByRole('region', { name: 'Sync status' });
    await expect(syncCard).toContainText('Synced just now');
    await expect(syncCard).toContainText(
      '2 transactions from 1 statement; 2 imported here at the last sync',
    );
    await expect(syncCard).not.toContainText('Last sync:');
    await expect(syncCard).toContainText(
      'Read-only: edits here stay in Atomic. There is no bank connection',
    );
    const lunch = app.getByRole('button', { name: /Fixture lunch/ });
    await expect(lunch).toBeVisible();
    await expect(
      app.getByText('−€12.34', { exact: true }).first(),
    ).toBeVisible();

    // As committed: shared rows, at the published subjects, exact strings.
    const rows = await rowsOf(page, own);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row[IS_A]).toEqual([shared]);
    const stored = rows.find(
      r => r[terms.properties['bank-description'].subject] === 'Fixture lunch',
    )!;
    expect(stored).toMatchObject({
      [terms.properties['bank-amount'].subject]: '-12.34',
      [terms.properties['bank-currency'].subject]: 'EUR',
      [terms.properties['bank-account'].subject]: 'NL00BUNQ0000000000',
      [terms.properties['bank-value-date'].subject]: '2026-09-02',
      [terms.properties['bank-reference'].subject]: 'TEST-1',
    });

    // The statement the app stored: the strip and the Imports tab.
    await expect(app.getByRole('group', { name: /^Accounts/ })).toContainText(
      /€107\.66\s*on /,
      { timeout: 30_000 },
    );
    await app.getByRole('tab', { name: /^Imports/ }).click();
    await expect(app.getByRole('table')).toContainText(/€100\.00 →\s*€107\.66/);
    await app.getByRole('tab', { name: /^Transactions/ }).click();

    // Its own rows: a category saves at once, with no "Allow editing".
    await lunch.click();
    const details = app.getByLabel('Transaction details');
    await expect(details).toContainText('NL00 BUNQ 0000 0000 00 · EUR');
    await expect(details).not.toContainText('allow it to edit them');
    await details.getByLabel('Category').fill('Meals');
    await details.getByLabel('Category').press('Tab');
    await expect(details).toContainText('Saved', { timeout: 30_000 });
    await expect(
      page.getByRole('group', { name: 'Let this app edit rows' }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Stored on the row itself: after a reload the ledger shows it.
    await page.reload();
    await expect(
      app.getByRole('button', { name: /Fixture lunch/ }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(app.getByRole('table')).toContainText('Meals');

    // The same file again: nothing new. A changed booking blocks the file.
    await input.setInputFiles({
      name: 'statement.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940),
    });
    await expect(sheet).toContainText(
      'Nothing new in this file. All 2 transactions were imported before.',
      { timeout: 30_000 },
    );
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    await input.setInputFiles({
      name: 'changed.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940.replace('Fixture lunch', 'Fixture dinner')),
    });
    await expect(sheet).toContainText(
      'This file changes a transaction you already have',
      { timeout: 30_000 },
    );
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    expect(await rowsOf(page, own)).toHaveLength(2);

    // camt.053 of the same period: identities are per format, so two more
    // rows and a second statement.
    await input.setInputFiles({
      name: 'statement.xml',
      mimeType: 'application/xml',
      buffer: Buffer.from(camt),
    });
    await expect(sheet.getByRole('tab', { name: 'New 2' })).toBeVisible({
      timeout: 30_000,
    });
    await sheet.getByRole('button', { name: 'Import 2 transactions' }).click();
    await expect(sheet).toBeHidden({ timeout: 60_000 });
    await expect(app.getByRole('tab', { name: /^Transactions/ })).toContainText(
      '4',
      { timeout: 60_000 },
    );
    await app.getByRole('tab', { name: /^Imports/ }).click();
    await expect(app.getByRole('table').locator('tbody tr')).toHaveCount(2);
    expect(await rowsOf(page, own)).toHaveLength(4);

    // A row missing a required field (#177; ontology-kit's rule: shown as
    // incomplete, never skipped). The server refuses a commit that lacks a
    // required property of the row's class (lib/src/resources.rs
    // check_required_props; seen in the calendar lane on 2026-10-02), and
    // an empty string is not a date, so the incomplete row this host can
    // hold has an empty Amount (a string): typed by hand in the table.
    const p = terms.properties;
    const stub = await page.evaluate(
      async ({ table, klass, props }) => {
        const store = window.store!;
        const made = await store.newResource({
          parent: table,
          isA: [klass],
          propVals: props,
        });
        await made.save();

        return made.subject;
      },
      {
        table: own,
        klass: shared,
        props: {
          [p['bank-account'].subject]: 'NL00BUNQ0000000000',
          [p['bank-currency'].subject]: 'EUR',
          [p['bank-amount'].subject]: '',
          [p['bank-value-date'].subject]: '2026-09-04',
          [p['bank-booking-date'].subject]: '2026-09-04',
          [p['bank-description'].subject]: 'Typed by hand',
        },
      },
    );
    await app.getByRole('tab', { name: /^Transactions/ }).click();
    // Listed above the ledger through the table subscription, with its note
    // and a way to the row; not a fifth transaction, so the count stands.
    const incomplete = app.getByRole('region', { name: 'Incomplete rows' });
    await expect(incomplete).toContainText('1 row is incomplete', {
      timeout: 30_000,
    });
    await expect(incomplete).toContainText('Typed by hand');
    await expect(incomplete).toContainText('Incomplete: missing Amount');
    await expect(app.getByRole('tab', { name: /^Transactions/ })).toContainText(
      '4',
    );
    await expect(
      app.locator('table.m-ledger').getByText('Typed by hand'),
    ).toHaveCount(0);
    expect(await rowsOf(page, own)).toHaveLength(5);
    // The sync-status card lists it as an ignored group by what it misses,
    // names it under Which, and offers Open row (0.4.2).
    const ignored = syncCard.locator('[data-key=ignored]');
    await expect(ignored).toHaveCount(1);
    await expect(ignored).toContainText(
      '1 transaction is incomplete (missing Amount): shown above the ledger, in no balance, total or import check.',
    );
    await ignored.getByText('Which').click();
    await expect(ignored.locator('.ss-items')).toHaveText('Typed by hand');
    await expect(
      ignored.getByRole('button', { name: 'Open row' }),
    ).toBeVisible();
    await expect(syncCard).toContainText('4 transactions from 2 statements');
    // "Open row" leaves the app for the row's page in the host.
    await incomplete
      .getByRole('button', { name: 'Open row Typed by hand' })
      .click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('subject'), {
        timeout: 30_000,
      })
      .toBe(stub);

    // A load error (0.4.2's card): the host fails the app's first request,
    // `getData`, as a lost connection would, by failing its read of the
    // app's table (not of the app: the page needs that to mount the frame).
    // Back in the same page, without a reload, so the stand-in stays armed.
    await page.evaluate(subject => {
      const store = window.store! as unknown as {
        getResource: (s: string, ...rest: unknown[]) => Promise<unknown>;
        __getResource?: (s: string, ...rest: unknown[]) => Promise<unknown>;
      };
      // Kept on the store, so the recovery below puts the very same method back.
      const original = store.getResource;
      store.__getResource = original;
      store.getResource = (s, ...rest) =>
        s === subject
          ? Promise.reject(new Error('Simulated host failure'))
          : original.call(store, s, ...rest);
    }, own);
    await page.goBack();
    await expect(app.getByRole('status').first()).toContainText('Sync failed', {
      timeout: 60_000,
    });
    await expect(syncCard.locator('[data-key=headline]')).toHaveText(
      /^Sync failed /,
    );
    await expect(syncCard).toContainText("Couldn't load the transactions.");
    await expect(syncCard).toContainText('Simulated host failure');
    await expect(syncCard).toContainText('Try again.');
    await expect(syncCard).toContainText(
      'Read-only: edits here stay in Atomic. There is no bank connection',
    );
    // The host recovers; Try again loads the rows, and the card says so.
    await page.evaluate(() => {
      const store = window.store! as unknown as {
        getResource: unknown;
        __getResource?: unknown;
      };
      store.getResource = store.__getResource;
      delete store.__getResource;
    });
    await app.getByRole('button', { name: 'Try again' }).click();
    await expect(
      app.getByRole('button', { name: 'Fixture lunch', exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(syncCard.locator('[data-key=headline]')).not.toHaveText(
      /^Sync failed /,
    );
    await expect(syncCard).not.toContainText('Simulated host failure');

    // An import that stops midway (0.4.2's card): the host refuses the
    // app's second write (its own writes go through /app-write). The same
    // statement under another account brings 2 new transactions.
    const other = mt940.replaceAll('NL00BUNQ0000000000', 'NL00BUNQ0000000001');
    let writes = 0;
    await page.route('**/app-write', route =>
      ++writes === 2
        ? route.fulfill({ status: 500, body: 'Simulated write failure' })
        : route.continue(),
    );

    try {
      await input.setInputFiles({
        name: 'other.mt940',
        mimeType: 'text/plain',
        buffer: Buffer.from(other),
      });
      await expect(sheet.getByRole('tab', { name: 'New 2' })).toBeVisible({
        timeout: 30_000,
      });
      await sheet
        .getByRole('button', { name: 'Import 2 transactions' })
        .click();
      await expect(sheet).toContainText("The import didn't go through", {
        timeout: 60_000,
      });
      await expect(syncCard).toContainText(
        'The import stopped before every row was written.',
      );
      await expect(syncCard).toContainText(
        'The rows written so far are kept; check the same file again to import the rest.',
      );
      expect(writes).toBeGreaterThanOrEqual(2);
    } finally {
      await page.unroute('**/app-write');
    }

    // The host recovers. Since 0.4.5 (#539, #572) the failed sheet checks
    // the file again against the table and offers only the transaction that
    // was not written, never its old preview of 2. Closing it and checking
    // the same file at once, before anything has waited for the app's copy
    // of the table, reads the table first and proposes the same one.
    await expect(
      sheet.getByRole('button', { name: 'Import 1 transaction' }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      sheet.getByRole('button', { name: 'Import 2 transactions' }),
    ).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    await input.setInputFiles({
      name: 'other.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(other),
    });
    await expect(sheet.getByRole('tab', { name: 'New 1' })).toBeVisible({
      timeout: 30_000,
    });
    await sheet.getByRole('button', { name: 'Import 1 transaction' }).click();
    await expect(sheet).toBeHidden({ timeout: 60_000 });
    await expect(syncCard).not.toContainText(
      'The import stopped before every row was written.',
    );
    // The server has each transaction once.
    const otherRows = async () =>
      (await rowsOf(page, own)).filter(
        r =>
          r[terms.properties['bank-account'].subject] === 'NL00BUNQ0000000001',
      ).length;
    await expect.poll(otherRows, { timeout: 30_000 }).toBe(2);
    await input.setInputFiles({
      name: 'other.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(other),
    });
    await expect(sheet).toContainText(
      'Nothing new in this file. All 2 transactions were imported before.',
      { timeout: 30_000 },
    );
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    expect(await otherRows()).toBe(2);

    // Duplicate rows (0.4.6, #587). The person copies one of the rows the
    // app wrote by hand: the same transaction twice.
    const written = (await rowsOf(page, own)).filter(
      r => r[terms.properties['bank-account'].subject] === 'NL00BUNQ0000000001',
    );
    expect(written).toHaveLength(2);
    // The server serves each row the app wrote with a createdAt, derived
    // from its genesis commit (read here fresh from the server). The app
    // doesn't pick the kept copy by it: its own read of a row it just wrote
    // can lack it, so it keeps the lowest subject instead.
    for (const row of written)
      expect(
        typeof row['https://atomicdata.dev/properties/createdAt'],
        JSON.stringify(row),
      ).toBe('number');
    const transactions = app.getByRole('tab', { name: /^Transactions/ });
    const counted = await transactions.textContent();
    const copied = await page.evaluate(
      async args => {
        const store = window.store!;
        type PropVals = NonNullable<
          NonNullable<Parameters<typeof store.newResource>[0]>['propVals']
        >;
        // The row's own values as the server sent them (JSON), minus the
        // subject and the server-managed atomic properties.
        const propVals = Object.fromEntries(
          Object.entries(args.row).filter(
            ([key]) =>
              key !== '@id' &&
              !key.startsWith('https://atomicdata.dev/properties/'),
          ),
        ) as PropVals;
        const copy = await store.newResource({
          parent: args.table,
          isA: [args.klass],
          propVals,
        });
        await copy.save();

        return copy.subject;
      },
      { row: written[0], table: own, klass: shared },
    );
    await expect.poll(otherRows, { timeout: 30_000 }).toBe(3);
    const duplicates = app.getByRole('region', { name: 'Duplicate rows' });
    await expect(duplicates).toContainText('1 row is a duplicate', {
      timeout: 30_000,
    });
    // Counted once: the Transactions count is what it was.
    expect(await transactions.textContent()).toBe(counted);
    // The kept one is the lower subject, whichever was made first.
    const original = String(written[0]['@id']);
    const [kept, extra] = [original, copied].sort();
    await expect(duplicates.locator('li')).toHaveAttribute(
      'data-duplicate',
      extra,
    );
    // Nothing is removed until the person presses the button.
    expect(await otherRows()).toBe(3);
    await duplicates.getByRole('button', { name: 'Remove duplicate' }).click();
    await expect(duplicates).toContainText('Removed 1 duplicate row.', {
      timeout: 30_000,
    });
    // Gone for good: a new view of the table lists no duplicate.
    await page.reload();
    await expect(transactions).toHaveText(counted ?? '', { timeout: 60_000 });
    await expect(duplicates).toHaveCount(0);
    await expect.poll(otherRows, { timeout: 30_000 }).toBe(2);
    const left = (await rowsOf(page, own)).map(r => r['@id']);
    expect(left).toContain(kept);
    expect(left).not.toContain(extra);
  });

  test('Money app: a view of the importer’s Bank transactions table: import, statements, row editing, in-app check', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const main = page.getByRole('main');

    // The importer, published and set up; nothing imported yet.
    const release = await publishBundle(page);
    await page
      .getByRole('checkbox', { name: 'Show experimental apps' })
      .check();
    await releaseCard(page, release)
      .getByRole('button', { name: 'Open', exact: true })
      .click();
    await page
      .locator('dialog[open]')
      .getByRole('button', { name: 'Create draft', exact: true })
      .click();
    await expect(
      main.getByRole('heading', { name: 'Bank statements', level: 1 }),
    ).toBeVisible({ timeout: 45_000 });
    await main.getByRole('button', { name: 'Set up', exact: true }).click();
    await expect(main.getByLabel('File to import')).toBeVisible({
      timeout: 120_000,
    });
    const sidebar = page.getByRole('navigation').last();
    await sidebar
      .getByRole('button', { name: 'Expand folder' })
      .first()
      .click();
    await sidebar
      .getByRole('button', { name: 'Bank transactions', exact: true })
      .click();
    await expect(
      main.getByRole('heading', { name: 'Bank transactions' }),
    ).toBeVisible({ timeout: 30_000 });
    const table = new URL(page.url()).searchParams.get('subject')!;
    const rowClass = (await classtypeOf(page, table)) as string;

    // The person installs Money from the catalog. Its first open finds the
    // importer's class in this drive and lists it in what the app renders,
    // so the importer's table offers it under Add view below.
    await installFromCatalog(page);
    const app = page.frameLocator(APP_FRAME);
    await expect(
      app.getByRole('heading', { name: 'Bring in your bank transactions' }),
    ).toBeVisible({ timeout: 60_000 });
    const installed = new URL(page.url()).searchParams.get('subject')!;
    await expect
      .poll(() => rendersOf(page, installed, rowClass), { timeout: 30_000 })
      .toBe(true);

    // The person adds it as a view, read-only for now (#1788).
    await page.goto(showUrl(page, table));
    await main.getByRole('button', { name: 'Add view' }).click();
    // Add view lists drive apps once it has read the drive's plugin schema
    // and each App's classes, the github.io terms included (#177 S1, H1):
    // about 9 s measured on 2026-10-01, so not the default 10 s. A lane
    // store kept from earlier runs holds more "Bank statements" installs,
    // all the same bundle.
    await page
      .getByRole('menuitem', { name: 'Bank statements' })
      .first()
      .click({ timeout: 60_000 });

    if (process.env.ATOMIC_EXTERNAL_ROW_WRITES_E2E === '1') {
      await page
        .locator('dialog[open]')
        .getByRole('button', { name: 'Read-only' })
        .click();
    }

    await expect(
      app.getByRole('heading', { name: 'Bring in your bank transactions' }),
    ).toBeVisible({ timeout: 45_000 });
    // The sync-status card on the importer's table: read-only, and saving a
    // category or note asks for editing first (0.4.2).
    const syncCard = app.getByRole('region', { name: 'Sync status' });
    await expect(syncCard).toContainText(
      'Read-only: edits here stay in Atomic. There is no bank connection',
    );
    await expect(syncCard).toContainText(
      'Saving a category or note asks you to allow editing first.',
    );

    // The deployed host renders attached views read-only.
    if (process.env.ATOMIC_EXTERNAL_ROW_WRITES_E2E !== '1') return;

    // Import from inside the app: check, preview, then the host's own
    // review (#1774). Nothing is written before Apply.
    const input = app.locator('input[type="file"]');
    await input.setInputFiles({
      name: 'statement.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940),
    });
    const sheet = app.getByRole('dialog', { name: 'Import statement' });
    await expect(sheet.getByRole('tab', { name: 'New 2' })).toBeVisible({
      timeout: 30_000,
    });
    await sheet.getByRole('tab', { name: /Already imported/ }).click();
    await expect(
      sheet.getByRole('tab', { name: /Already imported/ }),
    ).toHaveAttribute('aria-selected', 'true');
    await sheet.getByRole('tab', { name: /^New/ }).click();
    await sheet.getByRole('button', { name: 'Import 2 transactions' }).click();
    const ask = page.getByRole('group', { name: 'Import with this app' });
    await expect(ask).toContainText('statement.mt940');
    await ask.getByRole('button', { name: 'Preview import' }).click();
    const review = page.locator('dialog[open]');
    await review
      .getByRole('button', { name: 'Apply 3 changes' })
      .click({ timeout: 120_000 });
    await expect(review).toBeHidden({ timeout: 30_000 });
    await expect(sheet).toBeHidden({ timeout: 30_000 });
    await expect(app.getByRole('status').first()).toContainText('Imported 2', {
      timeout: 60_000,
    });
    const lunch = app.getByRole('button', { name: /Fixture lunch/ });
    await expect(lunch).toBeVisible();
    await expect(
      app.getByText('−€12.34', { exact: true }).first(),
    ).toBeVisible();
    // The card dates the importer's import like the app's own.
    await expect(syncCard).toContainText('Synced just now');
    await expect(syncCard).toContainText('2 imported here at the last sync');

    // The statement row, with its balances: the strip and the Imports tab.
    await expect(app.getByRole('group', { name: /^Accounts/ })).toContainText(
      /€107\.66\s*on /,
      { timeout: 30_000 },
    );
    await app.getByRole('tab', { name: /^Imports/ }).click();
    await expect(app.getByRole('table')).toContainText(/€100\.00 →\s*€107\.66/);
    await app.getByRole('tab', { name: /^Transactions/ }).click();

    // Detail: the category is the person's. Saving asks, in the host's bar.
    await lunch.click();
    const details = app.getByLabel('Transaction details');
    await expect(details).toContainText('NL00 BUNQ 0000 0000 00 · EUR');
    await expect(details).toContainText('allow it to edit them');
    await details.getByLabel('Category').fill('Meals');
    await details.getByLabel('Category').press('Tab');
    const allow = page.getByRole('group', { name: 'Let this app edit rows' });
    await expect(details).toContainText('Waiting for you to allow editing');
    await expect(details.getByLabel('Category')).toHaveValue('Meals');
    await allow.getByRole('button', { name: 'Allow editing' }).click();
    await expect(details).toContainText('Saved', { timeout: 30_000 });
    await page.keyboard.press('Escape');
    // Editing allowed: the card no longer asks for it.
    await expect(syncCard).not.toContainText(
      'Saving a category or note asks you to allow editing first.',
    );

    // Stored on the row itself: after a reload the ledger shows it.
    await page.reload();
    await expect(
      app.getByRole('button', { name: /Fixture lunch/ }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(app.getByRole('table')).toContainText('Meals');

    // The in-app check agrees with the importer: nothing new in the same
    // file, and a changed transaction blocks the file.
    await input.setInputFiles({
      name: 'statement.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940),
    });
    await expect(sheet).toContainText(
      'Nothing new in this file. All 2 transactions were imported before.',
      { timeout: 30_000 },
    );
    await sheet.getByRole('button', { name: 'Close' }).first().click();
    await input.setInputFiles({
      name: 'changed.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940.replace('Fixture lunch', 'Fixture dinner')),
    });
    await expect(sheet).toContainText(
      'This file changes a transaction you already have',
      { timeout: 30_000 },
    );
  });

  test('Money app on a hand-made bank-transaction-v1 table: the card when no import date is recorded', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const terms = (await import(
      '../../../ontology-kit/terms.mjs' as string
    )) as {
      classes: Record<string, { subject: string }>;
      properties: Record<string, { subject: string }>;
    };
    const shared = terms.classes['bank-transaction-v1'].subject;
    const p = terms.properties;
    const main = page.getByRole('main');
    const app = page.frameLocator(APP_FRAME);

    // Money installed; its first open lists the shared class in `renders`,
    // so Add view offers it on any table of that class.
    await installFromCatalog(page);
    await expect(
      app.getByRole('heading', { name: 'Bring in your bank transactions' }),
    ).toBeVisible({ timeout: 60_000 });
    const installed = new URL(page.url()).searchParams.get('subject')!;
    await expect
      .poll(() => rendersOf(page, installed, shared), { timeout: 30_000 })
      .toBe(true);

    // A table the person made, of the shared class, with two rows typed by
    // hand: no statement was ever imported into it.
    const table = await page.evaluate(
      async ({ klass, classtype, name, rows }) => {
        const store = window.store!;
        const made = await store.newResource({
          parent: store.getDrive(),
          isA: ['https://atomicdata.dev/classes/Table'],
          propVals: { [name]: 'Cash book', [classtype]: klass },
        });
        await made.save();

        for (const propVals of rows) {
          const row = await store.newResource({
            parent: made.subject,
            isA: [klass],
            propVals,
          });
          await row.save();
        }

        return made.subject;
      },
      {
        klass: shared,
        classtype: CLASSTYPE,
        name: 'https://atomicdata.dev/properties/name',
        rows: [
          ['Cash from the drawer', '10.00', '2026-01-02'],
          ['Coffee beans', '-7.50', '2026-01-03'],
        ].map(([description, amount, date]) => ({
          'https://atomicdata.dev/properties/name': description,
          [p['bank-description'].subject]: description,
          [p['bank-amount'].subject]: amount,
          [p['bank-account'].subject]: 'CASH',
          [p['bank-currency'].subject]: 'EUR',
          [p['bank-value-date'].subject]: date,
          [p['bank-booking-date'].subject]: date,
        })),
      },
    );
    expect(await rowsOf(page, table)).toHaveLength(2);

    await page.goto(showUrl(page, table));
    await main.getByRole('button', { name: 'Add view' }).click();
    // Add view lists drive apps once it has read the drive's plugin schema
    // and the github.io terms (#177 S1, H1); about 9 s measured.
    await page
      .getByRole('menuitem', { name: 'Bank statements' })
      .first()
      .click({ timeout: 60_000 });

    if (process.env.ATOMIC_EXTERNAL_ROW_WRITES_E2E === '1') {
      await page
        .locator('dialog[open]')
        .getByRole('button', { name: 'Read-only' })
        .click();
    }

    await expect(app.getByRole('button', { name: /Coffee beans/ })).toBeVisible(
      { timeout: 60_000 },
    );
    await expect(
      app.getByRole('button', { name: /Cash from the drawer/ }),
    ).toBeVisible();

    // The card (0.4.2): rows but no import date, so "Not synced yet" over
    // them and a rows line that says the dates are not recorded; read-only,
    // and saving a category or note asks for editing first.
    const syncCard = app.getByRole('region', { name: 'Sync status' });
    await expect(syncCard.locator('[data-key=headline]')).toHaveText(
      /^Not synced yet/,
    );
    await expect(syncCard).toContainText(
      '2 transactions in this table; when they were imported is not recorded',
    );
    await expect(syncCard).toContainText(
      'Read-only: edits here stay in Atomic. There is no bank connection',
    );
    await expect(syncCard).toContainText(
      'Saving a category or note asks you to allow editing first.',
    );

    // The deployed host renders attached views read-only.
    if (process.env.ATOMIC_EXTERNAL_ROW_WRITES_E2E !== '1') return;

    // Importing into it: the check proposes the file's 2 transactions, and
    // Import asks in the host's bar first, since the table is not the
    // app's own. Nothing is written before the person allows it.
    const input = app.locator('input[type="file"]');
    const sheet = app.getByRole('dialog', { name: 'Import statement' });
    await input.setInputFiles({
      name: 'statement.mt940',
      mimeType: 'text/plain',
      buffer: Buffer.from(mt940),
    });
    await expect(sheet.getByRole('tab', { name: 'New 2' })).toBeVisible({
      timeout: 30_000,
    });
    await sheet.getByRole('button', { name: 'Import 2 transactions' }).click();
    // The table's children are its rows of the shared class and its views.
    const transactions = async () =>
      (await rowsOf(page, table)).filter(r =>
        (r['https://atomicdata.dev/properties/isA'] as string[]).includes(
          shared,
        ),
      );
    const allow = page.getByRole('group', { name: 'Let this app edit rows' });
    await expect(allow).toBeVisible({ timeout: 30_000 });
    expect(await transactions()).toHaveLength(2);
    await allow.getByRole('button', { name: 'Allow editing' }).click();
    await expect(sheet).toBeHidden({ timeout: 60_000 });
    await expect(app.getByRole('status').first()).toContainText('Imported 2', {
      timeout: 60_000,
    });

    // On the server: the 2 rows typed by hand and the 2 imported, all of
    // the shared class, the amounts as the exact strings of the file.
    const imported = async () =>
      (await transactions()).filter(
        r => r[p['bank-account'].subject] === 'NL00BUNQ0000000000',
      );
    await expect
      .poll(async () => (await imported()).length, {
        timeout: 30_000,
      })
      .toBe(2);
    expect(await transactions()).toHaveLength(4);
    const rows = await imported();
    expect(rows.map(r => r[p['bank-amount'].subject]).sort()).toEqual([
      '-12.34',
      '20',
    ]);

    // The ledger and the card: the import is dated, the statement's closing
    // balance is in the strip, and editing is no longer asked for.
    await expect(
      app.getByRole('button', { name: /Fixture lunch/ }),
    ).toBeVisible();
    await expect(syncCard).toContainText('Synced just now');
    await expect(syncCard).toContainText('2 imported here at the last sync');
    await expect(syncCard).not.toContainText(
      'Saving a category or note asks you to allow editing first.',
    );
    await expect(app.getByRole('group', { name: /^Accounts/ })).toContainText(
      /€107\.66\s*on /,
      { timeout: 30_000 },
    );
  });
});

/**
 * Installs the Money app the way a person does: Integrations page,
 * experimental plugins shown, Drive apps, Install. The host downloads the
 * catalog's `app-module` (the lane's dev-server serves the committed
 * `apps/money/<version>/ui.js` in place of GitHub Pages) and refuses it
 * unless its bytes match `app-module-integrity`, then opens the new app.
 */
async function installFromCatalog(page: Page) {
  await page.goto(new URL('/app/apps', page.url()).href);
  const experimental = page.getByRole('checkbox', {
    name: 'Show experimental apps',
  });
  await experimental.check();
  // Disabled while the setting is still saving to the private drive.
  await expect(experimental).toBeEnabled({ timeout: 30_000 });
  const entry = page
    .getByRole('region', { name: 'Drive apps' })
    .locator('[data-catalog-app="money"]');
  await expect(entry).toContainText(`Version ${VERSION}`);
  await entry.getByRole('button', { name: 'Install Bank statements' }).click();
  await expect(page.getByRole('main').locator(APP_FRAME)).toBeVisible({
    timeout: 45_000,
  });
}

/** The table of the App on screen: its child that is a Table. */
async function tableOf(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const store = window.store!;
    const subject = new URL(location.href).searchParams.get('subject')!;
    const app = await store.getResource(subject);
    const candidates = Object.values(app.getPropVals()).filter(
      (v): v is string => typeof v === 'string' && v.includes(':'),
    );

    for (const candidate of candidates) {
      const child = await store.getResource(candidate).catch(() => undefined);
      if (!child) continue;
      const classes = child.get('https://atomicdata.dev/properties/isA');

      if (
        Array.isArray(classes) &&
        classes.includes('https://atomicdata.dev/classes/Table')
      )
        return candidate;
    }

    throw new Error('the app has no table');
  });
}

/** The table's row class, read fresh from the server. */
async function classtypeOf(page: Page, table: string): Promise<unknown> {
  return page.evaluate(
    async args =>
      (
        await window.store!.fetchResourceFromServer(args.table, {
          noWebSocket: true,
        })
      ).get(args.classtype),
    { table, classtype: CLASSTYPE },
  );
}

/** Whether the App's `renders` (found by value) lists `klass`. */
async function rendersOf(
  page: Page,
  app: string,
  klass: string,
): Promise<boolean> {
  return page.evaluate(
    async args => {
      const store = window.store!;
      await store.reloadResource(args.app);

      return Object.values(
        (await store.getResource(args.app)).getPropVals(),
      ).some(v => Array.isArray(v) && v.includes(args.klass));
    },
    { app, klass },
  );
}

/**
 * The rows of `table` as the server has them: every property and value, and
 * the row's subject at `@id`.
 */
async function rowsOf(
  page: Page,
  table: string,
): Promise<Record<string, unknown>[]> {
  return page.evaluate(async subject => {
    const store = window.store!;
    const collection = await (
      await store.getResource(subject)
    ).getChildrenCollection(500);
    const rows: Record<string, unknown>[] = [];

    for (const member of await collection.getAllMembers()) {
      const row = await store.fetchResourceFromServer(member, {
        noWebSocket: true,
      });
      rows.push({
        ...Object.fromEntries(Object.entries(row.getPropVals())),
        '@id': member,
      });
    }

    return rows;
  }, table);
}

async function publishBundle(page: Page): Promise<string> {
  await createFromCatalog(page, 'Plugin');
  await expect(
    page
      .getByRole('main')
      .getByRole('heading', { name: 'New plugin', level: 1 }),
  ).toBeVisible({ timeout: 45_000 });
  await page.evaluate(async source => {
    const store = window.store!;
    const subject = new URL(location.href).searchParams.get('subject')!;
    const plugin = await store.getResource(subject);
    const sourceProp = Object.entries(plugin.getPropVals()).find(
      ([, value]) =>
        typeof value === 'string' && value.includes('export function run'),
    )?.[0];
    if (!sourceProp) throw new Error('plugin has no source property');
    await plugin.set(sourceProp, source);
    await plugin.set(
      'https://atomicdata.dev/properties/name',
      'Bank statements',
    );
    await plugin.set(
      'https://atomicdata.dev/properties/description',
      'Import bank transactions from MT940 and camt.053 statement exports.',
    );
    await plugin.save();
  }, bundle);
  await page.getByRole('tab', { name: 'Code', exact: true }).click();
  const publication = page.waitForResponse(
    response =>
      response.url().endsWith('/plugin-release') &&
      response.request().method() === 'POST',
  );
  await page
    .getByRole('button', { name: 'Publish to integration store' })
    .click();
  const published = await publication;
  expect(published.ok(), await published.text()).toBe(true);
  const { id } = (await published.json()) as { id: string };
  await expect(
    page.getByRole('heading', { name: 'Apps', exact: true }),
  ).toBeVisible();

  return id;
}

/**
 * The store card of the release just published. Matched by its
 * content-addressed id, not by name: a lane store kept from an earlier run
 * (or an earlier test in this one) lists more "Bank statements" cards, and
 * publishing the same bundle again lists the same release once more.
 */
function releaseCard(page: Page, id: string) {
  return page
    .locator(`[data-release="${id}"]`)
    .filter({
      has: page.getByRole('heading', { name: 'Bank statements', exact: true }),
    })
    .first();
}

async function choose(page: Page, name: string, text: string) {
  await page
    .getByRole('main')
    .getByLabel('File to import')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
}

async function preview(page: Page) {
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Preview import', exact: true })
    .click();
}

/** A balanced MT940 statement with `count` one-euro credits. */
function manyTransactions(count: number): string {
  const lines = [':20:LIMIT', ':25:NL00BUNQ0000000000', ':28C:1/1'];
  lines.push(':60F:C260901EUR0,00');
  for (let i = 1; i <= count; i++)
    lines.push(`:61:2609020902C1,00NTRFNONREF//LIMIT-${i}`, `:86:Entry ${i}`);
  lines.push(`:62F:C260902EUR${count},00`);

  return `${lines.join('\n')}\n`;
}

function showUrl(page: Page, subject: string): string {
  return `${new URL(page.url()).origin}/app/show?subject=${encodeURIComponent(subject)}`;
}

/** The imported row carrying `name`, from the table the workspace link opened. */
async function rowNamed(page: Page, name: string): Promise<string> {
  const table = new URL(page.url()).searchParams.get('subject')!;
  let found = '';
  // The search index can trail the commits by a moment.
  await expect
    .poll(
      async () => {
        found = await page.evaluate(
          async args => {
            const store = window.store!;

            for (const hit of await store.search(args.name, {
              parents: args.table,
            })) {
              const row = await store.getResource(hit);
              if (
                row.get('https://atomicdata.dev/properties/name') === args.name
              )
                return hit;
            }

            return '';
          },
          { table, name },
        );

        return found;
      },
      { timeout: 30_000 },
    )
    .not.toBe('');

  return found;
}

async function valueOf(
  page: Page,
  subject: string,
  property: string,
): Promise<unknown> {
  return page.evaluate(
    async args => {
      await window.store!.reloadResource(args.subject);

      return (await window.store!.getResource(args.subject)).get(args.property);
    },
    { subject, property },
  );
}
