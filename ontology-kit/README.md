# Shared ontology: `ontology/` and `ontology-kit/`

The row classes several drive apps sync into, so that a plugin's view works on
any table of that class, including tables the plugin never synced and rows made
by hand. Design and decisions: [#177](https://github.com/ontola/atomic-plugins/issues/177)
("option 4"). A class here is **declared, not verified** until a plugin's e2e
has written and read it against the published GitHub Pages URLs; see each
plugin's README for which have (money 0.4.0 for `bank-transaction-v1`).

Two top-level folders, split so that everything under the vocabulary's URL
space is an immutable generated file (a term, or a lens catalog file) and
nothing else:

| Folder          | Holds                                                                                                                                                                                                                                                                                                                                                                     | Published?                              | Changes?                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------- |
| `ontology/`     | Only generated files: the terms `v<N>`, `classes/<name>-v<N>`, `properties/<shortname>`, the lens catalog `lenses/` ([LENSES.md](LENSES.md)), and `syncables/v1/`                                                                                                                                                                                                         | Yes, by GitHub Pages at `<base>/<path>` | Never, once on `main` (below) |
| `ontology-kit/` | `base.json`, `source.json`, `lenses.json`, the build and check (`ontology.mjs`, `lens-catalog.mjs`), the generated subject constants (`terms.mjs`, `terms.d.mts`), the field resolver (`resolver.mjs`, `resolver.d.mts`), the lens interpreter (`lens.mjs`, `lens.d.mts`), the generated published lens mappings (`lenses.mjs`, `lenses.d.mts`), their tests, this README | No                                      | Yes                           |

Both are shared code outside the plugin folders, approved by Michiel on #177
(question 12).

## Syncables provider schemas

The [v1 index](../ontology/syncables/v1/index.json) maps IAP platform IDs and
OpenAPI resource keys to their collection names, Ontology URLs and Class URLs.
The [generator](../overlays/scripts/syncables-schema/) reads the pinned
[reference links catalog](../overlays/catalog/2026-11-20-reference-links.json).
Overlays CI checks those generated files independently. The shared build leaves
them in place. The same published-file protection and Pages verification cover
both sets of files.

Syncables terms have one namespace, `https://atomicdata.dev/syncables/v1`.
Each resource is an Ontology at `<namespace>/<platform>/<resource>` with its
Class at `<namespace>/<platform>/classes/<resource>`, for example
`https://atomicdata.dev/syncables/v1/github/issue` and
`https://atomicdata.dev/syncables/v1/github/classes/issue`. The file
`ontology/syncables/v1/github/issue` holds that Ontology's JSON-AD array: the
Ontology, Class and every Property definition. `github/classes/issue` holds the
Class alone. A Property's `atomic:prop:` ID is derived from the Ontology URL,
field shortname and datatype using Atomic v1. Load the definitions from the
array to resolve these non-HTTP IDs offline.

Run from the repository root with Node 22 or later.

```sh
npm ci --prefix overlays/scripts/syncables-schema --ignore-scripts
node overlays/scripts/syncables-schema/generate.mjs build
node --test overlays/scripts/syncables-schema/generate.test.mjs
node overlays/scripts/syncables-schema/generate.mjs check
```

The version covers 61 named collection routes and 66 resource types across
17 platforms. Routes for the same resource share a Class. Referenced types
without list routes still have definitions. Box has no declared CRUD resources
and an empty index entry. When an enumerable resource omits its schema, the
generator reads the declared item GET response, as for Google Drive files.
Required, non-nullable fields go in `requires`. Links can be unresolved on
partial rows and go in `recommends`. Enum values and single-target Class hints
are Class constraints. Polymorphic links keep their link datatype and the
OpenAPI document supplies the alternatives.

The derivation itself is `ontology-kit/syncables-derive.mjs`,
which imports nothing (the caller passes BLAKE3 and the `syncables/browser`
functions), so the Syncables plugin's frame bundles the same code. The
terms no provider document defines are hand-kept in `syncables-core.mjs`: the
`platform`, `principal` and `collection` Classes and the
`syncable-*` metadata the plugin keeps (a Platform's service id is its
`shortname`). Their ids are plain URLs
(`<namespace>/classes/<name>`, `<namespace>/properties/<name>`), because
atomic-server's Connect button writes them by name. Each core Class has an
Ontology at `<namespace>/core/<class>` holding it and the Properties it
owns, listed in `core/index.json` in the shape of one platform's
`index.json` entry; `index.json` itself is published and cannot change.

Commit generated files under `ontology/syncables/v1/`. The builder only adds
missing files and refuses to replace existing ones. For a new release, select a
fresh version and dated catalog, keep earlier files and their checks, and extend
the paths owned by this generator. Publishing these terms does not switch
existing app bindings or enable any integration.

### Publishing on atomicdata.dev

The Syncables terms are served at their own addresses by atomicdata.dev, not
by GitHub Pages. [`publish-syncables-terms.yml`](../.github/workflows/publish-syncables-terms.yml)
runs [`publish-syncables.mjs`](publish-syncables.mjs) after every push to
`main` that touches `ontology/syncables/`, and on manual dispatch (with an
optional dry run). It is add-only:

1. It reads every Ontology document listed in `core/index.json` and
   `index.json` (1,176 terms in 73 documents on 21 Dec 2026).
2. It GETs each term from atomicdata.dev (`/<path>` for an https id,
   `/atomic:prop:<hash>` for a Property hash). A 404 is missing; any other
   failure stops the run.
3. It POSTs the missing terms of each document to atomicdata.dev's
   `/import?parent=https://atomicdata.dev/syncables/v1`, with a version 2
   request signature of the agent in the `ATOMICDATA_PUBLISH_AGENT_SECRET`
   secret: Ontologies and Classes first, then Properties (the import moves
   Properties to the front of the array, before their Ontology). The import
   gives each Ontology the folder as its `parent`; Classes and Properties keep
   theirs. A published term whose values differ from the file is reported as
   a warning and left alone.
4. It GETs every term it created and fails if one is not served, then prints
   a summary (also to the job summary).

The agent holds only `append` on the folder `https://atomicdata.dev/syncables/v1`,
so the server itself refuses any change to a term below it (checked on a
local server: "No write right has been found"). The folder grants `read` to
the public agent, which every term below it inherits.

```sh
node ontology-kit/publish-syncables.mjs --dry-run           # what would be created
node ontology-kit/publish-syncables.mjs                     # needs ATOMICDATA_PUBLISH_AGENT_SECRET
node ontology-kit/publish-syncables.mjs keygen              # a new agent: subject and secret
node ontology-kit/publish-syncables.mjs setup --publisher <agent> [--adopt]   # one-time, ATOMICDATA_OWNER_SECRET
node --test ontology-kit/publish-syncables.test.mjs
```

`--server <url>` and `--origin <url>` point it at a local atomic-server that
runs as atomicdata.dev (`ATOMIC_SERVER_URL=https://atomicdata.dev`): requests
go to `--server`, and are signed for `--origin`, the origin that server
reports for itself (`https://localhost:<port>` there).

The one-time setup creates the folder under the root drive with `read` for
the public agent and `append` for the publisher. The owner secret must be an
agent that may append to atomicdata.dev's root drive (the server's own agent
does). `--adopt` moves the Ontologies that atomic-server's former startup
import stored without a parent into the folder (only `parent` changes), so the
publisher may also add a later term under one of them.

