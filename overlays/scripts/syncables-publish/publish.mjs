#!/usr/bin/env node
// Publishes term files (Syncables, Atomic Education) to an AtomicServer,
// add-only.
//
//   node publish.mjs <dir>... [--dry-run]
//
// Environment:
//   ATOMIC_SERVER_URL    the server to write to, e.g. https://atomicdata.dev
//   ATOMIC_PARENT        subject of the folder resource the terms go under
//   ATOMIC_AGENT_SECRET  secret of an agent with `append` on ATOMIC_PARENT
//
// Every resource in each <dir> (JSON-AD files, index.json skipped) is created on
// the server if its subject is unused there. A subject that already exists is
// compared with the file: equal is fine, different fails the run. Nothing on
// the server is ever changed or deleted; the server enforces that too (a
// genesis commit for an existing subject is refused, and `append` gives no
// right to edit). Resources without a `parent` (the ontologies themselves)
// get ATOMIC_PARENT as their parent.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PARENT = 'https://atomicdata.dev/properties/parent';
const IS_A = 'https://atomicdata.dev/properties/isA';
const SHORTNAME = 'https://atomicdata.dev/properties/shortname';

// The datatypes of the core properties the term files use, so creating a
// term never has to look its properties up first.
const P = 'https://atomicdata.dev/properties/';
const D = 'https://atomicdata.dev/datatypes/';
export const CORE_DATATYPES = {
  [`${P}shortname`]: `${D}slug`,
  [`${P}name`]: `${D}string`,
  [`${P}description`]: `${D}markdown`,
  [`${P}datatype`]: `${D}atomicURL`,
  [`${P}classtype`]: `${D}atomicURL`,
  [`${P}requires`]: `${D}resourceArray`,
  [`${P}recommends`]: `${D}resourceArray`,
  [`${P}classes`]: `${D}resourceArray`,
  [`${P}properties`]: `${D}resourceArray`,
  [`${P}allowsOnly`]: `${D}resourceArray`,
  [`${P}constraints`]: `${D}json`,
};

/** Every resource in the JSON-AD files under `dirs`, keyed by subject. */
export function readTerms(...dirs) {
  const terms = new Map();
  const files = dirs.flatMap(dir =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name !== 'index.json')
      .map(entry => join(entry.parentPath, entry.name))
      .sort(),
  );

  for (const file of files) {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));

    for (const resource of Array.isArray(parsed) ? parsed : [parsed]) {
      const subject = resource['@id'];

      if (typeof subject !== 'string') {
        throw new Error(`${file}: a resource without @id`);
      }

      const seen = terms.get(subject);

      if (seen && stableJson(seen.resource) !== stableJson(resource)) {
        throw new Error(
          `${subject} differs between ${seen.file} and ${file}`,
        );
      }

      if (!seen) terms.set(subject, { resource, file });
    }
  }

  return terms;
}

/**
 * The resources to publish, parents before children, each with the
 * properties it should have on the server.
 */
export function plan(terms, rootParent) {
  const ordered = [];
  const placed = new Set();

  const place = (subject, path = []) => {
    if (placed.has(subject)) return;

    if (path.includes(subject)) {
      throw new Error(`parent cycle: ${[...path, subject].join(' -> ')}`);
    }

    const { resource } = terms.get(subject);
    const parent = resource[PARENT];

    if (parent && terms.has(parent)) place(parent, [...path, subject]);

    const propVals = { ...resource };
    delete propVals['@id'];
    propVals[PARENT] = parent ?? rootParent;
    ordered.push({ subject, propVals, rooted: !parent });
    placed.add(subject);
  };

  for (const subject of terms.keys()) place(subject);

  return ordered;
}

/** Properties in `want` whose value on the server differs. */
export function drift(want, have) {
  return Object.keys(want).filter(
    prop => stableJson(normalize(want[prop])) !== stableJson(normalize(have[prop])),
  );
}

// An empty array and a missing value mean the same to a reader.
function normalize(value) {
  return Array.isArray(value) && value.length === 0 ? undefined : value;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;

  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value) ?? 'undefined';
}

