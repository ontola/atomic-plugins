# Syncables plugin

Connects a service of the integration proxy: add accounts, and sync their
collections into Atomic tables. It is a packaged, view-only plugin
(ontola/atomic-server#2982): a zip with `plugin.json` and one ES module,
`ui.js`, and no `plugin.wasm`. One Release serves every Installation; the
host runs `ui.js` in a null-origin frame with `view({ root, store })` as its
entry point, and every provider call goes through the host's `store.proxy`,
as the Installation's own agent.

Decided by Michiel (16 Dec 2026): a packaged plugin rather than a drive app,
because every drive app install stores its own full copy of the code.

## How it is installed and opened

Michiel's design of 17 Dec 2026 (ontola/atomic-server#2972, comment
7807767083), and the shared contract of 20 Dec 2026:

1. Apps, Services lists the proxy's services (`/catalog/apps`). Its Connect
   button finds the catalog entry with `service-class` (this one, which
   is `listed: false`: nobody installs it by hand), installs it or reuses the
   drive's Installation, creates a **Platform** in the drive root
   (`isA` `https://atomicdata.dev/syncables/v1/classes/platform`, `name` the
   service's name, `shortname` the proxy's service id) and adds the
   Installation's agent to its `write` (ontola/atomic-server#3074). Core never names Syncables.
2. `plugin.json`'s `viewClasses` (ontola/atomic-server#3019) make this
   plugin the default page of a Platform and a **Principal**
   (`store.getData()` is then `{ resource }`). There is no other entry point:
   the plugin has no page of its own.
3. The Platform page lists its accounts and has **Add account**: the proxy's
   connect flow (`store.proxy.connect`), then a Principal under the Platform,
   with a **Collection** table under it for each resource type the catalog
   document lists, and a saved filter for each collection without
   parameters.
4. The Principal page lists its Collections and saves new filters, which can
   create further Collections.
