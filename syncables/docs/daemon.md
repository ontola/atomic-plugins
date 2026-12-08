# SyncD: standalone Syncables Daemon

**SyncD** is Michiel's shorthand for the standalone **Syncables Daemon**.
It runs through the existing `syncables daemon` command in the `syncables`
npm package; the shorthand does not rename the executable or library.

For an illustrated overview of the whole stack, including OpenAPI extensions,
worked GitHub/Keep examples and what a page proves, start with
[How Syncables turns APIs into a local copy](how-it-works.md).

The source implementation adds a standalone daemon to the existing
`syncables` executable. It stores original API response text and lossless,
content-addressed nested JSON nodes in a separate local PostgreSQL database.
Successful syncs also maintain normal working folders per collection, without requiring Git.
The [JSON graph format and fixed vectors](json-graph-v1.md) define its persisted
node encoding. Its local data copy, bundled schemas, immutable revisions and named heads
live in PostgreSQL. Git is an optional import/export format. [Versioned Atomic Data](../../docs/design/versioned-atomic-data.md)
defines the experiment and commit/tag resolution contract.

The intended external interfaces are **Git, Braid and AtomicSync**, all backed
by the same PostgreSQL data/history. Current source implements Git import/export
and an authenticated [read-only Braid listener](braid.md). A Git network server
and AtomicSync peer are separate work. See the
[three-interface design](daemon-design.md#syncd-interfaces-git-braid-and-atomicsync)
for their roles and the implemented read-only Braid milestone.

This implementation is experimental. It reuses #567's CLI/archive work without
changing that draft branch. Device authorization uses the deployed
[integration-proxy contract](../../integration-proxy/DEVICE_AUTH.md). Owner
signing stays in the existing laptop bridge; the daemon receives device tokens.
The October 16 live GitHub read verified that protocol. The new daemon and
macOS Keychain adapter still need a laptop run against the deployed issuer.

Explicit, opt-in provider creates, edits and deletes are documented in
[Provider writes and recovery](daemon-writes.md). Polling and snapshot folders
remain read-only observations.

## From a fetch to stored data

![Original response text and extracted records are linked through shared nested JSON nodes.](images/response-and-json.svg)

The current pipeline is:

1. Pin the configured OpenAPI/profile bytes for this process. Scope the read to
   the verified owner, provider connection, collection, bindings, query and
   document hash. Open an archive run and follow the declared paging strategy.
2. Record each request attempt and response in PostgreSQL. `payloads` stores
   the original response text by SHA-256 (compressed when useful). These bytes
   support exact recorded-response replay; whitespace and number spelling are
   retained. Request history is separate from the accepted collection state.
3. Index valid JSON into `json_nodes`: nested objects and arrays have hashed
   canonical nodes; numbers retain their original lexemes. `json_responses`
   links an attempt to its root, or records why indexing failed. Deduplication
   uses `(owner, hash)`, rather than a separate object store per collection.
   Raw text and the structured graph serve different purposes; the original
   text is deliberately retained alongside the graph.
4. Select collection items from that graph and wrap each in JSON-AD with its
   stable source identity, source ID, original JSON and API-specific class.
   Snapshot graphs reuse the original nested item nodes in `json_nodes`.
   Bundle Class/property schema resources with the items. Unknown response
   fields and large numbers are retained; this does not imply full OpenAPI
   schema conformance checking.
5. Only after the entire bounded read succeeds, publish a PostgreSQL revision:
   `snapshot_revisions` records parents, context, messages and author metadata;
   `snapshot_members` indexes subject-to-object roots for that revision;
   `snapshot_refs` advances the head by compare-and-swap. State, bundled schemas
   and a terminal incremental checkpoint are published together. Full reads
   replace collection membership; incremental reads retain unchanged members
   and apply declared changes/tombstones. Previous revisions retain earlier
   values, schemas and membership, including disappearance/reappearance.
6. Materialize the accepted head into the ordinary `workspace/` folder.
   Filesystem failure cannot roll back an already saved PostgreSQL revision;
   `checkout` retries publication locally. Git is generated only by an explicit
   `export git` command and is not used to publish subsequent fetches.

An incomplete read or failed head comparison leaves the previous head visible.
Its recorded HTTP attempts can still exist: finishing an archive run and
publishing a collection revision are separate transactions. A response log alone
therefore does not prove that a new collection state was accepted. The scheduler
row and working folder are derived status/views; snapshot refs are authoritative.
There is no automatic schema migration when document bytes change, no global
provider deletion inferred from missing collection membership, and no automatic
publication of these local records into an Atomic drive yet. See the
[one-way Atomic mirror plan](daemon-design.md#one-way-atomic-drive-mirror-next-milestone).

For a worked example of values, bundled schemas, membership and commit messages
over three revisions, see [snapshot history](how-it-works.md#values-schemas-membership-and-messages-have-history).
For the distinction between returned items and contract-derived range/property
coverage, see [what a page proves](how-it-works.md#what-a-page-proves-items-ranges-and-properties).

## Build and try invented data

Requirements: Node 22.11+ and a separate
local PostgreSQL database (tested with PostgreSQL 17). Nothing installs a
background service or changes Heroku configuration. Git 2.29+ with SHA-256
repositories is required only for importing old histories or exporting to Git.

On a Mac using Homebrew, install/start PostgreSQL and add its tools to the
current terminal's path first. This supplies `createdb` if your shell cannot
find it:

```sh
brew install postgresql@17
brew services start postgresql@17
export PATH="$(brew --prefix postgresql@17)/bin:$PATH"
```

```sh
git clone --branch main \
  https://github.com/ontola/atomic-plugins.git atomic-plugins-daemon
cd atomic-plugins-daemon/syncables
npm ci
npm run build:release
createdb syncables_local
export SYNCABLES_DATABASE_URL='postgresql://localhost/syncables_local'
npm run cli:mock
```

If local PostgreSQL requires authentication, supply the connection URL through
your environment/secret manager. It is restricted to loopback or local sockets.
Keep the database separate from integration-proxy and your Atomic server.
In a second terminal in the same package, set that database environment variable
and run:

```sh
node build/src/cli/main.js sync --config examples/daemon/config.demo.json --interactive
```

Open the printed mock approval URL and enter the displayed code. This grants
access only to invented data. The command prints a PostgreSQL snapshot revision and record
count. `--interactive` keeps tokens in memory and works without macOS Keychain.
It requires a fresh explicit approval for every foreground process.

```sh
node build/src/cli/main.js browse --config examples/daemon/config.demo.json
node build/src/cli/main.js browse github-issues --config examples/daemon/config.demo.json
node build/src/cli/main.js browse github-issues/example/tasks --config examples/daemon/config.demo.json
node build/src/cli/main.js browse github-issues/example/tasks/1 --config examples/daemon/config.demo.json
node build/src/cli/main.js history 1 --collection github-issues/example/tasks --config examples/daemon/config.demo.json
```

Keep the configured `local-data.git` directory and PostgreSQL data private and
outside your source checkout for real use. The demo directory is gitignored.
There is no automatic pruning of response logs, inbox deliveries, JSON objects or revision history.

## Configure real collections

The implementation from PR #675 is now on `main`. If you cloned its earlier
feature branch, update the source before trying real providers. From the
repository root:

```sh
git switch main
git pull --ff-only
cd syncables
npm ci
npm run build:release
```

### Prepare the configuration and full contract

The demo config is `examples/daemon/config.demo.json`, and its OpenAPI
document is generated from the complete pinned upstream GitHub OAD. Run
`node examples/daemon/prepare-github-issues.mjs` once before using the demo; it
retains every upstream path and schema and adds the collection/pagination
annotations from `github-issues.annotations.json`. The generated document is
ignored by Git because it is large and reproducible. Read-only selection is
enforced by the daemon, rather than by removing operations or schemas.

Use a directory outside the source checkout for real data, for example
`$HOME/.local/share/syncables-live`. Run these commands from the checkout's
`syncables/` directory, the directory containing its `package.json`:

```sh
mkdir -p "$HOME/.local/share/syncables-live"
chmod 700 "$HOME/.local/share/syncables-live"
cp -n examples/daemon/config.demo.json "$HOME/.local/share/syncables-live/config.json"
node examples/daemon/prepare-github-issues.mjs "$HOME/.local/share/syncables-live/generated/github-issues.json"
chmod 600 "$HOME/.local/share/syncables-live/"*.json
```

`cp -n` preserves any copies you have already edited. Keep both files together.
The config's `"document": "./generated/github-issues.json"` resolves relative to the config
file, as does `"dataDirectory": "./local-data.git"`. The resulting layout is:

```text
~/.local/share/syncables-live/
  config.json             your edited config
  generated/github-issues.json  complete GitHub OAD plus collection/pagination annotations
  local-data.git/         preserved legacy history (if upgrading)
  data/                   preserved legacy Git worktrees (if upgrading)
  workspace/              ordinary PostgreSQL snapshot folders
```

`./data` at the repository root also works. Ignore it in Git before saving real
data there (for example, put `/data/` in `.git/info/exclude`), and set permissions
to 700. Check with `git check-ignore data/config.json` from the repository root.
Do not commit its config, copied documents, responses or nested Git repository.
PostgreSQL response objects and canonical snapshot history stay in the database selected
by `SYNCABLES_DATABASE_URL`; it is not placed in this directory.

### Connect and edit the copied config

With your existing local owner approval bridge running, list the connections
you approve for this test. This step needs no PostgreSQL connection and makes
no provider API call:

```sh
node build/src/cli/main.js auth-test \
  --issuer https://integrations.atomic.place --client-id syncables-cli \
  --scope 'connections:read proxy:read'
```

Open the complete approval link printed by the CLI and compare its user code
with the terminal. At `integrations.atomic.place/device`, click **Continue to owner
approval** to open the configured local bridge, normally
`http://127.0.0.1:11873/`. The public `/device` page is an instruction/link page,
not a form; the local bridge has the **User code** input and **Review request**
button. If the code is not prefilled, paste it there, review the client/scopes,
select the existing GitHub connection and approve. If the bridge cannot load,
restart your existing owner bridge in the authenticated local worker; the CLI
does not start it or need the owner's key. An expired request requires a new
CLI login attempt.
The output includes `owner` and each approved connection's `connection_id` and
`platform`. These identifiers are not owner keys or access tokens. Copy them
into `config.json`; keep credentials and owner signing keys out of that file.
For the previously tested `ontola/usertest-findings` repository, change:

| Config field                 | Value for the real GitHub test                  |
| ---------------------------- | ----------------------------------------------- |
| `owner`                      | `owner` from connection discovery               |
| `issuer`                     | `https://integrations.atomic.place`             |
| `clientId`                   | `syncables-cli`                                 |
| `collections[0].connection`  | Approved `github-issues` connection ID          |
| `collections[0].account`     | `ontola` (local account label)                  |
| `collections[0].name`        | `usertest-findings` (local collection label)    |
| `collections[0].bindings`    | `{"owner":"ontola","repo":"usertest-findings"}` |
| `collections[0].pollSeconds` | `0` for manual tests first                      |

Keep `platform` as `github-issues`, `document` as `./generated/github-issues.json`,
`collection` as `issues` and `query` as `{"per_page":"100"}`. The profile's
fixed query reads `state=all`, so the list includes closed issues and pull
requests. Substitute your own namespace/repository in the labels and bindings
to test another repo. Its GitHub App installation must include that repository.
The top-level `owner` is your Atomic owner ID from discovery;
`bindings.owner` is the GitHub namespace, such as `ontola`.

In the same terminal, define a helper that selects the real config instead of
the demo config. This replaces the earlier demo `cli` shell function:

```sh
export SYNCABLES_DATABASE_URL='postgresql://localhost/syncables_local'
cli() {
  node build/src/cli/main.js "$@" \
    --config "$HOME/.local/share/syncables-live/config.json"
}
cli login
# Import an owner-issued sealed grant as described below before the first read.
cli sync --collections github-issues/ontola/usertest-findings \
  --message "First snapshot of the real repository"
cli browse github-issues/ontola/usertest-findings
cli history --collection github-issues/ontola/usertest-findings
```

Before the first read, import a sealed grant for the saved device session as
described in [Commands and credential lifecycle](#commands-and-credential-lifecycle).
This fetches the configured collection, not just one page. For a bounded first
read, set the collection's `readLimits.maxRecords` and `readLimits.maxRequests`
in the private config. An incomplete read retains the previous published
snapshot. `auth-test` lists approved connections without provider access;
its `--path` probe cannot use imported IAP grants. Use the persistent login for
IAP reads, since `--interactive` creates a separate session each time.

Paths in the config resolve relative to the config file. Restart the foreground
daemon after editing its config or composed documents. For Dropbox, Google Drive
and iCloud Drive, see [File inventories](file-inventory.md). Each OpenAPI
collection has:

| Field                   | Meaning                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `platform/account/name` | Three local labels forming its CLI selector. `platform` must match the approved connection.           |
| `connection`            | Existing integration-proxy connection ID.                                                             |
| `document`              | Local composed OpenAPI JSON/YAML file with CRUD collection metadata and pagination.                   |
| `collection`            | Unique collection name in `components.crudResources`.                                                 |
| `bindings`              | Explicit parent path variables; this pilot does not recursively discover accounts/parents.            |
| `query`                 | Declared query parameters. Fixed collection values and paging/checkpoint controls cannot be replaced. |
| `pollSeconds`           | Default 300; 5–86400 for polling, 0 for initial fetch plus webhook/manual triggers.                   |
| `readLimits`            | Optional `maxRecords`, `maxRequests` and `timeoutMs` overrides.                                         |

`workspaceDirectory` selects the ordinary working-folder root, defaulting to
`./workspace` relative to the config. For example, Keep notes appear at
`workspace/google-keep/unhosted/notes/`. `dataDirectory` now selects the legacy
Git archive for `migrate git` only. `checkoutDirectory` is retained in config
for the legacy Git adapter and never repurposed by the PostgreSQL daemon.
Existing repositories and their worktrees are not modified by migration.

Config changes to owner, connection, collection definition, bindings or query
create a separate
data scope and bootstrap it. Changing a local label or poll interval does not
change source identity. Config supports up to 100 collections. OpenAPI reads default to 5,000
records, 1,000 requests and 120 seconds. Each response is capped at 8 MiB
and each OpenAPI snapshot at 16 MiB. Incomplete reads retain the previous published snapshot.

## Commands and credential lifecycle

The default issuer is `https://integrations.atomic.place` when `issuer` is
omitted. Explicit HTTPS and loopback HTTP issuers remain supported. Existing
LocalThought sessions and connection IDs are not migrated or replayed at IAP.
To migrate, create the provider connection at IAP, set `issuer` and its new
connection ID in the private config, run a fresh `login`, and import an
owner-issued grant for that session. Keep existing local history and data;
changing the connection creates a new source scope. Keychain credentials and
grants remain bound to their exact issuer and device session.

On macOS, with the existing approval bridge running, log in, import the grant
as described below, then run the reads:

```sh
syncables login --config /absolute/path/config.json
# Import the owner-issued sealed grant before syncing.
syncables sync --config /absolute/path/config.json
syncables sync --config /absolute/path/config.json --collections github-issues/work/issues
syncables daemon --config /absolute/path/config.json
syncables status --config /absolute/path/config.json
syncables logout --config /absolute/path/config.json
```

Use `node build/src/cli/main.js` instead of `syncables` when running from source.
`login` saves device access/refresh tokens in macOS Keychain, never in Git,
PostgreSQL, config or argv. Background runs reload them and serialize refresh
rotation through a PostgreSQL lock. A non-secret guard commits before refresh
and clears after the rotated credentials are saved. A crash or uncertain
response requires another explicit login, even if Keychain refuses deletion.
A foreground in-memory grant cannot unblock stale saved credentials. `logout` removes local credentials and
revokes the device session; revocation failure is reported. No owner key is
requested. Persistent credential storage on other operating systems is deferred;
plain `--interactive` remains available for compatible test issuers that need no
separate connection-key grant. IAP foreground reads can instead use
`sync --interactive --connection-grant-stdin` as described below.

### Foreground owner-to-client grant handoff

An owner-side broker can launch `sync --interactive --connection-grant-stdin`
with a pipe connected to stdin. Select exactly one remote connection with
`--collections`; several collections using that same connection/platform are
allowed. After a new browser-approved, read-only device login, stderr emits one
line beginning `SYNCABLES_CONNECTION_GRANT_BINDING ` followed by JSON containing
only `version`, `issuer`, `owner`, `clientId`, `sessionId`, `connectionId` and
`platform`. The broker uses that public binding to obtain an owner-issued sealed
grant, then pipes the matching eight-field import envelope into the waiting
process. Input is limited to 8 KiB and 30 seconds after that binding is emitted;
raw keys, expired grants and mismatched bindings fail before provider dispatch.

This mode stores the opaque grant and device tokens in process memory only and
never reads or writes Keychain. It attempts to revoke its own new device session
on success or failure and drops its in-memory grant references. Revocation
failure is reported; an interrupted process cannot guarantee issuer cleanup.
Use a finite-lived grant. The existing persistent session and its permissions
are unchanged. No owner key or grant belongs in arguments, environment variables,
config, files or logs. The package does not implement an owner-side producer.

The flag is accepted only with `--interactive` on `sync` or `send`; local sources,
mixed connections, `--write` and `--manage` are rejected. For `send`, the existing
fresh browser approval explicitly requests write permission; see
[provider writes](daemon-writes.md). No background daemon or persistent write
session is enabled by this handoff.

IAP requires a sealed connection-key grant in addition to device approval.
Approve the connection during persistent `syncables login`. The owner must
issue the grant separately: the device authorization endpoints do not return
one. Pipe the JSON from
the trusted owner-side grant producer directly to
`syncables import-connection-grant --config FILE`. The command reads one
version-1 object from standard input, up to 8 KiB within 30 seconds:

```json
{
  "version": 1,
  "issuer": "https://integrations.atomic.place",
  "owner": "atomic:agent:OWNER_ID",
  "clientId": "CLIENT_ID",
  "sessionId": "CURRENT_DEVICE_SESSION_ID",
  "connectionId": "APPROVED_CONNECTION_ID",
  "grant": "s1.SEALED_GRANT",
  "expiresAt": 1795046400
}
```

`expiresAt` is an integer Unix timestamp in seconds. Use the sealed grant's
expiry, within 30 days of import. The issuer, owner, client and session must
match the saved device login, and the issuer must list the connection for that
session. Each grant has its own Keychain item, tied to that session and
connection. A refreshed OAuth access token keeps the same session. A new
device login needs a fresh import. Keep the grant out of command arguments,
environment variables, config, and files.

The daemon runs in the foreground until SIGINT/SIGTERM. A second daemon for
the owner refuses to start. One-shot and daemon reads share collection locks;
a concurrent one-shot reports an already-running collection. Losing the daemon's
database lock stops it, so restart after PostgreSQL recovers. Automatic launchd
installation, IPC/attaching to a running job, and service management are deferred.

## Add a Google Keep trial

Use the same daemon and private config directory. A Google Keep provider
connection must already exist at `integrations.atomic.place`, under the same Atomic owner
as your GitHub connection. The device approval page must offer it for selection.
Google Keep API access is for a Google Workspace account; use the account that
owns the notes you intend to read. The CLI's `connections:read proxy:read`
grant is separate from the Google OAuth authorization held by the proxy.

If no Keep connection is available, connect the account using the existing
Google Keep Drive app (`Integrations → Drive apps → Show experimental plugins`,
install Google Keep, then `Connect Google Keep`). Keep "Send edits to Google
Keep" off. If the platform is unavailable or OAuth configuration is missing,
the authenticated local worker must finish the provider setup first: Keep API
enabled, Workspace authorization, the `OAUTH_GOOGLE_KEEP_CLIENT_ID` and
`OAUTH_GOOGLE_KEEP_CLIENT_SECRET` server settings, redirect
`https://integrations.atomic.place/oauth/google-keep/callback`, and a catalog containing
`google-keep`. Preserve existing platforms when selecting a catalog. No owner
key or Google client secret belongs in the daemon config. This guide does not
establish that the deployed Keep setup has been completed.

Once the connection exists, rerun the connection-discovery command above and
approve Keep. From the checkout's `syncables/` directory, copy the composed
Keep OAD. This is the full Google Keep v1 description from
`ontola/openapi-directory`, refreshed from Discovery revision `20261019`,
with the same auth, pagination and CRUD overlays selected by the proxy's
`2026-10-29-google-keep.json` catalog. Its declared writes do not enable
write-back: this daemon still sends GET requests only.

Changing a collection's document changes its scope. When replacing the older
GET-only example in an existing private config, the next sync bootstraps a new
scope; previous snapshots/history remain stored in the old scope. There is
no automatic history migration between these document revisions.

```sh
cp -n examples/daemon/google-keep.json "$HOME/.local/share/syncables-live/google-keep.json"
chmod 600 "$HOME/.local/share/syncables-live/google-keep.json"
```

Append this object to `collections` in the private `config.json`, replacing the
connection placeholder with the approved `google-keep` connection ID:

```json
{
  "platform": "google-keep",
  "account": "workspace",
  "name": "notes",
  "connection": "REPLACE_WITH_APPROVED_GOOGLE_KEEP_CONNECTION_ID",
  "document": "./google-keep.json",
  "collection": "notes",
  "bindings": {},
  "query": { "pageSize": "100" },
  "pollSeconds": 0
}
```

Before importing the account's full note collection, set
`query.pageSize` to `"1"` and `readLimits` to
`{"maxRecords":1,"maxRequests":1}` for a bounded first check. Complete a fresh
persistent login selecting Keep, then import an owner-issued sealed grant for
that connection and session. A successful device login alone does not establish
Google API access. Using the real `cli` helper defined above, fetch and inspect:

```sh
cli sync --collections google-keep/workspace/notes \
  --message "First read-only Google Keep snapshot"
cli browse google-keep/workspace/notes --filter '/title="My test list"'
cli history --collection google-keep/workspace/notes
```

Replace `My test list` with the title you want to inspect. The title filter is
a local browse filter: the sync reads all pages of the
approved account's default non-trashed note collection and archives their
responses. Keep's API cannot limit list results by title. Its `name` field
(`notes/NOTE_ID`) is the stable item ID. For one note's history, pass that whole
ID: `cli history 'notes/NOTE_ID' --collection google-keep/workspace/notes`.
For item browsing, encode its slash in the path:
`cli browse google-keep/workspace/notes/notes%2FNOTE_ID`. Resource/schema pinning
and intent messages work exactly as for GitHub.

The profile follows `nextPageToken`, including after a short or empty page,
and accepts Google's omitted `notes` field as an empty array. Malformed fields,
failed pages and interrupted reads do not publish a partial snapshot. Each
manual fetch is a full reconciliation. List bodies and attachment metadata are
kept within the note's original JSON; attachment files are not downloaded.
The daemon makes GET requests only and does not apply the Drive app's two-way
mapping or replace/edit/delete Keep notes. The composed document preserves
Google's schemas and all seven operations, including attachment download,
plus the proxy's note-ID aliases. Its metadata declares that edits would
replace a note (create, then delete), block replacement of notes with
attachments or live collaborators, and merge unkeyed checklist items. SyncD
does not execute those write declarations yet; its device grant remains
`connections:read proxy:read`.

Maintainers regenerate the committed example from the repository root with
Python and the overlay test requirements installed:

```sh
python overlays/tests/compose_catalog_platform.py google-keep \
  --catalog overlays/catalog/2026-10-29-google-keep.json \
  --output syncables/examples/daemon/google-keep.json
```

This reads the exact pinned OAD from a sibling `openapi-directory` clone when
present, otherwise from its immutable GitHub URL, and applies local overlay
bytes in catalog order. The composition test requires the example to equal
that result exactly.

For a second history entry, make an intentional change to a chosen issue/note
in its provider UI, then rerun that collection's `cli sync` with
a new `--message`. The daemon observes that change; it never performs it.
Inspect `cli history ITEM_ID --collection ...` and use `--at FULL_COMMIT_ID`
to compare the old and new local resources. After Keychain login, omit
`--collections` to fetch both configured collections in one run. Select both
connections when approving `cli login`; adding a config entry does not extend
an existing session's connection grant. Starting
`cli daemon` with `pollSeconds: 0` does not add periodic polling; change the
desired collection to 300 and restart to poll it every five minutes.

## Incremental behavior and local history

For a declared `incrementalSync` scheme this daemon supports one query
`syncToken`, normal page-token traversal, and one terminal `nextSyncToken` in
the body or headers. Bootstrap reads a full snapshot; subsequent reads apply
returned observations and declared list tombstones. Data and checkpoint publish
in the same PostgreSQL snapshot revision after responses are durable. Missing terminal tokens,
failed pages and interruptions never advance the checkpoint. HTTP 410 on a
saved token retries a fresh bootstrap once. A new device session bootstraps.
Only use this with a provider contract that guarantees complete changes and
configured deletion markers; omission from a delta is not deletion.

Other supported GET collections perform explicit **full reconciliations** on
each trigger. Hash deduplication saves storage, not network calls. Range-window
coverage, timestamp/high-water incremental strategies, conditional collection
fetches, deletion feeds and time-zone conversion are deferred. Library readers
still reject `incrementalSync`; the standalone adapter implements this subset.
Declared blocked responses pause automatic reads until a new trigger/manual run;
retry deadlines survive the failed read in scheduling state. Backoff is per
collection in this pilot; shared quota pacing across collections is deferred.

All source records are projected as JSON-AD: stable `@id`, a source-record class,
a string source ID, and original JSON in `urn:syncables:property:source-json`.
Three class/property definitions are stored alongside them in every snapshot.
This preserves original numeric text, including integers beyond JavaScript's
safe range. Typed provider lenses, full core-schema closure import and semantic
schema validation are deferred. Missing schema resources are explicit errors;
the resolver never fetches a newer schema silently.

Each browse resolves head once and returns a `commit`. Reuse it with `--at`
for subsequent pages, items and schemas, or create a collection-scoped tag:

```sh
syncables tag baseline --collection github-issues/work/issues --config /path/config.json
syncables browse github-issues/work/issues --at tag:baseline \
  --filter '/state="open"' --order-by '/number:desc' --page 1 --page-size 50 \
  --config /path/config.json
syncables resource urn:syncables:class:source-record \
  --collection github-issues/work/issues --at tag:baseline --config /path/config.json
```

`--at` accepts a full 64-character commit or `tag:NAME`. Tags cannot be moved
through this CLI. `resource IRI` fetches any resource or schema in that scope;
`history [ITEM_ID]` lists revision commits, including removal. Browse item IDs
containing `/` must be percent-encoded in the final path component. Filtering
uses a JSON Pointer and scalar equality against the original source JSON;
ordering uses a pointer and optional `:asc`/`:desc`, then stable subject order.
Types sort by type name; missing values sort as `undefined`. Filtering/ordering
unsafe numeric values is refused; returned resource text remains lossless.

## Browsing history and recording intent

Collection history includes every published snapshot. Item history filters by
the item's stable subject; use `--subject IRI` instead of an item ID to inspect
any resource or schema. All history commands return a pinned `commit`, the
existing `revisions` list, and `entries` with commit ID, parent IDs, author
timestamp (`date`) and full commit message. `--at` limits history to that
snapshot and its ancestors. Dates describe local commits, not provider edits.

```sh
syncables history --collection github-issues/example/tasks --config /path/config.json
syncables history 1 --collection github-issues/example/tasks --config /path/config.json
syncables history --subject urn:syncables:class:source-record \
  --collection github-issues/example/tasks --config /path/config.json
syncables resource urn:syncables:class:source-record --at FULL_COMMIT_ID \
  --collection github-issues/example/tasks --config /path/config.json
syncables browse github-issues/example/tasks/1 --at FULL_COMMIT_ID \
  --config /path/config.json
```

When running from source, replace `syncables` with
`node build/src/cli/main.js`. For the demo, use
`examples/daemon/config.demo.json` as the config path.

Record your reason for a fetch with `--message`:

```sh
syncables sync --config /path/config.json \
  --message "Capture a baseline before experimenting with the schema"
syncables daemon --config /path/config.json \
  --message "Keep my selected work collections available offline"
```

The supplied text appears under `Intent (user supplied)` in each successful
snapshot's PostgreSQL revision message and exported Git commit message. A daemon's message applies to every successful
snapshot made by that process; it is not saved as configuration. Messages
accept multiline text up to 8192 UTF-8 bytes. They remain in PostgreSQL history and Git exports,
so keep credentials out of them. A default summary and generated trailers record
the collection alias, manual/scheduled trigger, archive run ID, full/bootstrap/
delta strategy and resulting record count. Scheduled means the scheduler chose
the run: polling, startup, retries and queued webhook hints can coalesce; it
does not identify an individual webhook. A direct library call is marked
`direct`. Existing commits retain their original messages without rewriting.

This is intent provenance attached to successful observations. It is not an
event-sourced command log: failed/cancelled requests have archive/job evidence
but no successful snapshot, and messages are not executable instructions
or proof of a provider-side change. The archive run ID links to local response
evidence (`syncables cache replay --owner OWNER --run RUN_ID`). A full unchanged
fetch still records its new run context. For direct snapshot store users, an
explicit `AtomicSnapshot.message` also creates a commit when the tree is
unchanged; without a message, identical trees reuse the previous commit.
Intent-only commits appear in collection history, while resource/schema history
shows commits that changed that subject's content or presence. Bundled schemas
usually have only their initial revision until their definitions change.

### Migrate existing histories and export Git

Upgrade without refetching or using owner credentials:

```sh
export SYNCABLES_DATABASE_URL='postgresql://localhost/syncables_local'
syncables migrate git --config /absolute/path/config.json
syncables export git --config /absolute/path/config.json \
  --subtree google-keep/unhosted/notes --branches all --output /new/path/keep-export
syncables export git --config /absolute/path/config.json \
  --subtree github-issues/ontola/usertest-findings --output /new/path/issues-export
syncables checkout --config /absolute/path/config.json
```

Migration imports every branch/tag-reachable commit from the marked Syncables
SHA-256 archive in `dataDirectory` (or `--source ARCHIVE`). It validates ownership,
JSON-AD, file names and ancestry before atomically publishing PostgreSQL refs.
Stop legacy writers during migration. Modified legacy refs cause a repeated
migration to fail rather than rewind newer PostgreSQL history. An unchanged
repeat is safe after new PostgreSQL syncs. Old Git commit IDs still resolve
through the import mapping. Scheduler revision IDs are updated in the same
transaction. No repository, worktree or provider is changed.

Exports require a nonexistent destination and create a normal checked-out
SHA-256 Git repository. `--branches all` preserves all branch names, tags and
ancestry for the selected collection, including merge parents and empty commits.
A full imported collection round trip preserves the original blobs, commit
headers, authors, timestamps, messages and IDs for Syncables-generated histories.
The command returns a PostgreSQL-revision-to-Git-commit mapping for verification.
`--at REVISION|tag:NAME` or `--branches current` exports the selected head's
ancestry as `main`. A collection-specific `s-<scope-hash>` branch name is retained
when exporting all branches. Git is a one-way export; edits in exported repos
are not imported into an ongoing sync.

Use `--subtree platform/account/collection/ENCODED_ITEM_ID` to project one item,
retaining the context and all ancestor commits even while the item is absent.
Encode slashes in item IDs as `%2F`. Projection can change Git IDs. Signed commits
or tags are refused when projection would invalidate their signatures.
The first version selects one collection or item; arbitrary composed subtrees,
JSON-field projections and cross-collection workspace revision DAGs are future
work. Original raw HTTP-response evidence remains in PostgreSQL and is not
included in the collection export. Back up PostgreSQL to preserve that evidence.

### Normal working folders

Every successful sync creates or advances an ordinary folder under
`workspaceDirectory/platform/account/name`. There is no `.git` directory here.
Use the explicit export above when you want `git log`, `git diff` or a Git branch.
Snapshot data and bundled schemas are `r-<subject-hash>.json` files;
`context.json` records source context. `checkout.directory` identifies the folder.
`syncables checkout --config FILE` materializes saved PostgreSQL snapshots without
logging in or refetching. PostgreSQL checkout reconstructs records in batches
and streams them into the staging folder, preserving exact JSON bytes without
retaining every decoded record in memory. Existing Git users must migrate first. The original
`data/` worktrees and archive remain usable until exports have been verified.

Checkout also adds document-scoped API classes to older generic snapshots in
a new PostgreSQL revision. Items retain `urn:syncables:class:source-record` and
also have `urn:syncables:oad:<document-sha256>:class:<crud-resource>`. The Class
and property schemas are versioned together with the data. The document hash
identifies exact input bytes, independent of the file name. This labels the
declared API kind; it does not validate every OpenAPI constraint. Unknown
fields and numeric lexemes remain unchanged.

Keep these working folders clean. `.syncables-snapshot.json` records revision
and file hashes. Changed/missing files, additions, symlinks, unrelated directories
or another source scope block automatic publication; edits are not reset or
stashed. A dirty folder blocks the provider read. If edits appear during that
read, the saved revision remains in PostgreSQL and the job reports
`checkout-blocked`; resolve the edits and rerun checkout without refetching.
The OAD is loaded at daemon startup; hot reload and cross-version schema
migration are not implemented.

Publication uses a sibling staging folder and a per-folder
`.NAME.syncables-lock`. On advancement the previous folder is retained as
`.NAME.previous-UUID` beside it for recovery, including edits racing publication.
After a crash, inspect those folders and ensure no checkout is running before
removing an empty lock or restoring a previous folder. No stale locks, previous
folders, original repositories or histories are automatically deleted.

PostgreSQL uses owner-scoped JSON hashes shared with archived HTTP JSON nodes,
immutable snapshot revisions and compare-and-swap heads. Collection membership
indexes link `(owner, revision, subject)` to a JSON graph root, so value changes,
schema changes, disappearance and reappearance retain their previous states.
The exact raw HTTP text is stored separately for lossless replay; its structured
JSON graph shares nodes with snapshot values. Full 64-character revision IDs
pin local reads. Config/OAD scope identity retains the existing daemon semantics;
independent component IDs, mount occurrence locks and component forks are not
introduced by this storage migration.

## Queued webhooks

A tunnel such as localtunnel exposes a receiver but does not provide a durable
queue while the laptop sleeps. Hookdeck and Webhook Relay offer hosted webhook
capture/queueing and delivery to a local client; confirm current retention,
retry and plan limits when configuring one. No hosted relay is required for
polling, and no relay account is provisioned by this implementation.

Set `webhookPort` in config and inject a random secret of at least 32 characters
as `SYNCABLES_WEBHOOK_TOKEN`. The daemon listens only on `127.0.0.1`. Configure
your trusted relay to verify provider signatures, preserve a stable delivery ID,
route the collection and add the shared Bearer secret:

```text
POST /webhooks/github-issues%2Fwork%2Fissues
Authorization: Bearer <SYNCABLES_WEBHOOK_TOKEN>
x-syncables-delivery-id: <stable relay/provider delivery ID>
```

The receiver does not directly validate provider signatures or register provider
subscriptions. Its authentication contract is a trusted, authenticated relay.
Do not expose it as an unauthenticated provider receiver. Request bodies are
limited to 1 MiB and archived as hints, never applied directly as data. A 204
acknowledges the committed PostgreSQL inbox entry and scheduling update.
Redeliveries are deduplicated per owner/collection/delivery ID. Hints arriving
during a read remain pending for another read; polling reconciles missed hints.
The relay must retry non-2xx responses and queue while the laptop is offline.

Selected PostgreSQL collections can be served as one read-only native Atomic
drive using the optional Rust companion. Account folders contain a native table
per collection; original JSON stays in PostgreSQL. See [Atomic peer](atomic-peer.md).
It maintains a separate durable native projection and uses explicitly selected
owner signing authority and readers. Direct target-drive mirrors,
remoteStorage, NextGraph, Jazz and atproto destinations remain planned, as do
outgoing writes/outbox and promotion of the local copy to an authoritative
source. The existing replication destination commands save configuration only.

## Local data browser

Run `syncables ui --config FILE` to inspect accepted local snapshots in your
browser, with collection navigation, search, paginated records and source JSON.
See [setup, usage and limits](daemon-browser.md). The browser never fetches
provider data or sends edits.

## SyncD with Integrations Atomic Place (IAP)

SyncD keeps collection selections, imported records, history and work items on
this device. IAP holds provider credentials and grants. The control panel uses
IAP's grant API without receiving provider credentials. These additions require
the matching proxy source from the SyncD/IAP management change; the published
0.4.1 proxy does not implement management device scopes or `/manage`.

Start the local control panel with a fresh, explicit management approval:

```sh
node build/src/cli/main.js ui --config YOUR-CONFIG.json --manage
```

`--manage` always uses a foreground, in-memory session, including on macOS.
It leaves the daemon's ordinary Keychain session alone. Approve
`connections:manage` for selected connections and `sessions:manage` for
account-wide IAP session visibility/revocation. Neither grants provider data
reads or writes. SyncD also requests its normal connection-discovery/read
permissions. Existing sync sessions never acquire management authority on
refresh. Without `--manage`, the panel can display read-only connection status;
management actions require an appropriately approved session.

Open the printed private localhost link, then **Connections & sessions**.
The embedded IAP page lists selected provider connections, app delegations
and IAP client sessions. You can revoke an app, grant access to an app agent,
disconnect a provider connection or revoke a client session. Disconnecting
provider access keeps previously saved local snapshots. Revoking the panel's
own session requires another login. New provider connections still use the
existing provider consent/owner-hub flow and require fresh selection approval.
This panel does not implement an Ontola account login or replace that owner hub.

The iframe holds no credential. It sends structured actions to the parent;
SyncD verifies the frame origin/window and calls an allowlisted local API using
the private localhost token. The local API requires the exact browser Origin
and a JSON body, rejects arbitrary URLs/methods, and keeps IAP tokens in the
Node process. IAP checks permissions, selected connections and ownership again.
Other clients can use the same API over CORS or embed the same `/manage` page;
see `integration-proxy/MANAGEMENT.md`.

### Change notifications while the laptop sleeps

For IAP, enable `WEBHOOKS_ENABLED=true` and
`WEBHOOK_NOTIFICATIONS_ONLY=true`. A verified delivery is routed using catalog
metadata, then its provider body is discarded before persistence. IAP retains
only routing metadata, delivery identity and a fixed `{"notification":true}`
hint, with the existing bounded leases, retention and gap reporting. This is
not an archive of provider changes. The operator must configure the platform's
shared hook and secret, and the catalog must declare its delivery/access rules.
No new public endpoint is opened on the laptop.

A collection can opt into a notification source declared by its composed
OpenAPI document, for example these **invented** metadata names:

```json
"notifications": {
  "source": "project",
  "parameters": { "project": "example-project" },
  "events": ["changed"]
}
```

Run `syncables login --config FILE` again after adding notifications, so the
owner can explicitly approve `notifications:consume` for those connections.
Then run `syncables daemon --config FILE`. The daemon subscribes and polls
IAP outbound, remembers its subscription locally, and records a durable work
item before acknowledging a hint. Startup, expiry and gaps cause a complete
reconciliation, ignoring an existing incremental sync token; failed reads do
not acknowledge reconciliation. Normal provider requests still need
`proxy:read`. Polling can remain enabled as a fallback. Restart the daemon
after changing configuration. Subscription settings remain in the local config;
this version does not offer a browser form for editing them.

Notification-only mode is bound to its inbox database. Switching retention
mode is refused, and a new notification-only database must not contain old raw
payloads. Use a fresh inbox for the cutover, as agreed for IAP; do not run old
proxy binaries against it, because they do not enforce this policy. Sessions,
provider applications, DNS and production rollout are separate deployment work.
