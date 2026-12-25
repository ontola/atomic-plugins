import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { timelineRows, view } from './timeline.js';

// A negative offset exposes accidental timezone shifts of civil dates.
process.env.TZ = 'America/New_York';

const row = (subject, value) => ({ subject, props: { due: value } });

test('Timeline requires an existing date or timestamp and requests no writes', async () => {
  const { entries } = JSON.parse(
    await readFile(new URL('./catalog.json', import.meta.url), 'utf8'),
  );
  const entry = entries.find(item => item.id === 'timeline');
  assert.equal(entry.type, 'collection-view');
  assert.equal(entry.readOnly, true);
  assert.deepEqual(entry.bindings, {
    date: { match: [{ datatype: 'date' }, { datatype: 'timestamp' }] },
  });
  assert.equal(entry.setup, undefined);
  assert.equal(entry.bundle.url, './timeline.js');
  assert.equal(typeof view, 'function');
});

test('a civil date stays on its own day while a timestamp uses the viewer’s timezone', () => {
  const [epoch, instant, civil] = timelineRows([
    row('date', '2024-02-29'),
    row('epoch', 0),
    row('leap', Date.parse('2024-02-29T04:59:59Z')),
  ], 'due');
  assert.equal(epoch.day, '1969-12-31');
  assert.equal(instant.day, '2024-02-28');
  assert.equal(civil.day, '2024-02-29');
  assert.equal(civil.instant, undefined);
});

test('the repeated hour when daylight saving ends sorts by instant, then table order', () => {
  const early = Date.parse('2026-11-01T01:55:00-04:00');
  const late = Date.parse('2026-11-01T01:15:00-05:00');
  const rows = [row('later', late), row('B', early), row('A', early)];
  const entries = timelineRows(rows, 'due');
  assert.deepEqual(entries.map(item => item.row.subject), ['B', 'A', 'later']);
  assert.ok(entries.every(item => item.day === '2026-11-01'));
  assert.equal(rows[0].subject, 'later');
});

test('invalid and missing values stay visible together after the dated rows', () => {
  const values = [null, undefined, '', false, '2025-02-29', '2025-13-01', '0000-01-01', NaN, 1e20];
  const undated = values.map((value, i) => row(String(i), value));
  const entries = timelineRows([...undated, row('ok', '2025-03-01')], 'due');
  assert.equal(entries[0].day, '2025-03-01');
  assert.deepEqual(entries.slice(1), undated.map(row => ({ row })));
});
