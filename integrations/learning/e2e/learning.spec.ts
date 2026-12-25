// @wc-ignore-file
/**
 * The Atomic Education drive app (`learning`), end to end in a real host:
 * installed from the Catalog section (the lane's dev-server
 * serving the committed `apps/learning/<version>/ui.js` in place of GitHub
 * Pages), it runs in its null-origin iframe, turns its own table into a
 * table of skills, loads two courses, and writes a mastery row that
 * survives a reload. The app is built in its own repository; its unit tests
 * are there.
 *
 * The rows use the terms of https://atomicdata.dev/education/v1, which the
 * server and browser fetch themselves, so this spec needs network access to
 * atomicdata.dev and first checks the terms are online. Run it the way CI does:
 *   node integrations/tooling/run-lane.mjs learning --tier e2e
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { before } from '../../../browser/e2e/tests/test-utils';
import { appVersion } from '../../tooling/apps.mjs';

const APP_FRAME = 'iframe[title="App"]';
const VERSION = appVersion('learning');

const DRIVING = 'Rijbewijs B (auto)';
const MUSIC = 'Muziektheorie';

test.beforeAll(async () => {
  const file = new URL(
    '../../../ontology/education/v1/education.json',
    import.meta.url,
  );
  const terms = JSON.parse(readFileSync(file, 'utf8')) as { '@id': string }[];
  const missing = (
    await Promise.all(
      terms.map(async ({ '@id': subject }) => {
        const response = await fetch(subject, {
          headers: { Accept: 'application/ad+json' },
        });

        return response.ok ? [] : [`${subject}: HTTP ${response.status}`];
      }),
    )
  ).flat();

  if (missing.length)
    throw new Error(
      `Terms the app needs are not online (see overlays/scripts/syncables-publish):\n${missing.join('\n')}`,
    );
});

async function installFromCatalog(page: Page) {
  await page.goto(new URL('/app/apps', page.url()).href);
  const experimental = page.getByRole('checkbox', {
    name: 'Show experimental apps',
  });
  await experimental.check();
  await expect(experimental).toBeEnabled({ timeout: 30_000 });
  const entry = page.locator('[data-catalog-app="learning"]');
  await expect(entry).toContainText(`Version ${VERSION}`);
  await entry.getByRole('button', { name: 'Install Atomic Education' }).click();
  await expect(page.getByRole('main').locator(APP_FRAME)).toBeVisible({
    timeout: 45_000,
  });
}

test.describe('learning drive app', () => {
  test.beforeEach(before);

  test('follows two courses, passes a test and keeps the progress across a reload', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await installFromCatalog(page);
    const app = page.frameLocator(APP_FRAME);
    const button = (name: string | RegExp) => app.getByRole('button', { name });
    const heading = (name: string) =>
      app.getByRole('heading', { name, exact: true });

    // An empty table: the first thing to do is choose a course.
    await expect(heading('What do you want to learn?')).toBeVisible({
      timeout: 45_000,
    });
    await button(DRIVING).click();
    await expect(heading(DRIVING)).toBeVisible({ timeout: 120_000 });
    await expect(app.getByText('0 of 41 done')).toBeVisible();
    // Every chapter's skills, the folded ones too.
    await expect(app.locator('.lb-row')).toHaveCount(41);

    // A lesson: short pages, then the test.
    await button('Begin').click();
    await expect(heading('Van eerste les tot rijbewijs')).toBeVisible();
    await button('Next').click();
    await expect(heading('Van eerste les tot rijbewijs')).toHaveCount(0);
    await button('Previous').click();

    // That first lesson is information only; a theory lesson has questions.
    await button('Course').click();
    await button(/^Verkeersbegrippen/).click();
    await button('Know this already? Take the test').click();
    await expect(app.getByText('Question 1 of 5')).toBeVisible();
    // The questions are drawn at random, so only that one is judged.
    await app
      .getByRole('group', { name: 'Choose an answer' })
      .getByRole('button')
      .first()
      .click();
    await expect(app.getByText(/^(Correct!|Not right\.)/)).toBeVisible();
    await button('Next question').click();
    await expect(app.getByText('Question 2 of 5')).toBeVisible();

    // A second course in the same table.
    await button('Course').click();
    await button('My courses').click();
    await expect(heading('My courses')).toBeVisible();
    await button(MUSIC).click();
    await expect(heading(MUSIC)).toBeVisible({ timeout: 120_000 });
    await expect(app.getByText('0 of 27 done')).toBeVisible();

    // Its tests are example questions you judge yourself, always the same.
    await button('Begin').click();
    await expect(heading('Puls, maat en ritme')).toBeVisible();
    await button('Know this already? Take the test').click();

    for (const n of [1, 2, 3]) {
      await expect(app.getByText(`Question ${n} of 3`)).toBeVisible();
      await button('Show answer').click();
      await button('I had it right').click();
    }

    await expect(heading('Passed!')).toBeVisible();
    await expect(app.getByText('3 of 3 right')).toBeVisible();
    await button('Course').click();
    await expect(app.getByText('1 of 27 done')).toBeVisible();

    // The course is on screen before it is saved.
    await expect(app.locator('.lb-saving')).toBeEmpty({ timeout: 120_000 });
    await page.reload();
    await expect(heading('My courses')).toBeVisible({ timeout: 45_000 });
    await expect(app.getByText('1 of 27 done')).toBeVisible();
    await expect(app.getByText('0 of 41 done')).toBeVisible();
    await expect(heading('What you can do')).toBeVisible();
  });
});
