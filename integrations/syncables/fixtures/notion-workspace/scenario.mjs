// @wc-ignore-file
/**
 * A whole Notion workspace for the mock integration proxy: the "complete"
 * catalog document (`app/src/fixtures/notion-complete-catalog.json`) in front
 * of the same in-memory Notion the unit tests use (`fakeNotion.ts`), so the
 * background sync can be run against a real atomic-server.
 *
 * Not in the shared registry (`localthought/fixtures/index.mjs`): its
 * platform id is `notion`, which the registry gives to the three-page
 * fixture of the other lanes. `e2e/background-sync.e2e.mjs` puts it there
 * for its own mock proxy only. Loading it needs Node's type stripping
 * (22.18 or newer), because the fake is TypeScript.
 */
import { readFileSync } from 'node:fs';
import { fakeNotion, richText } from '../../app/src/notion/fakeNotion.ts';

const document = JSON.parse(
  readFileSync(
    new URL(
      '../../app/src/fixtures/notion-complete-catalog.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

/** A data source with `count` pages, each with a body, linked to `related`. */
export function addDatabase(notion, id, title, count, related) {
  notion.addDataSource(id, title, {
    Name: { id: 'title', type: 'title', title: {} },
    Points: { id: `${id}-num`, type: 'number', number: { format: 'number' } },
    Done: { id: `${id}-done`, type: 'checkbox', checkbox: {} },
    ...(related
      ? {
          Project: {
            id: `${id}-rel`,
            type: 'relation',
            relation: { data_source_id: related.id },
          },
        }
      : {}),
  });

  for (let n = 0; n < count; n++)
    notion.addPage(
      `${id}-page-${n}`,
      { type: 'data_source_id', data_source_id: id },
      {
        Name: {
          id: 'title',
          type: 'title',
          title: richText(`${title} ${n + 1}`),
        },
        Points: { id: `${id}-num`, type: 'number', number: n % 13 },
        Done: { id: `${id}-done`, type: 'checkbox', checkbox: n % 3 === 0 },
        ...(related
          ? {
              Project: {
                id: `${id}-rel`,
                type: 'relation',
                relation: [{ id: `${related.id}-page-${n % related.count}` }],
                has_more: false,
              },
            }
          : {}),
      },
      `## ${title} ${n + 1}\n\nNotes for item ${n + 1} of ${title}.\n\n- first point\n- second point\n`,
    );
}

function seed(notion) {
  notion.users.push({
    object: 'user',
    id: 'user-ann',
    type: 'person',
    name: 'Ann Example',
    person: { email: 'ann@example.com' },
  });
  addDatabase(notion, 'ds-projects', 'Projects', 4);
  addDatabase(notion, 'ds-tasks', 'Tasks', 12, { id: 'ds-projects', count: 4 });
  notion.addPage(
    'page-handbook',
    { type: 'workspace', workspace: true },
    { title: { id: 'title', type: 'title', title: richText('Handbook') } },
    '# Handbook\n\nHow we work.\n\n## Meetings\n\nShort, and with notes.\n',
  );
}

export default {
  title: 'Notion',
  document,
  jsonBody: true,
  create() {
    // Real time: the sync asks for what changed since its last run.
    const notion = fakeNotion({ now: Date.now });
    seed(notion);

    return {
      /** The fake itself, for a test in the same process. */
      notion,
      request(method, url, body) {
        const answer = notion.request({
          method,
          path: url.pathname.replace(/^\/proxy\/[^/]+/, ''),
          query: Object.fromEntries(url.searchParams),
          ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
        });

        return {
          status: answer.status,
          body: answer.body,
          headers: answer.headers,
        };
      },
    };
  },
  drivers: [],
};
