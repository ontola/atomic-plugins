import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { CORE_DATATYPES, PARENT, drift, plan, readTerms } from './publish.mjs';

const ONT = 'https://atomicdata.dev/syncables/v1/x/thing';
const CLASS = 'https://atomicdata.dev/syncables/v1/x/classes/thing';
const NAME = 'https://atomicdata.dev/properties/name';

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'syncables-publish-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(content));
  }
  return dir;
}

test('children come after their parent, and a root term gets the folder as parent', () => {
  const dir = fixture({
    'x/classes/thing': { '@id': CLASS, [PARENT]: ONT, [NAME]: 'thing' },
    'x/thing': [{ '@id': ONT, [NAME]: 'x / thing' }],
    'index.json': { ignored: true },
  });
  const items = plan(readTerms(dir), 'https://example.com/folder');
  assert.deepEqual(
    items.map(item => item.subject),
    [ONT, CLASS],
  );
  assert.equal(items[0].propVals[PARENT], 'https://example.com/folder');
  assert.equal(items[0].rooted, true);
  assert.equal(items[1].propVals[PARENT], ONT);
});

test('a term written twice must be written the same way', () => {
  const dir = fixture({
    a: [{ '@id': CLASS, [NAME]: 'one' }],
    b: [{ '@id': CLASS, [NAME]: 'two' }],
  });
  assert.throws(() => readTerms(dir), /differs between/);
});

test('drift names the properties that differ, ignoring extra server properties', () => {
  const want = { [NAME]: 'thing', requires: [], recommends: ['a', 'b'] };
  assert.deepEqual(drift(want, { [NAME]: 'thing', recommends: ['a', 'b'], createdBy: 'x' }), []);
  assert.deepEqual(drift(want, { [NAME]: 'other', recommends: ['b', 'a'] }), [NAME, 'recommends']);
});

test('every property the published files use has a known datatype', () => {
  const ontology = join(import.meta.dirname, '../../../ontology');
  const terms = readTerms(join(ontology, 'syncables/v1'), join(ontology, 'education/v1'));
  assert.ok(terms.has('https://atomicdata.dev/syncables/v1/github/issue'));
  assert.ok(terms.has('https://atomicdata.dev/education/v1'));
  for (const { resource } of terms.values()) {
    for (const prop of Object.keys(resource)) {
      if (prop === '@id' || prop === PARENT || prop.endsWith('/isA')) continue;
      assert.ok(CORE_DATATYPES[prop], `${resource['@id']}: ${prop}`);
    }
  }
});
