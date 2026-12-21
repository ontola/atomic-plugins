#!/usr/bin/env node
// Publishes the Syncables terms (ontology/syncables/v1) on atomicdata.dev,
// add-only: a term that atomicdata.dev already serves is never sent again, so
// nothing published is ever changed or deleted. Runs from
// .github/workflows/publish-syncables-terms.yml after a merge to main.
//
//   node ontology-kit/publish-syncables.mjs [--dry-run] [--server <url>]
//   node ontology-kit/publish-syncables.mjs setup --publisher <agent> [--drive <url>] [--adopt]
//   node ontology-kit/publish-syncables.mjs keygen
//
// Publishing reads every Ontology document listed in `core/index.json` and
// `index.json` (each holds an Ontology, its Class and its Properties), GETs
// each term from the server, and POSTs the missing ones of each document to
// the server's `/import` endpoint with `parent` set to the publish folder
// `https://atomicdata.dev/syncables/v1`. The server signs the commits and
// checks the rights of the agent that signed the request
// (ATOMICDATA_PUBLISH_AGENT_SECRET). That agent holds only `append` on the
// folder: it may add terms under it but write none, so the server enforces
// add-only as well. An Ontology has no `parent` in its file; the import puts
// it under the folder. Its Class and Properties keep their own `parent`
// (the Ontology), which is part of an `atomic:prop:` hash.
//
// `setup` is the one-time step that creates the folder (see the README,
// "Publishing on atomicdata.dev"); `keygen` prints a new agent secret.
//
// No dependencies: Node 22's fetch and Ed25519 in node:crypto.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ORIGIN = 'https://atomicdata.dev';
export const NAMESPACE = `${ORIGIN}/syncables/v1/`;
/** The folder resource the publish agent may append to. */
export const FOLDER = `${ORIGIN}/syncables/v1`;
export const PUBLIC_AGENT = `${ORIGIN}/agents/publicAgent`;
const P = `${ORIGIN}/properties/`;
const PARENT = `${P}parent`;
const PROPERTY = `${ORIGIN}/classes/Property`;
const ROOT = resolve(
  fileURLToPath(new URL('..', import.meta.url)),
  'ontology/syncables/v1',
);
const JSON_AD = 'application/ad+json';

/**
 * The Ontology documents to publish, in order: `core/index.json` first, then
 * `index.json`, each in its own key order. A term listed in an earlier
 * document is not listed again. Throws on any file that does not have the
 * shape the generator writes.
 */
export async function readDocuments(root = ROOT) {
  const read = async path =>
    JSON.parse(await readFile(resolve(root, path), 'utf8'));
  const platforms = [
    ['core', await read('core/index.json')],
    ...Object.entries(await read('index.json')),
  ];
  const seen = new Set();
  const documents = [];

  for (const [platform, resources] of platforms) {
    if (!/^[a-z0-9-]+$/.test(platform)) {
      throw new Error(`Invalid platform id ${JSON.stringify(platform)}`);
    }

    for (const [name, entry] of Object.entries(resources)) {
      for (const id of [entry.ontology, entry.class]) {
        if (typeof id !== 'string' || !id.startsWith(NAMESPACE)) {
          throw new Error(`${platform}/${name}: ${id} is outside ${NAMESPACE}`);
        }
      }

      const path = entry.ontology.slice(NAMESPACE.length);

      if (!new RegExp(`^${platform}/[a-z0-9-]+$`).test(path)) {
        throw new Error(`${platform}/${name}: unexpected path ${path}`);
      }

      const terms = await read(path);

      if (!Array.isArray(terms) || terms[0]?.['@id'] !== entry.ontology) {
        throw new Error(`${path} does not start with ${entry.ontology}`);
      }

      if (terms[1]?.['@id'] !== entry.class) {
        throw new Error(`${path} does not hold ${entry.class} second`);
      }

      const fresh = [];

      for (const term of terms) {
        const id = term['@id'];

        if (!isTermId(id)) {
          throw new Error(`${path}: ${id} is outside ${NAMESPACE}`);
        }

        if (seen.has(id)) continue;
        seen.add(id);
        fresh.push(term);
      }

      documents.push({ path, terms: fresh });
    }
  }

  return documents;
}

