# Collection view catalog

GitHub Pages serves this catalog at `/views/catalog.json`. It is separate from the integration catalog. Issues, Kanban, Calendar, Timeline, Timer, and Dashboard render through the collection profile of Atomic AppFrame. The Table view is part of Atomic Server.

## Bindings and setup

Bindings are named roles. `match` is a list of alternatives, and each alternative checks every field it specifies. Datatypes use the names `resource-array`, `date`, `timestamp`, and `boolean`. `classType` is the canonical Atomic class URL. Matching tests `shortnamePrefixes` against the start of the property shortname.

A valid saved binding takes precedence. An `explicitMatch` predicate is eligible only for a saved binding. Different roles must bind different properties. `createIfMissing` declares a possible setup action. The host checks permissions and runs setup after the person selects the view. Discovery evaluates schemas on the device and never sends them to the catalog server. Dashboards use the existing Atomic Dashboard resource.

### Publishing another read-only view

Use Timeline as a minimal example. Pick a unique lowercase id with letters, digits and hyphens, beginning with a letter. Set `type` to `collection-view` and `readOnly` to `true`. Declare one to eight roles in `bindings`, each with only a `match` list. Each role needs its own existing column. Omit setup, related resources and layout. The host offers matching entries through Apps, Add view and the assistant without a new built-in kind.

The host asks the person to approve the fields before loading the module. `await store.collection.snapshot()` returns `locale`, `bindings`, `canWrite: false` and filtered `rows`. Each row contains its subject, title, `canWrite: false` and only the bound properties in `props`. Use `store.collection.open(row.subject)` to open a member and `store.collection.subscribe(refresh)` to listen for changes. Return a cleanup function from `view` to unsubscribe. Publish the release with its digest and keep older releases available for saved views.

## Bundles

Each `bundle` identifies an immutable release by `version`, same origin `url`, and the lowercase hex `sha256` of the exact JavaScript bytes. Publish changed releases at new URLs. Include supported prior bundle references in the entry’s optional `releases` array to keep those saved views on their pinned version. Each module exports `async function view({ root, store })`. Build any required dependencies into that module. Rebuild Calendar with `npm ci && npm run build` in `views/calendar`.

Run `node views/check.mjs` to verify all declared modules and their hashes.

Atomic checks each bundle before sending it into an opaque origin iframe. A digest verifies bytes against the configured catalog. Only configure catalogs whose maintainers you trust. The iframe has no direct Store or signing keys. The collection API exposes the selected table's filtered rows and only allows authorized operations on that scope. Browser sandboxing limits script access and network requests, but does not prevent an iframe from initiating navigation within its own rectangle.

If the catalog or module is unavailable, the host can use the built-in renderer during migration.

### Timeline

Timeline is a read-only collection view. It requires a host that supports external read-only views and an existing date or timestamp column. The host supplies the filtered rows and the selected property in `bindings.date`. Timeline orders them from earliest to latest, groups them by month and day and shows 80 at a time. Dates stay on their calendar day. Timestamps use the viewer’s local time. Missing or invalid values appear under **No date**.

Select a row to open the existing resource. With a row focused, use ↑ and ↓ to move, Home and End to jump to the first and last controls, and Enter or Space to activate. **Show more** reveals the next group without changing the table. The view requests a fresh snapshot whenever the host reports changes.

Run `node --test views/timeline.test.mjs` to check the binding contract and date handling. The same tests run in `node views/check.mjs`.

### Timer

The Timer grid bundles `@tomic/table` and `@tomic/ui` from Atomic Server commit [`28f7dc45`](https://github.com/ontola/atomic-server/commit/28f7dc45cf35dc77fae87d2c0da9dd7fa3a6f2bf). Build those packages with `pnpm --dir ../atomic-server/browser --filter @tomic/table... run build`, then run `node views/timer/build.mjs` from this repository. Set `ATOMIC_SERVER_CHECKOUT` if the checkout is elsewhere. The bundle's `timer-grid` layout selects the host bridge for saved columns and totals.

## Related resources

A bundle can declare reverse relations under `bundle.related`. The key is the name the view uses. Each relation names the property on the related resource that points to the table row, the required class, and the fields to return. For example, Issues uses `comments` with the `about` property and `Message` class. The table’s resolved row class and active collection determine the source scope, so a table with a custom issue schema can use the same declaration.

- `store.collection.related(name, rowSubject, { cursor, limit })` returns `{ items, nextCursor }`. Each entry includes a subject, creation time, and the declared fields. Pass the returned cursor to read the next page.
- `store.collection.relatedSummary(name, rowSubjects)` returns a count for each row in a batch of up to 32. Atomic’s logical Message relation also returns the native device-local unread indicator and merges legacy Messages with ChatLog entries.

The host checks membership in the active collection, the related resource’s class and link, and read permissions in the table’s drive. Declarations apply to the selected bundle release. Use the existing collection subscription to refresh after changes.