## What is in v1

Four shared classes, plus two companion classes, as the #177 draft (§2.2–2.5)
specifies:

| Class                               | Requires                                                          | Recommends                                                                                        | Reuses                                                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `event-v1`                          | `name`, `atomic-calendar-day`                                     | `atomic-calendar-end-day`, `-all-day`, `-start`, `-end`, `-location`, `-notes`, `-recurrence`     | the `calendarFields` shortnames the host's built-in Calendar view matches                                              |
| `issue-v1`                          | `name`                                                            | task/v1 `status`, `body`, `assignee`, `due-date`                                                  | the task/v1 subjects every AtomicServer embeds (`https://atomicdata.dev/task/v1/…`), referenced, not copied            |
| `time-entry-v1`                     | `work-start`                                                      | `name`, `work-end`, `work-project`, `work-person`, `work-billable`                                | the `work-*` shortnames of the host's `timeTrackingSchema` (which mints them per drive, so they are new subjects here) |
| `work-project-v1`, `work-person-v1` | `name`                                                            | –                                                                                                 | –                                                                                                                      |
| `bank-transaction-v1`               | `bank-account`, `bank-currency`, `bank-amount`, `bank-value-date` | `name`, `bank-booking-date`, `bank-description`, `bank-reference`, `money-category`, `money-note` | money 0.2.0's shortnames, unchanged                                                                                    |

