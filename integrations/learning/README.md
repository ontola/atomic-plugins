# Atomic Education (`learning`)

A drive app for following a course: maths and physics, music theory, or the
Dutch driving licence (rijbewijs B), with the course content in Dutch. Skills,
lessons and progress are rows of the `skill`, `lesson` and `mastery` classes of
`https://atomicdata.dev/education/v1`
([`ontology/education/v1/`](../../ontology/education/v1/education.json)).
What it does and does not do is in its `integrations/catalog.json` entry.

The source is in `ontola/atomic-education`, which is not public. That
repository builds the module and runs its unit tests. This one holds:

- `apps/learning/<version>/ui.js`, the built modules GitHub Pages serves. A
  published version never changes;
- the `learning` entry in `integrations/catalog.json`;
- `e2e/learning.spec.ts`, which installs that module in a real host.

`apps.mjs` lists the app in `HOSTED_APPS`: it checks the URL, the committed
file, its integrity and that no published version changed, but cannot rebuild
the module from source.

## Releasing

In a checkout of the source repository, bump the version in
`app/package.json`, then:

```sh
npm run release -- <path-to-atomic-plugins>
```

This writes `apps/learning/<version>/ui.js` and the entry's `version`,
`app-module` and `app-module-integrity`. Update the entry's description and
limitation by hand when they changed. Then, here:

```sh
node integrations/tooling/apps.mjs check --published origin/main
node integrations/tooling/run-lane.mjs learning   # e2e: needs the atomic-server build and network
```
