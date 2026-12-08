# Calendar collection view

`view.js` renders the active collection snapshot through the iframe Store API. The view uses the saved `date` binding. It recognizes the Atomic Calendar Day, All day, End day, Start, End, and Recurrence schema fields, including their imported equivalents. Row actions reopen the host's Calendar row editor. TablePage supplies the filtered collection.

The recurrence and civil date logic comes from Atomic Server. The renderer bundles the recurrence engine from the pinned `@tomic/lib` npm release. No dependency is loaded over the network inside the iframe.

From this directory, run `npm ci`, `npm test`, and `npm run build`. The output is `../calendar.js`. After changing the built module, update its SHA-256 digest in the catalog.