Which app uses which class today: Google Calendar (`calendar` 0.3.2) writes
`event-v1`; GitHub issues (`issue-tracker` 0.3.1), Todoist (`todoist` 0.2.0)
and Google Tasks (`google-tasks` 0.1.0) write `issue-v1`; Clockify (`timesheets` 0.7.2) writes `time-entry-v1`, linked
to `work-project-v1` and `work-person-v1` rows of its own; Money (`money`)
writes `bank-transaction-v1`; Moneybird (`moneybird` 0.3.0, in
`integrations/money/moneybird/`) writes `time-entry-v1` (with
`work-project-v1` and `work-person-v1` rows of its own) and
`bank-transaction-v1`, read-only, into tables under its App or, through Add
view, into a table of either class. Calendar, issue-tracker and timesheets also
offer themselves as a view of a hand-made table of their class, and (from
0.3.0, 0.3.0 and 0.6.0) can sync one. Each plugin's README is the authority
for what it has checked.

## Release v2: learning trees

Three classes for the Leerboom drive app ([`integrations/learning/`](../integrations/learning/README.md)):
`skill-v1` (name, description, `skill-requires`, `skill-recommends`,
`skill-equivalent-to`, `skill-level`, `skill-mastery-threshold`), `lesson-v1`
(name, `lesson-teaches`, `lesson-content`, `lesson-format`, `lesson-minutes`,
`lesson-language`) and `mastery-v1` (`mastery-skill`, `mastery-level`,
`mastery-source`, `mastery-updated-at`). Questions, assessments and attempts
are left for a later release. Where schema.org LRMI has a term, ours follows
it and says so in its description:

| Ours                  | schema.org LRMI                                   |
| --------------------- | ------------------------------------------------- |
| `lesson-teaches`      | `teaches`                                         |
| `skill-requires`      | `competencyRequired` (inverse direction: a skill) |
| `lesson-minutes`      | `timeRequired` (minutes instead of ISO duration)  |
| `lesson-format`       | `learningResourceType` (a small fixed list)       |
| `skill-equivalent-to` | `sameAs`-like, merged when trees are combined     |

`lesson-format` and `mastery-source` are plain strings with a documented list
of values, because the kit has no enum constraint yet; a view shows an unknown
value as text. Declared, not verified: no host E2E has used these classes yet.

`name` is `https://atomicdata.dev/properties/name`. Provider data (ids, ETags,
baselines, import bookkeeping such as `work-source-id` or `bank-source-id`) is
never part of a shared class: each sync part defines it in its own ontology.

## Base URL: one place

`ontology-kit/base.json` holds the base, now
`https://ontola.github.io/atomic-plugins/ontology`. Subjects are:

- `<base>/v<N>`: a release index (an Atomic Ontology listing its classes and properties);
- `<base>/classes/<name>-v<N>`: a class;
- `<base>/properties/<shortname>`: a property.

They are extensionless. Pages serves them as `application/octet-stream`, which
both the data browser and atomic-server accept (#177 spike S1, at atomic-server
`2567fc30b`).

`check` refuses the base written literally anywhere except `base.json`,
`ontology/`, `terms.mjs`, built bundles (`plugin.js`, `apps/`) and Markdown.
Code reads it through `terms.mjs` (or `readBase()` in `ontology.mjs`).

## Build and check

```sh
node ontology-kit/ontology.mjs build                           # after editing source.json or base.json
node ontology-kit/ontology.mjs check --published origin/main   # what CI runs
node --test ontology-kit/                                      # unit tests
```

`build` writes `ontology/` and `terms.mjs`/`terms.d.mts`, and deletes term files
the source no longer produces. Commit its output: Pages is a legacy build and
serves only committed files. `check` fails on:

1. a source problem: an unknown datatype, a reference to a term that isn't
   defined here and isn't an absolute `https` URL, `classtype` on a
   non-link datatype, a term in no release, or a release listing a class
   whose properties it doesn't list;
2. a generated file that differs from a fresh build, or any stray file in the
   shared output. Overlays CI checks `syncables/v1/` separately;
3. with `--published <ref>` (default `origin/main` when it exists): a file
   under `ontology/` at `<ref>` that was changed or deleted (see Versioning);
4. the base written literally outside the places above;
5. the gate (below).