/** A Syncables term: an id in the namespace, or a Property hash. */
export function isTermId(id) {
  return (
    typeof id === 'string' &&
    (id.startsWith(NAMESPACE) || /^atomic:prop:[0-9a-f]{64}$/.test(id))
  );
}

/**
 * Where to GET `id` on `server`. An https term is served at its own path; an
 * `atomic:prop:` id at `/<id>`, the path form atomic-server reads.
 */
export function termUrl(id, server = ORIGIN) {
  const base = server.replace(/\/+$/, '');
  if (id.startsWith(`${ORIGIN}/`)) return base + id.slice(ORIGIN.length);

  return `${base}/${id}`;
}

/**
 * The add-only plan. `published` maps every term id to the JSON-AD object the
 * server serves, or `null` when it serves none. Returns, per document, only
 * the terms to create, in file order (an Ontology before its Class and
 * Properties, as the import needs a parent stored first), and every
 * published term whose values differ from the file. A difference is reported
 * and never sent.
 */
export function plan(documents, published) {
  const create = [];
  const drift = [];
  let existing = 0;

  for (const { path, terms } of documents) {
    const missing = [];

    for (const term of terms) {
      const id = term['@id'];

      if (!published.has(id)) {
        throw new Error(`No lookup result for ${id}`);
      }

      const served = published.get(id);

      if (served === null) {
        missing.push(term);
        continue;
      }

      existing++;
      const keys = differingKeys(term, served);
      if (keys.length > 0) drift.push({ id, keys });
    }

    if (missing.length > 0) create.push({ path, terms: missing });
  }

  return { create: parentsFirst(create), existing, drift };
}

/**
 * A term is listed in the first document that names it, which is not always
 * the document of its parent (a core Property can sit in another core
 * Ontology's file). A term whose parent is created in a later batch moves
 * to the end of that batch, so every parent is stored before its children.
 */
function parentsFirst(batches) {
  const batchOf = new Map();
  batches.forEach((batch, i) =>
    batch.terms.forEach(t => batchOf.set(t['@id'], i)),
  );

  for (let moved = true; moved; ) {
    moved = false;

    for (const [i, batch] of batches.entries()) {
      for (const term of [...batch.terms]) {
        const target = batchOf.get(term[PARENT]);
        if (target === undefined || target <= i) continue;
        batch.terms.splice(batch.terms.indexOf(term), 1);
        batches[target].terms.push(term);
        batchOf.set(term['@id'], target);
        moved = true;
      }
    }
  }

  return batches.filter(batch => batch.terms.length > 0);
}

/**
 * The properties of `term` whose value `served` does not have. Only the
 * file's own properties are compared: the server adds its own (`read`,
 * `lastCommit`, `createdAt`, ...), and the import gives an Ontology its
 * `parent`. Spellings that name the same thing compare equal (`did:ad:` and
 * `atomic:`, `http` and `https` for atomicdata.dev).
 */
export function differingKeys(term, served) {
  const keys = [];

  for (const [key, value] of Object.entries(term)) {
    if (key === '@id') continue;
    if (!(key in served) || !sameValue(value, served[key])) keys.push(key);
  }

  return keys;
}

function sameValue(a, b) {
  return canonical(a) === canonical(b);
}

function canonical(value) {
  const walk = v => {
    if (typeof v === 'string') {
      return v
        .replace(/^did:ad:/, 'atomic:')
        .replace(/^http:\/\/atomicdata\.dev\//, `${ORIGIN}/`);
    }

    if (Array.isArray(v)) return v.map(walk);

    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map(k => [k, walk(v[k])]),
      );
    }

    return v;
  };

  return JSON.stringify(walk(value));
}

