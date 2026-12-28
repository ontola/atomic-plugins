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

/** A data source whose pages name other servers, each in another way. */
export function addLinksDatabase(notion) {
  const there = 'https://pictures.example';
  const text = (content, url) => ({
    type: 'text',
    text: { content, link: url ? { url } : null },
    plain_text: content,
    annotations: {},
    href: url ?? null,
  });
  const external = name => ({
    name,
    type: 'external',
    external: { url: `${there}/${name}` },
  });
  notion.addDataSource('ds-links', 'Links', {
    Name: { id: 'title', type: 'title', title: {} },
    Note: { id: 'links-note', type: 'rich_text', rich_text: {} },
    Site: { id: 'links-site', type: 'url', url: {} },
    Attachments: { id: 'links-files', type: 'files', files: {} },
    Owner: { id: 'links-owner', type: 'people', people: {} },
  });

  const add = (name, { note = [], site = null, files = [], ...page }, body) =>
    Object.assign(
      notion.addPage(
        `links-${name.toLowerCase()}`,
        { type: 'data_source_id', data_source_id: 'ds-links' },
        {
          Name: { id: 'title', type: 'title', title: richText(name) },
          Note: { id: 'links-note', type: 'rich_text', rich_text: note },
          Site: { id: 'links-site', type: 'url', url: site },
          Attachments: { id: 'links-files', type: 'files', files },
          Owner: {
            id: 'links-owner',
            type: 'people',
            people: [
              {
                object: 'user',
                id: 'user-bo',
                type: 'person',
                name: 'Bo Example',
                avatar_url: `${there}/bo.png`,
              },
            ],
            has_more: false,
          },
        },
        body ?? `Notes for ${name}.\n`,
      ),
      page,
    );

  add('Exclamation', {
    note: [text('Read this!'), text('the site', 'https://example.com/a')],
  });
  add('Tag', { note: [text(`Use <img src="${there}/a.png"> here`)] });
  add('Address', {
    note: [text('See '), text('the site', 'https://example.com/b')],
    site: 'https://example.com/c',
    icon: external('icon.png'),
    cover: external('cover.png'),
  });
  add('File', { files: [external('brief.pdf')] });
  add(
    'Body',
    {},
    `Before.\n\n<callout icon="💡">\n\tMind ![this](${there}/b.png)\n</callout>\n\n![Hosted](https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/none/none.png?X-Amz-Signature=none)\n\n[A link](https://example.com/d)\n`,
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
