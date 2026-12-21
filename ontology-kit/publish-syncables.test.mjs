import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  agentFromSecret,
  differingKeys,
  importParts,
  isTermId,
  lookup,
  lookupAll,
  newAgent,
  plan,
  readDocuments,
  signedHeaders,
  termUrl,
} from './publish-syncables.mjs';

const NS = 'https://atomicdata.dev/syncables/v1/';
const P = 'https://atomicdata.dev/properties/';
const PROP = `atomic:prop:${'a'.repeat(64)}`;
const PROP2 = `atomic:prop:${'b'.repeat(64)}`;

const ontology = path => ({
  '@id': NS + path,
  [`${P}isA`]: ['https://atomicdata.dev/class/ontology'],
  [`${P}shortname`]: path.replace('/', '-'),
});
const klass = (path, parent) => ({
  '@id': NS + path,
  [`${P}isA`]: ['https://atomicdata.dev/classes/Class'],
  [`${P}parent`]: NS + parent,
  [`${P}shortname`]: 'pet',
});
const prop = (id, parent) => ({
  '@id': id,
  [`${P}isA`]: ['https://atomicdata.dev/classes/Property'],
  [`${P}parent`]: NS + parent,
  [`${P}datatype`]: 'https://atomicdata.dev/datatypes/string',
});

const documents = () => [
  {
    path: 'pets/pet',
    terms: [
      ontology('pets/pet'),
      klass('pets/classes/pet', 'pets/pet'),
      prop(PROP, 'pets/pet'),
    ],
  },
  {
    path: 'pets/owner',
    terms: [ontology('pets/owner'), klass('pets/classes/owner', 'pets/owner')],
  },
];

const served = (term, extra = {}) => ({
  ...term,
  [`${P}read`]: ['https://atomicdata.dev/agents/publicAgent'],
  ...extra,
});

test('nothing published: every term is created, ontology first', () => {
  const docs = documents();
  const published = new Map(
    docs.flatMap(d => d.terms).map(t => [t['@id'], null]),
  );
  const result = plan(docs, published);
  assert.equal(result.existing, 0);
  assert.deepEqual(
    result.create.map(d => d.terms.map(t => t['@id'])),
    [
      [NS + 'pets/pet', NS + 'pets/classes/pet', PROP],
      [NS + 'pets/owner', NS + 'pets/classes/owner'],
    ],
  );
});

test('everything published: nothing is created (a second run is a no-op)', () => {
  const docs = documents();
  const published = new Map(
    docs.flatMap(d => d.terms).map(t => [t['@id'], served(t)]),
  );
  const result = plan(docs, published);
  assert.deepEqual(result.create, []);
  assert.equal(result.existing, 5);
  assert.deepEqual(result.drift, []);
});

test('only the missing terms of a document are sent, never a published one', () => {
  const docs = documents();
  docs[0].terms.push(prop(PROP2, 'pets/pet'));
  const published = new Map(
    docs.flatMap(d => d.terms).map(t => [t['@id'], served(t)]),
  );
  published.set(PROP2, null);
  const result = plan(docs, published);
  assert.deepEqual(
    result.create.map(d => [d.path, d.terms.map(t => t['@id'])]),
    [['pets/pet', [PROP2]]],
  );
  assert.equal(result.existing, 5);
});

test('a published term with other values is reported and not sent', () => {
  const docs = documents();
  const published = new Map(
    docs.flatMap(d => d.terms).map(t => [t['@id'], served(t)]),
  );
  published.set(
    PROP,
    served(docs[0].terms[2], {
      [`${P}datatype`]: 'https://atomicdata.dev/datatypes/integer',
    }),
  );
  const result = plan(docs, published);
  assert.deepEqual(result.create, []);
  assert.deepEqual(result.drift, [{ id: PROP, keys: [`${P}datatype`] }]);
});

test('a term without a lookup result is an error, not a create', () => {
  assert.throws(() => plan(documents(), new Map()), /No lookup result/);
});

test('differingKeys ignores server-added properties and spellings', () => {
  const term = {
    '@id': PROP,
    [`${P}parent`]: NS + 'pets/pet',
    [`${P}requires`]: [PROP2],
    [`${P}constraints`]: { a: 1, b: 2 },
  };
  const published = {
    '@id': PROP,
    [`${P}parent`]: NS + 'pets/pet',
    [`${P}requires`]: [PROP2.replace('atomic:', 'did:ad:')],
    [`${P}constraints`]: { b: 2, a: 1 },
    [`${P}read`]: ['https://atomicdata.dev/agents/publicAgent'],
    [`${P}lastCommit`]: 'atomic:commit:x',
  };
  assert.deepEqual(differingKeys(term, published), []);
  assert.deepEqual(differingKeys(term, { '@id': PROP }), [
    `${P}parent`,
    `${P}requires`,
    `${P}constraints`,
  ]);
});

test('termUrl maps terms onto the server they are looked up on', () => {
  assert.equal(termUrl(NS + 'pets/pet'), NS + 'pets/pet');
  assert.equal(
    termUrl(NS + 'pets/pet', 'http://localhost:9883/'),
    'http://localhost:9883/syncables/v1/pets/pet',
  );
  assert.equal(termUrl(PROP), `https://atomicdata.dev/${PROP}`);
  assert.ok(isTermId(PROP));
  assert.ok(!isTermId('https://example.com/syncables/v1/x'));
  assert.ok(!isTermId('atomic:prop:short'));
});