/**
 * The POST bodies for one batch: its Ontologies and Classes, then its
 * Properties. atomic-server's import moves every Property to the front of
 * the array it is given (so other resources can use it), which would store a
 * Property before the Ontology that is its parent; two requests keep the
 * parent first.
 */
export function importParts(terms) {
  const isProperty = t => (t[`${P}isA`] ?? []).includes(PROPERTY);

  return [terms.filter(t => !isProperty(t)), terms.filter(isProperty)].filter(
    part => part.length > 0,
  );
}

// --- Agents and request signing -------------------------------------------

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Reads an Atomic agent secret (base64 of `{"privateKey", "subject"}`, as
 * the data browser exports it, or that JSON itself). The subject must be the
 * key's own `atomic:agent:` / `did:ad:agent:` identifier.
 */
export function agentFromSecret(secret) {
  const raw = String(secret ?? '').trim();
  if (!raw) throw new Error('Empty agent secret');
  let parsed;

  try {
    parsed = JSON.parse(
      raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'),
    );
  } catch {
    throw new Error('Invalid agent secret: not base64 of a JSON object');
  }

  if (typeof parsed?.privateKey !== 'string') {
    throw new Error('Invalid agent secret: no privateKey');
  }

  const seed = Buffer.from(parsed.privateKey, 'base64');

  if (seed.length !== 32) {
    throw new Error('Invalid agent secret: privateKey is not 32 bytes');
  }

  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const ownKey = createPublicKey(privateKey)
    .export({ format: 'jwk' })
    .x.replace(/=+$/, '');
  // The key as the secret's subject spells it: grants name an agent by that
  // exact string (an old `https://host/agents/<key>` agent keeps its
  // standard base64), so the request must too.
  const claimed = String(parsed.subject ?? '').match(
    /^(?:atomic:agent:|did:ad:agent:|https?:\/\/[^/]+\/agents\/)(.+)$/,
  );

  if (parsed.subject && !claimed) {
    throw new Error(`Invalid agent secret: ${parsed.subject} is not an agent`);
  }

  const publicKey = claimed ? claimed[1] : ownKey;

  if (
    !Buffer.from(publicKey, 'base64').equals(Buffer.from(ownKey, 'base64url'))
  ) {
    throw new Error(
      `Invalid agent secret: subject ${parsed.subject} is not this key's (atomic:agent:${ownKey})`,
    );
  }

  const subject = `atomic:agent:${publicKey}`;

  return { privateKey, publicKey, subject };
}

/** A new agent: its secret, in the data browser's format, and subject. */
export function newAgent() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const agent = agentFromSecret(
    JSON.stringify({ privateKey: seed.toString('base64') }),
  );
  const secret = Buffer.from(
    JSON.stringify({
      privateKey: seed.toString('base64'),
      subject: agent.subject,
    }),
  ).toString('base64');

  return { secret, subject: agent.subject };
}

/**
 * Version 2 request-signature headers (atomic-server's
 * `request_signature_message_v2`): they cover the method, the full URL as
 * the server rebuilds it from its own origin, the time and the body.
 */
export function signedHeaders(agent, method, url, body = '', now = Date.now()) {
  const digest = createHash('sha256').update(body).digest('hex');
  const message = [
    'atomic-request-v2',
    method.toUpperCase(),
    new URL(url).href,
    String(now),
    digest,
  ].join('\n');

  return {
    'x-atomic-public-key': agent.publicKey,
    'x-atomic-signature': b64url(
      sign(null, Buffer.from(message), agent.privateKey),
    ),
    'x-atomic-timestamp': String(now),
    'x-atomic-agent': agent.subject,
    'x-atomic-signature-version': '2',
  };
}

// --- Talking to the server ------------------------------------------------

