# syncables-publish

Pushes the term files of Syncables (`ontology/syncables/v1`) and Atomic
Education (`ontology/education/v1`) to an AtomicServer, add-only, from `.github/workflows/syncables-ontology-atomic.yml`.

```sh
npm ci
ATOMIC_SERVER_URL=https://atomicdata.dev \
ATOMIC_PARENT=<folder subject> \
ATOMIC_AGENT_SECRET=<secret> \
  node publish.mjs ../../../ontology/syncables/v1 ../../../ontology/education/v1 [--dry-run]
node --test
```

- A term whose subject the server does not serve is created with a genesis
  commit, then read back. A term the server already serves must equal the
  file, or the run fails and names the properties that differ. Nothing is
  changed or deleted.
- `ontology/education/v1/education.json` is a copy of
  `schema/education.ontology.json` in the (private) atomic-education repo.
  Once published it can't change (CI checks that, and the run fails on a
  difference). New terms go in a new file next to it.
- The ontologies themselves have no `parent` in the files; they get
  `ATOMIC_PARENT`. Their `parent` is not compared afterwards, so a writer of
  the folder may move them.
- The agent needs only `append` on `ATOMIC_PARENT`. With that, the server
  refuses edits and genesis commits on existing subjects.
- A server stores an `https` subject only when it is that subject's own
  host, so for `https://atomicdata.dev/syncables/...` the server must be
  atomicdata.dev itself (or a local one started with
  `--domain atomicdata.dev`).

## Taking over from the startup import

Until this runs, atomicdata.dev imports the same files at startup
(atomic-server `server/src/published_vocabularies.rs`). Terms that import
created compare equal here, so the first run only adds what the import lacks
and the import can then be removed. Checked on 22 Dec against a local server
started with `--domain atomicdata.dev` from an atomic-server build that
imports the 1,149 pre-core terms: the first run created the 27 core terms and
found the 1,149 equal; a second run found all 1,176 equal.

Not verified yet: a run against the real atomicdata.dev.