test('lookup: 404 is missing, other failures stop the run', async () => {
  const reply = (status, body) => async () => new Response(body, { status });
  assert.equal(await lookup(PROP, undefined, reply(404, 'Not found')), null);
  assert.deepEqual(await lookup(PROP, undefined, reply(200, '{"a":1}')), {
    a: 1,
  });
  await assert.rejects(
    lookup(PROP, undefined, reply(500, 'boom')),
    /HTTP 500: boom/,
  );
  await assert.rejects(lookup(PROP, undefined, reply(401, 'no')), /HTTP 401/);
  await assert.rejects(
    lookupAll([PROP, PROP2], undefined, reply(503, 'down')),
    /HTTP 503/,
  );
});

test('agent secrets round-trip and sign v2 request headers', () => {
  const { secret, subject } = newAgent();
  const agent = agentFromSecret(secret);
  assert.equal(agent.subject, subject);
  assert.match(subject, /^atomic:agent:[A-Za-z0-9_-]{43}$/);
  const legacy = Buffer.from(
    JSON.stringify({
      privateKey: JSON.parse(Buffer.from(secret, 'base64').toString())
        .privateKey,
      subject: subject.replace('atomic:', 'did:ad:'),
    }),
  ).toString('base64');
  assert.equal(agentFromSecret(legacy).subject, subject);
  assert.throws(
    () =>
      agentFromSecret(
        JSON.stringify({
          privateKey: Buffer.alloc(32, 1).toString('base64'),
          subject,
        }),
      ),
    /is not this key's/,
  );

  const url = 'https://atomicdata.dev/import?parent=x';
  const headers = signedHeaders(agent, 'post', url, '[]', 1700000000000);
  assert.equal(headers['x-atomic-signature-version'], '2');
  assert.equal(headers['x-atomic-agent'], subject);
  const message = [
    'atomic-request-v2',
    'POST',
    url,
    '1700000000000',
    // sha256("[]")
    '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  ].join('\n');
  const publicKey = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: agent.publicKey },
    format: 'jwk',
  });
  assert.ok(
    verify(
      null,
      Buffer.from(message),
      publicKey,
      Buffer.from(headers['x-atomic-signature'], 'base64url'),
    ),
  );
});

test('readDocuments reads core first and lists a shared term once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'publish-syncables-'));

  const write = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(value));
  };

  const entry = path => ({
    collections: [],
    ontology: NS + path,
    class: NS + path.replace('/', '/classes/'),
  });
  write('core/index.json', { Platform: entry('core/platform') });
  write('index.json', { pets: { pet: entry('pets/pet') } });
  write('core/platform', [
    ontology('core/platform'),
    klass('core/classes/platform', 'core/platform'),
    prop(PROP, 'core/platform'),
  ]);
  write('pets/pet', [
    ontology('pets/pet'),
    klass('pets/classes/pet', 'pets/pet'),
    prop(PROP, 'core/platform'),
  ]);
  const docs = await readDocuments(root);
  assert.deepEqual(
    docs.map(d => [d.path, d.terms.map(t => t['@id'])]),
    [
      [
        'core/platform',
        [NS + 'core/platform', NS + 'core/classes/platform', PROP],
      ],
      ['pets/pet', [NS + 'pets/pet', NS + 'pets/classes/pet']],
    ],
  );

  write('pets/pet', [ontology('pets/other')]);
  await assert.rejects(readDocuments(root), /does not start with/);
});

test('the committed Syncables files read as documents', async () => {
  const docs = await readDocuments();
  assert.ok(docs.length > 0);

  for (const { terms } of docs) {
    for (const term of terms) assert.ok(isTermId(term['@id']), term['@id']);
  }
});

test('a term whose parent is created in a later batch moves after it', () => {
  const core = 'https://atomicdata.dev/syncables/v1/properties/kind';
  const docs = [
    {
      path: 'core/platform',
      terms: [
        ontology('core/platform'),
        { ...prop(core, 'core/principal'), '@id': core },
      ],
    },
    { path: 'core/principal', terms: [ontology('core/principal')] },
  ];
  const published = new Map(
    docs.flatMap(d => d.terms).map(t => [t['@id'], null]),
  );
  const { create } = plan(docs, published);
  assert.deepEqual(
    create.map(d => [d.path, d.terms.map(t => t['@id'])]),
    [
      ['core/platform', [NS + 'core/platform']],
      ['core/principal', [NS + 'core/principal', core]],
    ],
  );
});

test('importParts sends Ontologies and Classes before Properties', () => {
  const [first, second] = documents();
  assert.deepEqual(
    importParts(first.terms).map(part => part.map(t => t['@id'])),
    [[NS + 'pets/pet', NS + 'pets/classes/pet'], [PROP]],
  );
  assert.deepEqual(
    importParts(second.terms).map(part => part.length),
    [2],
  );
});

test('an old https agent secret keeps its key spelling', () => {
  const { secret } = newAgent();
  const { privateKey } = JSON.parse(Buffer.from(secret, 'base64').toString());
  const agent = agentFromSecret(secret);
  const standard = Buffer.from(agent.publicKey, 'base64url').toString('base64');
  const old = agentFromSecret(
    JSON.stringify({
      privateKey,
      subject: `https://atomicdata.dev/agents/${standard}`,
    }),
  );
  assert.equal(old.subject, `atomic:agent:${standard}`);
  assert.equal(old.publicKey, standard);
  assert.throws(
    () => agentFromSecret(JSON.stringify({ privateKey, subject: 'nobody' })),
    /is not an agent/,
  );
});