/** The JSON-AD `server` serves for `id`, or `null` on a 404. Throws otherwise. */
export async function lookup(id, server, fetchImpl = fetch) {
  const url = termUrl(id, server);
  const response = await fetchImpl(url, { headers: { accept: JSON_AD } });
  if (response.status === 404) return null;
  const text = await response.text();

  if (!response.ok) {
    throw new Error(
      `GET ${url}: HTTP ${response.status}: ${text.slice(0, 300)}`,
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GET ${url}: not JSON-AD: ${text.slice(0, 300)}`);
  }
}

/** Looks every id up, a few at a time. The first failure stops it. */
export async function lookupAll(ids, server, fetchImpl = fetch, parallel = 8) {
  const results = new Map();
  let next = 0;

  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      results.set(id, await lookup(id, server, fetchImpl));
    }
  };

  await Promise.all(Array.from({ length: parallel }, worker));

  return results;
}

/**
 * POSTs `resources` to `/import` with `parent`, signed by `agent`. `origin`
 * is the server's own origin, which it signs requests against; `server` is
 * where the request goes (the same, except when testing a local server).
 */
export async function importResources(
  { server, origin, agent, parent, overwriteOutside = false },
  resources,
  fetchImpl = fetch,
) {
  let query = `?parent=${encodeURIComponent(parent)}`;
  if (overwriteOutside) query += '&overwrite-outside=true';
  const path = `/import${query}`;
  const body = JSON.stringify(resources);
  const url = server.replace(/\/+$/, '') + path;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      accept: JSON_AD,
      'content-type': JSON_AD,
      ...signedHeaders(agent, 'POST', origin + path, body),
    },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `POST ${url}: HTTP ${response.status}: ${text.slice(0, 1000)}`,
    );
  }
}

// --- Commands -------------------------------------------------------------

function parseArgs(argv) {
  const args = { command: 'publish', flags: {} };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) args.command = rest.shift();

  while (rest.length > 0) {
    const flag = rest.shift();
    if (!flag.startsWith('--')) throw new Error(`Unexpected argument ${flag}`);
    const name = flag.slice(2);
    if (['dry-run', 'adopt'].includes(name)) args.flags[name] = true;
    else if (
      ['server', 'origin', 'publisher', 'drive', 'root'].includes(name)
    ) {
      const value = rest.shift();
      if (!value) throw new Error(`${flag} needs a value`);
      args.flags[name] = value;
    } else throw new Error(`Unknown flag ${flag}`);
  }

  return args;
}

function secretFromEnv(name) {
  const secret = process.env[name];
  if (!secret) throw new Error(`Set ${name} to the agent secret`);

  return agentFromSecret(secret);
}

async function publish({ flags }, log) {
  const server = flags.server ?? ORIGIN;
  const origin = flags.origin ?? ORIGIN;
  const documents = await readDocuments(flags.root ?? ROOT);
  const ids = documents.flatMap(d => d.terms.map(t => t['@id']));
  log(`${ids.length} terms in ${documents.length} Ontology documents`);
  const agent = flags['dry-run']
    ? null
    : secretFromEnv('ATOMICDATA_PUBLISH_AGENT_SECRET');

  const folder = await lookup(FOLDER, server);

  if (folder === null && !flags['dry-run']) {
    throw new Error(
      `${FOLDER} does not exist on ${server}: run the one-time setup first`,
    );
  }

  const result = plan(documents, await lookupAll(ids, server));
  const count = result.create.reduce((n, d) => n + d.terms.length, 0);

  for (const { id, keys } of result.drift) {
    // A published term is immutable: report the difference, never fix it.
    log(
      `::warning::${id} is published with other values for ${keys.join(', ')}; left unchanged`,
    );
  }

  for (const { path, terms } of result.create) {
    log(
      `${flags['dry-run'] ? 'Would create' : 'Creating'} ${terms.length} in ${path}`,
    );
    for (const term of terms) log(`  + ${term['@id']}`);

    if (!flags['dry-run']) {
      for (const part of importParts(terms)) {
        await importResources({ server, origin, agent, parent: FOLDER }, part);
      }
    }
  }

  if (!flags['dry-run'] && count > 0) {
    const created = result.create.flatMap(d => d.terms.map(t => t['@id']));
    const after = await lookupAll(created, server);
    const absent = created.filter(id => after.get(id) === null);

    if (absent.length > 0) {
      throw new Error(`Imported but not served: ${absent.join(', ')}`);
    }
  }

  const verb = flags['dry-run'] ? 'would be created' : 'created';
  const summary =
    `Summary: ${count} ${verb}, ${result.existing} already published, ` +
    `${result.drift.length} published with other values (left unchanged).`;
  log(summary);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const created = result.create.flatMap(d => d.terms.map(t => t['@id']));
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `${summary}\n\n${created.map(id => `- ${id}`).join('\n')}\n`,
    );
  }

  return { ...result, count };
}

async function setup({ flags }, log) {
  const server = flags.server ?? ORIGIN;
  const origin = flags.origin ?? ORIGIN;
  const drive = flags.drive ?? origin;
  if (!flags.publisher) throw new Error('setup needs --publisher <agent>');
  const publisher = flags.publisher.replace(/^did:ad:agent:/, 'atomic:agent:');

  if (!/^atomic:agent:[A-Za-z0-9_-]{43}$/.test(publisher)) {
    throw new Error(`--publisher ${flags.publisher} is not an agent id`);
  }

  const owner = secretFromEnv('ATOMICDATA_OWNER_SECRET');

  const existing = await lookup(FOLDER, server);

  if (existing === null) {
    const folder = {
      '@id': FOLDER,
      [`${P}isA`]: [`${ORIGIN}/classes/Folder`],
      [`${P}name`]: 'Syncables v1',
      [`${P}description`]:
        'The Syncables terms, generated in ontola/atomic-plugins (`ontology/syncables/v1`) and published here add-only by its `publish-syncables-terms` workflow.',
      [`${P}read`]: [PUBLIC_AGENT],
      [`${P}append`]: [publisher],
    };
    await importResources({ server, origin, agent: owner, parent: drive }, [
      folder,
    ]);
    log(`Created ${FOLDER} under ${drive}, append for ${publisher}`);
  } else {
    const append = existing[`${P}append`] ?? [];
    log(
      `${FOLDER} exists; append: ${append.length ? append.join(', ') : 'none'}`,
    );

    if (
      !append.map(a => a.replace(/^did:ad:/, 'atomic:')).includes(publisher)
    ) {
      throw new Error(
        `${publisher} has no append on ${FOLDER}; add it in the data browser`,
      );
    }
  }

  if (flags.adopt) {
    // Ontologies an earlier publish (atomic-server's startup import) stored
    // without a parent. Moving them into the folder lets the publish agent
    // add terms under them. Only `parent` changes; the import sets the same
    // values the file has.
    const documents = await readDocuments(flags.root ?? ROOT);
    const ontologies = documents
      .map(d => d.terms[0])
      .filter(t => t && !(PARENT in t));
    const served = await lookupAll(
      ontologies.map(t => t['@id']),
      server,
    );
    const orphans = ontologies.filter(t => {
      const s = served.get(t['@id']);

      return s !== null && !(PARENT in s);
    });

    for (const term of orphans) {
      await importResources(
        {
          server,
          origin,
          agent: owner,
          parent: FOLDER,
          overwriteOutside: true,
        },
        [term],
      );
      log(`  moved ${term['@id']} into ${FOLDER}`);
    }

    log(`Adopted ${orphans.length} published Ontologies into ${FOLDER}`);
  }
}

export async function main(argv = process.argv.slice(2), log = console.info) {
  const args = parseArgs(argv);
  if (args.command === 'publish') return publish(args, log);
  if (args.command === 'setup') return setup(args, log);

  if (args.command === 'keygen') {
    const { secret, subject } = newAgent();
    log(`subject: ${subject}`);
    log(`secret:  ${secret}`);

    return;
  }

  throw new Error(`Unknown command ${args.command}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