5. A Collection is a Table (`isA` Table and `.../classes/collection`), so it
   keeps the host's own table page. Its **Sync** tab is a View whose
   `view-kind` is the Installation (ontola/atomic-server#2974), where this
   plugin shows the saved filter's sync controls (`{ table, view }`).

Everything under the Platform is written by the Installation's agent, which
step 1 gave `write` on the Platform.

## Notion

For Notion the account's page syncs the whole workspace, both ways, instead
of one saved filter per collection (`app/src/notion/`).
It applies when the proxy's catalog document describes page properties
against their data source:
`overlays/catalog/2026-12-22-storage-metadata-notion-complete.json`. On an
older catalog the account keeps the generic collection tables.

What a run does (`syncNotionWorkspace`, which takes a store and a context and
renders nothing):

1. **People**: `GET /users` into a People table. Someone a page names who is
   not listed (a bot, or a connection without the user capability) still gets
   a row.
2. **Each data source is its own table**, with a Class and one Property per
   column. A Property is keyed by the column's stable id, so a rename in
   Notion renames the column and keeps its cells. Select, status and
   multi-select are the host's select columns, one Tag per option. The
   Syncables reader (`readSelection`, Runtime Schemas) gives every value by
   column id; `notion/lens.ts` turns Notion's shapes into Atomic values:

   | Notion                                          | Atomic                                                                 |
   | ----------------------------------------------- | ---------------------------------------------------------------------- |
   | title                                           | the row's `name`                                                       |
   | rich text                                       | Markdown                                                               |
   | number, checkbox, url, email, phone             | float, boolean, string                                                 |
   | date                                            | timestamp, and a second "(end)" column once a range occurs             |
   | created time, last edited time                  | timestamp (read-only)                                                  |
   | select, status, multi-select                    | Tags of a select column                                                |
   | people, created by, last edited by              | rows of the People table                                               |
   | relation                                        | rows of the related data source's table, linked after every row exists |
   | files                                           | Files copied into Atomic under the row                                 |
   | formula, rollup, unique id, verification, place | the text Notion shows (read-only)                                      |
   | button                                          | no column                                                              |

3. **Edits made in Atomic go to Notion first.** A changed cell is sent as
   `PATCH /pages/{id}` (keyed by column id), a row added to a table as
   `POST /pages`, a changed body as `PATCH /pages/{id}/markdown`
   (`replace_content`, never `allow_deleting_content`). Each write follows a
   fresh read of the page (the catalog's `readVerify` write precondition).
   Per cell, three values are compared: what the row holds, what the last
   sync left there, and what Notion holds.

   | Changed in           | Result                                       |
   | -------------------- | -------------------------------------------- |
   | Atomic only          | sent; it stays in Atomic until Notion has it |
   | Notion only          | Notion's value                               |
   | both, the same value | nothing to do                                |
   | both, different      | Notion's value, listed as a conflict         |
   | Atomic, not writable | Notion's value, with a note on the page      |

   Not writable are the read-only columns, and a cell or title that holds
   more in Notion than Atomic shows (a mention, a link in a title, a related
   page that is not shared). A link to a row that is new too is sent once
   both have a page, in the same run.

   A new row gets a marker before its page is asked for. When Notion's answer
   is lost, the next run looks for the page (made since then by this
   connection's bot, with the same title, no row yet) and links the row to it. It asks again only when there
   is none after two minutes, and with more than one candidate it links none
   and says so.

   A body is replaced only when Notion's Markdown, read just before, is what
   the last sync read; else it is a conflict and Notion's is kept. It is
   never replaced when its Markdown held blocks that could not be read
   (`<unknown>`), files Notion hosts, or content Atomic holds differently
   from what Notion sent (a callout, a toggle, an HTML table).

4. **Pages outside data sources** become documents in a Pages folder, each
   under its parent page (or under the row it sits in).
5. **Content**: a page's Markdown (`GET /pages/{id}/markdown`, v2) is the
   row's document body. Blocks Notion left out of a long page are fetched,
   one that cannot be read becomes a link to Notion, and Notion-hosted images
   and files are copied into Atomic (their links expire after about an hour).
   Content is fetched again when `last_edited_time` changed, and once more
   when it was read within two minutes of that time, which Notion rounds to
   the minute. Atomic
   takes plain Markdown, so `notion/markdown.ts` first turns Notion's own
   tags into it (`fromNotion`): a callout becomes a note (`> [!NOTE]`), an
   HTML table a pipe table, a tag that points somewhere a link, and any
   other element (`<toggle>`, `<columns>`) its content. A note written in
   Atomic goes to Notion as a callout (`toNotion`). The body is written
   with the version it was read at (`documents.read`, `ifVersion`): when
   someone typed in the page meanwhile, their text stays, the page lists
   it, and the next run handles the page as one edited in Atomic.

After the first run a sync asks each data source for the pages edited since
the last one; once a day, or with **Full sync**, it reads everything and
removes the rows whose pages are in Notion's trash. A page that is merely no
longer shared (404) stays. When a page could not be saved or checked, the
next run reads from the same moment again. Requests are 350 ms apart, and a 429 waits for its
`Retry-After`.

**One run of an account at a time.** A run holds a lease in the account's
status (`app/src/lease.ts`): who holds it, and until when. It lasts 90
seconds, is renewed about every 30, and is given back at the end, so a closed
tab blocks nobody for long. Every page and every
background slice has a lease of its own, so two servers with the same drive
do not run at once either. After a slice that was killed, the next one waits
until its lease ends. A run that finds another's lease does not start,
and one that loses its own stops; the page says that another page is syncing
and shows the result when it is there. On a host with background runs the page
also claims the account there, for the same time.

It needs three host capabilities, each feature-detected:
`store.documents.getMarkdown` / `setMarkdown` (content),
`store.files.importFromUrl` (files and images) and `resource.destroy()`
(removals). Without one, the rest syncs and the page says what was left out.
`store.documents.read` is optional: without it a body is written without a
version check. A host call that fails with the code `rate-limited` (the
run's write or import budget is spent) stops the run where it is, as a
deadline does; it is not reported as a failure and the next run goes on.

Not done: deletes in Notion, new pages outside a data source, comments,
views, changes to a data source's columns from Atomic, a relation with more
than 25 pages (read, never written back), and rich text Markdown cannot hold
(colours, mentions, equations: read as text, never written back). A cell
Notion changes between the read just before a write and the write itself is
overwritten: Notion has no conditional write.

## Terms

All under `https://atomicdata.dev/syncables/v1`, and generated by the #776
generator in `overlays/scripts/syncables-schema/`:

- the provider row classes and their `atomic:prop:` Properties, derived from
  the catalog document. The frame derives them with the generator's own
  `ontology-kit/syncables-derive.mjs`, so its ids cannot drift from `ontology/syncables/v1/<platform>/`;
- the core terms (`classes/platform`, `classes/principal`,
  `classes/collection` and the `syncable-*`
  metadata the frame keeps), defined once in `ontology-kit/syncables-core.mjs` and published under
  `ontology/syncables/v1/core/`, `classes/` and `properties/`, indexed by
  `core/index.json`. `index.json` is published and immutable, so they are not
  in it.

atomic-server serves them from atomicdata.dev once its
`server/vocabularies/syncables-v1.json` is refreshed (its
`scripts/refresh-syncables-vocabulary.mjs` must also read
`core/index.json`).

## Background sync (Notion)

On a host with background runs (ontola/atomic-server#3113) the account's page
has **Keep in sync in the background**. Ticking it asks the host, which shows
its own confirmation: what runs, that it runs on the drive's server as you,
how often, and a separate, unticked choice for changing things in Notion while
you are away. After that the server runs the sync with nobody's tab open:

- **The same code.** `ui.js` also exports `run(ctx)` (`app/src/background.ts`):
  it prepares the context from the account and the proxy's catalog document,
  without a DOM, and calls the same `syncNotionWorkspace`. `plugin.json`
  declares it (`background`: every 300 seconds, and why it writes). A host
  that does not know the field ignores it (checked against the pinned
  atomic-server: its `plugin.json` reader skips unknown fields).
- **What a read is** is not for this package to say. Notion's search and data
  source query are a `POST`; the catalog marks them as reads (`listMethod:
POST` on the collection), and for a run without the write choice the server
  marks every request `x-atomic-read-only`, which the proxy holds to the
  reads its catalog declares.
- **Slices.** The host gives each call a deadline (`ctx.deadline`, about 50
  seconds). The sync stops between two pages 5 seconds before it and returns
  `continue: true`; the next call goes on. A table's `since` marker only moves
  when all its pages were applied, so a slice that is cut off, or killed with
  the server, is read again. Content still to fetch and relations still to
  link are kept in each row's state, so they survive too. A full run that is
  cut stays a full run, without reading finished tables in full again.
- **A table larger than a slice.** A table's listing is read one page of
  100 at a time, oldest first, and each page is applied before the next is
  asked for. Where it is (Notion's cursor, and how far into that page) is
  saved in the table's state, so the next slice goes on there. Rows are
  removed only after a listing that started without a marker reached its
  end, and only when the rows are still the ones it began with; a cursor
  Notion no longer accepts starts the listing again.
- **Content that failed** (a page Notion could not serve) is tried again by
  the ordinary runs, after 15 minutes and then at doubling intervals up to a
  day; a full run tries at once.
- **Files.** A background run downloads only from the hosts `plugin.json`
  names in `background.importHosts`: the one where Notion keeps uploads. A
  file elsewhere (a link in a files column) is copied when someone syncs from
  the page. A page whose file could not be copied keeps Notion's link and is
  tried again like content that failed; a files column at the next full run.
  An atomic-server that has background runs but not this field (0.42.3 to
  0.42.6) refuses the package, so 0.3.1 must not be published before a server
  that knows it is released.
- **Edits made in Atomic** are sent by a background run only when the
  person ticked the second choice. Without it the run reads, keeps the edits
  and says how many wait; they go out when someone syncs from the page. Looking for edits is part of a table's
  work and is kept across slices too (which row it reached), so a run that
  goes on after a deadline still sends them.
- **Sync now** and Full sync ask the server to run when it may change things
  in Notion. Otherwise the page runs the sync itself, so that edits are sent.
  Every slice takes the account's lease as the same owner, so a slice goes on
  after one that was killed.
- **State.** The page shows the last background sync, the next one, and an
  error or the reason it is waiting (for instance a new version of the
  package, which needs turning on again).

Only for a whole workspace: a generic collection's Sync tab still runs in its
frame while it is open. Its engine keeps run state in the frame, and moving
that to the runner was more than a small change.

`e2e/background-sync.e2e.mjs` runs all of this against a real atomic-server
and the mock proxy with a Notion workspace behind it
(`fixtures/notion-workspace`): install, connect, turn it on in the browser,
then with the browser closed a new database, a change in Notion, an edit in
Atomic, a server kill in the middle of 500 pages, and turning it off.

`E2E_PROXY=real` runs the same against the integration proxy's own code
with PostgreSQL (`TEST_DATABASE_URL`) and the checked-in catalog
`2026-12-22-storage-metadata-notion-complete.json`, with the fake Notion as
an HTTP server: the consent page, the OAuth code exchange, the stored key
grant, signed requests, and the same grant after the proxy has restarted.
The released binary cannot do this by design (catalog sources and upstreams
are HTTPS on public hosts), so the run uses the proxy's test build
(`integration-proxy/src/local_harness.rs`), which reads the catalog from
`overlays/` and sends upstream requests to the fake. Not covered there: TLS
to Notion, Notion's real OAuth pages, and the published overlay URLs.

Still open: the list of loose pages (`/search`) is read whole in each run,
so a workspace with many thousands of pages outside databases can need more
than one slice for it.

## Not yet

- **Notion, live.** The workspace sync is tested against a fake Notion and a
  fake host store only. Not verified: a real workspace, a deployed proxy,
  and the host's `store.documents` and `store.files`, which are being added
  to atomic-server. The proxy must be newer than 0.4.3: up to that release it
  refused every Notion request with a body (its catalog document declares
  request bodies by reference), so no Notion read passed it at all.
- **Host write scope.** At atomic-server develop `43029e1`, `hostStore.ts`
  refuses a frame's `create` and `save` outside the Installation's own
  subtree (`isWithinApp`), before `/app-write` sees the grant on the
  Platform. Until the host also accepts a resource whose `write` names the
  Installation's agent (as the packaged `ViewPolicy` does), Add account fails
  with "This app may only write its own data".
- **Flat adoption** and live invalidation of a resolved filter (the module
  re-reads the filter before each write instead).
- **Table UI** from #2865 (collection view, filter bar, record actions).
- **E2E in CI.** `e2e/background-sync.e2e.mjs` needs an atomic-server with
  background runs, which the pin (`.atomic-server-ref`) does not have yet, so
  the lane still has `typecheck` and `unit` only. Not verified against a live
  account or a deployed proxy.

## Moved from atomic-server

This code used to be the built-in Syncables app in atomic-server
(ontola/atomic-server#2865, `browser/data-browser/src/chunks/PluginRuns`):

| File                                                                                                                      | Was                                                         |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `app/src/builtinSyncApp.ts`                                                                                               | `PluginRuns/builtinSyncApp.ts`, the frame module            |
| `app/src/builtinSyncIdentity.ts`, `builtinSyncFlatState.ts`, `builtinSyncReferenceIdentity.ts`, `syncablePageProgress.ts` | the same names in `PluginRuns/`                             |
| `app/src/syncableSource.ts`                                                                                               | `PluginRuns/syncableSource.ts`                              |
| `app/src/sourceKey.ts`, `parseSourceKey.ts`                                                                               | `helpers/syncableMetadata/`                                 |
| `app/src/hostTypes.ts`                                                                                                    | type declarations the module imported from the data browser |
| `app/src/util.ts`                                                                                                         | `isPlainObject` (`@tomic/lib`) and `isHttpsOrLoopback`      |

`app/src/context.ts` prepares the module's context in the frame (Platform,
Principal and collection pages) from `store.getData()`, the resource, the
proxy's catalog document (`store.proxy.document`, ontola/atomic-server#2955)
and the published terms. `app/src/main.ts` is the entry point.

## Commands

```sh
node integrations/tooling/link-atomic-server.mjs   # once per pin, see AGENTS.md
cd integrations/syncables/app && pnpm install --frozen-lockfile
node integrations/tooling/run-lane.mjs syncables   # typecheck + unit
node integrations/syncables/app/package.mjs         # dist/syncables.zip, plugin.json + ui.js
node integrations/tooling/packages.mjs write syncables  # packages/syncables/<version>/syncables.zip + catalog pin
```

`packages/syncables/0.1.0/syncables.zip` was 262,902 bytes on 20 Dec 2026.
`packages/syncables/0.3.0/syncables.zip` (with the Notion workspace sync, and
syncables bundled from source) was 323,365 bytes on 23 Dec 2026.
`packages/syncables/0.3.1/syncables.zip` was 323,941 bytes on 27 Dec 2026.