CI runs it in `shared-checks` (`.github/workflows/ci.yml`, "Shared ontology is
fresh, immutable and gated"), plus the unit tests, oxlint and oxfmt on
`ontology-kit/`. After each Pages build,
[`ontology-published.yml`](../.github/workflows/ontology-published.yml) checks
that every file under `ontology/` is served at its subject with the committed
bytes, retrying for 15 minutes.

The `ontology` tooling lane (`node integrations/tooling/run-lane.mjs ontology --tier e2e`)
checks that the pinned host reads `event-v1` from the dev-server, which serves
`ontology/` at `/ontology/…` with its subjects moved to its own origin and
Pages' headers (including a CORS preflight answered 405).

## Versioning: published terms are immutable

atomic-server fetches an external term once, on first use, and keeps it for
ever: it ignores `max-age` and the ETag (#177 spike S1). A term changed after
publishing would therefore never reach a server that already stored it. So, as
for `apps/<id>/<version>/`:

- A file under `ontology/` that is on `main` is never changed or deleted.
- A change of a property's meaning or datatype is a new property, with a new
  shortname (`…-v2`). Unchanged properties keep their subject.
- Adding, removing or moving a property in a class's `requires`/`recommends` is
  a new class version, `<name>-v<N+1>`. A view lists every class version it
  renders.
- New terms go in a new release, `v<N+1>`, whose index lists the terms of that
  release. A term's `parent` stays the release that first listed it.
- The source keeps every published term, so `build` keeps writing it.

The one exception `check` allows is a **base move**: when `base.json` differs
from the published one, a published file may change by exactly the old base
replaced with the new one, and by nothing else.

## Moving to the stable domain

The github.io base is temporary; a custom domain for the Pages site is coming.
The move, as #177 §2.0 recommends (rewrite stored data, no alias layer):

1. Edit `ontology-kit/base.json`, run `build`, and commit: every term file
   changes by exactly the base substitution, which `check` allows.
2. Rebuild every plugin that bundles `terms.mjs`, and bump its version: its
   `apps/<id>/<version>/ui.js` and `plugin.js` change, and published app
   versions are immutable too (`apps.mjs check`).
3. Turn the gate off for those entries (`enabled: true` where wanted); `check`
   stops requiring `enabled: false` once the base's host isn't `*.github.io`.
4. Drives that stored github.io subjects (test, e2e and developer drives only,
   because of the gate) are rewritten or re-created.

Unverified: once this repository's Pages site has a custom domain, GitHub
redirects the github.io URLs to it, so the old subjects answer with files under
the new base. The gate keeps that away from production drives.

## Gate

While the base's host ends in `.github.io`, `check` requires `"enabled": false`
on every `integrations/catalog.json` entry that uses the ontology: its entry
contains the base, its committed drive app module (`apps/<id>/<version>/ui.js`)
does, or code in its plugin folder (`integrations/<shortname>/`, `.js`/`.ts`/
`.json` files) contains the base or imports `ontology-kit/`. Imports of
`ontology-kit/syncables-*.mjs` don't count: those modules hold only the
`https://atomicdata.dev/syncables/v1` ids, never the base. The folder is the
entry's shortname, as for `certify.mjs` and `catalog-requires.mjs`, except
where `ENTRY_FOLDERS` in `ontology.mjs` maps it (`devonian-google-calendar` →
`calendar`). An entry whose code lives anywhere else is not seen: add it to
`ENTRY_FOLDERS`.

This is the gate #177 §2.0 recommends. The host's `requires` can't express it:
at the pin, `requiresGate` ignores tokens it doesn't know, so a made-up
`stable-ontology-domain` token would not gate anything, and
`catalog-requires.mjs check` would reject it anyway. A disabled entry isn't
listed in the Integrations page; e2e tests still install it test-side. Suggested
card copy for its `limitation`: "Waits for the stable ontology domain."

## Using the terms and the resolver from a plugin

Plugins **bundle** both at build time, by relative import from the repository;
they are not vendored or published to npm. `terms.mjs` holds release v1;
every later release has its own module (`terms-v2.mjs`, ...), so a new release
never changes the bytes of an older one and the published
`apps/<id>/<version>/ui.js` of the plugins that bundle `terms.mjs` stay
reproducible. Import a class from the module of the release that introduced it:

```ts
// integrations/<plugin>/app/view.ts
import { classes, properties } from '../../../ontology-kit/terms.mjs';
import { createResolver } from '../../../ontology-kit/resolver.mjs';

const fields = createResolver({ classes: [classes['time-entry-v1']] });
const { rowClass } = await store.getData();
if (!fields.accepts(rowClass)) return showNotForThisTable();
const { values, complete, missing } = fields.read(row.props, rowClass);
const start = values[properties['work-start'].subject];
```

- esbuild inlines both files into `plugin.js`/`ui.js`, so the bundle carries
  the subjects and the gate sees them. Types come from the `.d.mts` files next
  to them.
- Add `"ontology-kit/**"` to the plugin's lane `paths` in
  `integrations/lanes.json`, so a change here reruns that plugin's lane.
- A build needs `ontology-kit/` at `../ontology-kit` relative to
  `integrations/`, which it is in this repository and in CI (the whole repo is
  checked out and `browser/` is symlinked in by `link-atomic-server.mjs`). A
  copy of `integrations/` alone, for example into an atomic-server checkout,
  needs `ontology-kit/` copied next to it.

The resolver is strict (#177 decision 1):

- `accepts(rowClass)` is true only for exactly one of the given class subjects,
  or a class a registered lens maps from. No shortname, name or datatype
  matching, and no column guessing.
- `read(row, rowClass)` returns the class's fields present in the row, by exact
  property subject, and `missing`/`complete` for its required ones, so the view
  shows an incomplete row instead of skipping it; `incompleteNote(missing,
labels)` gives the note to show ("Incomplete: missing Name and Day"). Present
  means neither undefined, null nor the empty string. At the pin the server
  refuses a commit that lacks a required property of the row's class
  (`lib/src/resources.rs` `check_required_props`, presence only), so on that
  host `missing` is non-empty only for an empty string (calendar, issue-tracker
  and the Todoist app show such a row), a lensed row, or a class the server
  could not check; a required date or timestamp cannot be empty there.
- `write(patch, rowClass, row)` refuses a property that isn't a field of the
  shared class, and returns the patch to save.
- **Lens hooks:** `lenses: [{ from, to, read(row), write?(patch, row) }]` maps
  rows of another class (say a Time tracker template table) onto a shared
  class, in code, per source shape. This is where a Devonian lens plugs in.
  Whether the lensed side is materialized or computed, and with which grant a
  lens writes back, is #177 Q14 and not decided. A catalog lens between two
  classes becomes such a hook with `resolverLens(file)` from `lens.mjs`.

## The lens catalog

`ontology-kit/lenses.json` defines the shared lens catalog (Q-089), and
`build` publishes it under `ontology/lenses/` next to the terms, with the
same immutability and base handling. Format, versioning, review and the
four release 1 lenses: [LENSES.md](LENSES.md).

## Plugin e2e tests and the published subjects

A plugin's e2e uses the real published subjects, and the pinned atomic-server
and the browser fetch them from GitHub Pages themselves, as in production.
Nothing rewrites a bundle, and the dev-server's `/ontology/` copy is not used
by plugin e2e tests. The timesheets, issue-tracker, Todoist and money lanes
run this way.

- **Why not rewrite subjects in the dev-server, as it does for
  `app-module`?** A bundle with rewritten subjects is not the published
  bundle: its integrity hash changes, so the dev-server would have to
  recompute the catalog's `app-module-integrity`, and CI's hosting-surface
  check (byte-identical `apps/*/*/ui.js` and `plugin.js`) would need an
  exception. The test would then no longer install exactly the bytes users
  get.
- **What the real URLs cost:** network access to `https://ontola.github.io`
  from the machine that runs the lane (CI runners and the build VPS have it;
  a Claude Code cloud session is not verified), and a term is usable in an
  e2e only once it is on `main` and Pages serves it. So a new class version
  lands in its own pull request first (`build`, `check`,
  `ontology-published.yml`), and the plugin slice that uses it follows.
  Published terms never change, so a test can never see a different version
  of a term than the one it bundles.
- **Fail early:** in `beforeAll`, check that Pages serves the terms the test
  uses with the committed bytes, and fail with a message that says what to
  do (`served.mjs`):

  ```ts
  test.beforeAll(async () => {
    const served = await import('../../../ontology-kit/served.mjs' as string);
    const problems = await served.servedProblems(
      served.classTermPaths('bank-transaction-v1'),
    );
    if (problems.length) throw new Error(served.notServedMessage(problems));
  });
  ```

  The same check from a shell: `node ontology-kit/served.mjs
classes/bank-transaction-v1`, or with no argument for every term file.

## Not verified

- A cold browser, or a term the server first uses, while Pages is down: spike
  S1 found both fail (#177 H1).
- `createApp({ rowClass })` with these subjects (#177 S4, first half): no
  plugin passes a row class; the catalog install path can't (#177 H2). A
  sandbox importer's `destination` cannot name one either: the pinned
  manifest validators refuse `subject` there (money 0.4.0 therefore keeps
  its importer's drive-local class and has its drive app write
  `bank-transaction-v1` rows itself).
- Any Devonian lens against a live drive (#177 S5). Money's lens from its
  importer's class to `bank-transaction-v1` is plain code in
  `integrations/money/app/rows.ts`, exercised by its e2e.
