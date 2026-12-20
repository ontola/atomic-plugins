import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic as a, root } from '../../../ontology-kit/ontology.mjs';
import { platformFiles, propertyId, publish, SYNCABLES } from './generate.mjs';

test('Atomic v1 Property vector', () => {
  assert.equal(
    propertyId(
      'https://atomicdata.dev/ontology/core',
      'name',
      'https://atomicdata.dev/datatypes/string',
    ),
    'atomic:prop:2476b0c536e851a71bc0c1991bf3746c9370085c3e6e52a0dd8255e61be1a862',
  );
});

test('one namespace per resource even with multiple collection routes', () => {
  const declaration = {
    schema: {
      properties: { title: { type: 'string', enum: ['A', 'B'] } },
      required: ['title'],
    },
    collections: { all: {}, assigned: {} },
  };
  const doc = {
    components: { crudResources: { task: declaration, event: declaration } },
  };
  const { files, index } = platformFiles('example', doc);
  const [ontology, row, field] = files.get('example/task');
  assert.deepEqual(index.task.collections, ['all', 'assigned']);
  assert.equal(index.task.ontology, ontology['@id']);
  assert.deepEqual(row[a.requires], [field['@id']]);
  assert.deepEqual(row[a.constraints][field['@id']], { enum: ['A', 'B'] });
  assert.notEqual(files.get('example/event')[2]['@id'], field['@id']);
  assert.throws(
    () =>
      platformFiles('example', {
        components: { crudResources: { task: declaration, Task: declaration } },
      }),
    /Duplicate/,
  );
});

const json = async path =>
  JSON.parse(await readFile(join(root, 'ontology/syncables/v1', path), 'utf8'));

test('every published Ontology resolves its Class, Properties and link targets', async () => {
  const index = await json('index.json');
  const prefix = SYNCABLES + '/';
  assert.equal(prefix, 'https://atomicdata.dev/syncables/v1/');
  const ids = new Set();
  const targets = new Set();
  for (const resources of Object.values(index)) {
    for (const item of Object.values(resources)) {
      assert.ok(item.ontology.startsWith(prefix));
      assert.ok(item.class.startsWith(prefix));
      const [ontology, row, ...fields] = await json(
        item.ontology.slice(prefix.length),
      );
      assert.equal(ontology['@id'], item.ontology);
      assert.deepEqual(ontology[a.isA], [a.Ontology]);
      assert.deepEqual(ontology[a.classes], [item.class]);
      assert.equal(row['@id'], item.class);
      assert.deepEqual(row[a.isA], [a.Class]);
      assert.equal(row[a.parent], item.ontology);
      assert.deepEqual(row, await json(item.class.slice(prefix.length)));
      const properties = fields.map(field => field['@id']).sort();
      assert.deepEqual(ontology[a.properties], properties);
      assert.deepEqual(
        [...row[a.requires], ...row[a.recommends]].sort(),
        properties,
      );
      for (const field of fields) {
        assert.deepEqual(field[a.isA], [a.Property]);
        assert.equal(field[a.parent], item.ontology);
        assert.equal(
          field['@id'],
          propertyId(item.ontology, field[a.shortname], field[a.datatype]),
        );
      }
      for (const term of [ontology, row, ...fields]) {
        assert.ok(!ids.has(term['@id']), term['@id']);
        ids.add(term['@id']);
      }
      for (const [id, rule] of Object.entries(row[a.constraints] ?? {})) {
        assert.ok(properties.includes(id));
        if (rule.class) targets.add(rule.class);
      }
    }
  }
  for (const target of targets) assert.ok(ids.has(target), target);
  assert.deepEqual(index.box, {});
  const [, issue, ...fields] = await json('github/issue');
  const author = fields.find(f => f[a.shortname] === 'user');
  assert.equal(
    issue[a.constraints][author['@id']].class,
    index.github.githubUser.class,
  );
  assert.ok(issue[a.recommends].includes(author['@id']));
  assert.ok((await json('google-drive/drivefile'))[0][a.properties].length > 0);
});

test('build never replaces published files and check rejects stray files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'syncables-schema-'));
  const files = new Map([['example', { value: 1 }]]);
  await publish(files, dir, false);
  await publish(files, dir, true);
  await assert.rejects(
    publish(new Map([['example', { value: 2 }]]), dir, false),
    /immutable/,
  );
  await writeFile(join(dir, 'extra'), '');
  await assert.rejects(publish(files, dir, true), /Unexpected file/);
});

test('core terms: one Ontology per Class, listed in core/index.json under plain URL ids', async () => {
  const index = await json('core/index.json');
  const prefix = SYNCABLES + '/';
  const seen = new Set();
  const named = new Set();
  assert.deepEqual(Object.keys(index).sort(), [
    'Collection',
    'Linked record summary',
    'Platform',
    'Principal',
    'Sync rule run',
    'Syncable observation',
    'Syncable record',
  ]);
  for (const [name, item] of Object.entries(index)) {
    assert.match(
      item.ontology,
      /^https:\/\/atomicdata\.dev\/syncables\/v1\/core\/[a-z0-9-]+$/,
    );
    assert.match(
      item.class,
      /^https:\/\/atomicdata\.dev\/syncables\/v1\/classes\/[a-z0-9-]+$/,
    );
    const [ontology, row, ...fields] = await json(
      item.ontology.slice(prefix.length),
    );
    assert.equal(ontology['@id'], item.ontology);
    assert.deepEqual(ontology[a.classes], [item.class]);
    assert.equal(row[a.name], name);
    assert.deepEqual(row, await json(item.class.slice(prefix.length)));
    assert.deepEqual(
      ontology[a.properties],
      fields.map(f => f['@id']),
    );
    for (const field of fields) {
      assert.equal(field['@id'], prefix + 'properties/' + field[a.shortname]);
      assert.equal(field[a.parent], item.ontology);
      assert.deepEqual(field, await json('properties/' + field[a.shortname]));
    }
    for (const term of [ontology, row, ...fields]) {
      assert.ok(!seen.has(term['@id']), term['@id']);
      seen.add(term['@id']);
    }
    for (const id of [...row[a.requires], ...row[a.recommends]]) named.add(id);
  }
  for (const id of named)
    assert.ok(
      seen.has(id) ||
        [
          'https://atomicdata.dev/properties/name',
          'https://atomicdata.dev/properties/shortname',
          'https://atomicdata.dev/properties/description',
        ].includes(id),
      id,
    );
  // The ids atomic-server's Connect button writes (ontola/atomic-server#3074):
  // a Platform, named by its `shortname`.
  for (const id of [
    'classes/platform',
    'classes/principal',
    'classes/collection',
  ])
    assert.ok(seen.has(prefix + id), id);
  assert.ok(!seen.has(prefix + 'properties/platform-id'));
  // index.json is published and immutable: core is not a platform there.
  assert.equal((await json('index.json')).core, undefined);
});
