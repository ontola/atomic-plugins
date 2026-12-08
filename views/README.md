# Collection view catalog

GitHub Pages serves this catalog at `/views/catalog.json`. It is separate from the integration catalog. Issues, Kanban, Calendar, Timer, and Dashboard render through the collection profile of Atomic AppFrame. The Table view is part of Atomic Server.

## Bindings and setup

Bindings are named roles. `match` is a list of alternatives, and each alternative checks every field it specifies. Datatypes use the names `resource-array`, `date`, `timestamp`, and `boolean`. `classType` is the canonical Atomic class URL. Matching tests `shortnamePrefixes` case insensitively.

A valid saved binding takes precedence. An `explicitMatch` predicate is eligible only for a saved binding. Different roles must bind different properties. `createIfMissing` declares a possible setup action. The host checks permissions and runs setup after the person selects the view. Discovery evaluates schemas on the device and never sends them to the catalog server. Dashboards use the existing Atomic Dashboard resource.

## Bundles

Each `bundle` identifies an immutable release by `version`, same origin `url`, and the lowercase hex `sha256` of the exact JavaScript bytes. Publish changed releases at new URLs. Include supported prior bundle references in the entry’s optional `releases` array to keep those saved views on their pinned version. Each module exports `async function view({ root, store })`. Build any required dependencies into that module. Rebuild Calendar with `npm ci && npm run build` in `views/calendar`.

Run `node views/check.mjs` to verify all declared modules and their hashes.

Atomic checks each bundle before sending it into an opaque origin iframe. A digest verifies bytes against the configured catalog. Only configure catalogs whose maintainers you trust. The iframe has no direct Store or signing keys. The collection API exposes the selected table's filtered rows and only allows authorized operations on that scope. Browser sandboxing limits script access and network requests, but does not prevent an iframe from initiating navigation within its own rectangle.

If the catalog or module is unavailable, the host can use the built-in renderer during migration.

### Timer

The Timer grid bundles `@tomic/table` and `@tomic/ui` from Atomic Server commit [`28f7dc45`](https://github.com/ontola/atomic-server/commit/28f7dc45cf35dc77fae87d2c0da9dd7fa3a6f2bf). Build those packages with `pnpm --dir ../atomic-server/browser --filter @tomic/table... run build`, then run `node views/timer/build.mjs` from this repository. Set `ATOMIC_SERVER_CHECKOUT` if the checkout is elsewhere. The bundle's `timer-grid` layout selects the host bridge for saved columns and totals.
