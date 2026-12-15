# Syncables drive app

Syncs a provider collection from the integration catalog into an Atomic
table. It runs as a drive app: one ES module in a null-origin AppFrame, with
`view({ root, store })` as its entry point, and every provider call goes
through the host's `store.proxy`.

This code used to be the built-in Syncables app in atomic-server
(ontola/atomic-server#2865, `browser/data-browser/src/chunks/PluginRuns`).
It moves here so that atomic-server keeps only generic plugin machinery.

## State of the move

Moved, unchanged apart from imports:

| File                                                                                                                      | Was                                                         |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `app/src/builtinSyncApp.ts`                                                                                               | `PluginRuns/builtinSyncApp.ts`, the frame module            |
| `app/src/builtinSyncIdentity.ts`, `builtinSyncFlatState.ts`, `builtinSyncReferenceIdentity.ts`, `syncablePageProgress.ts` | the same names in `PluginRuns/`                             |
| `app/src/syncableSource.ts`                                                                                               | `PluginRuns/syncableSource.ts`                              |
| `app/src/sourceKey.ts`, `parseSourceKey.ts`                                                                               | `helpers/syncableMetadata/`                                 |
| `app/src/hostTypes.ts`                                                                                                    | type declarations the module imported from the data browser |
| `app/src/util.ts`                                                                                                         | `isPlainObject` (`@tomic/lib`) and `isHttpsOrLoopback`      |

Their tests came along and pass here.

Still to move, in this order:

1. **Context.** Done for a collection table. `app/src/context.ts` prepares
   the module's `SyncAppContext` in the frame: the table's source binding
   from `store.getData()` and `store.getResource()`, the API document from
   `store.proxy.document()` (ontola/atomic-server#2955, parsed here as
   YAML), the schema from the published terms, and the saved filter
   (`app/src/rules.ts`). `app/src/main.ts` is the entry point. In #2865 each
   saved filter opened as its own table tab; here one view serves the table,
   remembers the chosen filter as a browser-local preference, and offers a
   choice when there are several. On the app's own page (no table),
   `main.ts` lists the proxy's services with `store.proxy.platforms()`
   (#2955), remembers the chosen one, and opens the module's platform page
   for it (`preparePlatformContext`). Each connected account is a table the
   module makes under the app (kind `principal`), not a drive app of its own
   as in #2865: the host refuses a drive app's writes outside its own
   resources, so `principalApps` stays empty here. Still missing: flat
   adoption, and live invalidation of a resolved filter (the
   module re-reads the filter before each write instead).
2. **Execution.** `store.execution('start' | 'state' | 'cancel')` runs a
   sync in a background frame that outlives the page. That is generic (any
   app may want it), so it becomes an atomic-server PR without Syncables
   names. Until a host has it, `main.ts` runs the sync in the view's own
   frame, one run at a time; closing the view stops it.
3. **Table UI.** The collection view, filter bar and record actions, which
   were React components inside TablePage.
4. **Sync tab and catalog entry.** Decided by Michiel (15 Dec 2026): the
   table's own properties decide whether a sync tab shows. The app creates
   each table it sets up with a `Sync` View in `table-views` whose
   `view-kind` is the app's subject, which a develop host renders as this
   app; owning a provider row class never adds a sync tab by itself.
   `store.getData()` also names that View with ontola/atomic-server#2963.
   Still to do: the catalog entry.
5. **Terms.** Done in this package: it reads only the
   `https://atomicdata.dev/syncables/v1` ids from ontology/syncables (#776).
   Drives with older drive-local bindings need a migration or a fresh setup.

Until 1 and 2 are done, this module does not run against an atomic-server
`develop` host, so the lane has `typecheck` and `unit` tiers only.

## Commands

```sh
node integrations/tooling/link-atomic-server.mjs   # once per pin, see AGENTS.md
cd integrations/syncables/app && pnpm install --frozen-lockfile
node integrations/tooling/run-lane.mjs syncables --tier typecheck
node integrations/tooling/run-lane.mjs syncables --tier unit
node integrations/syncables/app/build.mjs           # dist/ui.js, 254,445 bytes minified (2026-12-15)
```
