# syncables-publish

Pushes the Syncables term files (`ontology/syncables/v1`) to an AtomicServer,
add-only, from `.github/workflows/syncables-ontology-atomic.yml`.

```sh
npm ci
ATOMIC_SERVER_URL=https://atomicdata.dev \
ATOMIC_PARENT=<folder subject> \
ATOMIC_AGENT_SECRET=<secret> \
  node publish.mjs ../../../ontology/syncables/v1 [--dry-run]
node --test
```

- A term whose subject the server does not serve is created with a genesis
  commit, then read back. A term the server already serves must equal the
  file, or the run fails and names the properties that differ. Nothing is
  changed or deleted.
- The per-provider ontologies have no `parent` in the files; they get
  `ATOMIC_PARENT`. Their `parent` is not compared afterwards, so a writer of
  the folder may move them.
- The agent needs only `append` on `ATOMIC_PARENT`. With that, the server
  refuses edits and genesis commits on existing subjects.
- A server stores an `https` subject only when it is that subject's own
  host, so for `https://atomicdata.dev/syncables/...` the server must be
  atomicdata.dev itself (or a local one started with
  `--domain atomicdata.dev`).

Not verified yet: a run against the real atomicdata.dev.