/** The resource as JSON-AD from the server, or undefined when it has none. */
// A server answers an https subject only on its own domain, at its path; an
// `atomic:` subject through /resource.
async function fetchExisting(serverUrl, subject) {
  const url = /^https?:\/\//.test(subject)
    ? `${serverUrl}${new URL(subject).pathname}`
    : `${serverUrl}/resource?subject=${encodeURIComponent(subject)}`;
  const res = await fetch(url, { headers: { Accept: 'application/ad+json' } });

  if (res.status === 404) return undefined;

  if (!res.ok) {
    throw new Error(`GET ${subject}: HTTP ${res.status} ${await res.text()}`);
  }

  return res.json();
}

async function publish(dirs, { dryRun }) {
  const serverUrl = requireEnv('ATOMIC_SERVER_URL').replace(/\/$/, '');
  const rootParent = requireEnv('ATOMIC_PARENT');
  const items = plan(readTerms(...dirs), rootParent);

  let store;

  if (!dryRun) {
    const { Agent, Store } = await import('@tomic/lib');
    const agent = await Agent.fromSecret(requireEnv('ATOMIC_AGENT_SECRET'));
    store = new Store({
      serverUrl,
      agent,
      inMemory: true,
      requireOnlineWrites: true,
    });
  }

  const created = [];
  const unchanged = [];
  const drifted = [];

  for (const { subject, propVals, rooted } of items) {
    const existing = await fetchExisting(serverUrl, subject);

    if (existing) {
      // A rooted term's parent is wherever this run put it first; moving it
      // later is a writer's job, not a reason to fail.
      const want = { ...propVals };
      if (rooted) delete want[PARENT];
      const props = drift(want, existing);

      if (props.length) drifted.push({ subject, props });
      else unchanged.push(subject);
      continue;
    }

    if (dryRun) {
      created.push(subject);
      continue;
    }

    const { [IS_A]: isA, [PARENT]: parent, ...rest } = propVals;
    const hashed = subject.startsWith('atomic:prop:');
    const resource = await store.newResource({
      subject: hashed ? undefined : subject,
      contentAddressedProperty: hashed,
      did: false,
      parent,
      isA,
      propVals: rest,
      propDatatypes: Object.fromEntries(
        Object.keys(rest).map(prop => {
          const datatype = CORE_DATATYPES[prop];
          if (!datatype) throw new Error(`${subject}: no known datatype for ${prop}`);
          return [prop, datatype];
        }),
      ),
    });

    if (resource.subject !== subject) {
      throw new Error(
        `${subject}: its fields hash to ${resource.subject}, so the file is wrong`,
      );
    }

    const receipt = await resource.saveWithReceipt();

    if (receipt.status !== 'persisted' || receipt.boundary !== 'server-accepted') {
      throw new Error(`${subject}: not accepted by the server (${JSON.stringify(receipt)})`);
    }

    // Read it back: only a resource the server serves counts as published.
    if (!(await fetchExisting(serverUrl, subject))) {
      throw new Error(`${subject}: the server accepted it but does not serve it`);
    }

    // @tomic/lib leaves a resource saved under a caller-chosen subject marked
    // `new`, which would queue its children behind it for ever.
    resource.new = false;
    created.push(subject);
    console.log(`created ${subject}`);
  }

  console.log(
    `${created.length} ${dryRun ? 'to create' : 'created'}, ${unchanged.length} already published and equal, ${drifted.length} different on the server`,
  );

  for (const { subject, props } of drifted) {
    console.error(`::error::${subject} differs on the server in ${props.join(', ')}`);
  }

  if (drifted.length) process.exitCode = 1;
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dirs = args.filter(arg => !arg.startsWith('--'));

  if (!dirs.length) {
    console.error('usage: node publish.mjs <dir>... [--dry-run]');
    process.exit(2);
  }

  await publish(dirs, { dryRun: args.includes('--dry-run') });
  // The store keeps a WebSocket open.
  process.exit(process.exitCode ?? 0);
}
