import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultRepeatRule, nativeCalendarPayload } from '@tomic/lib/calendar-recurrence.js';
import { DATE, TIMESTAMP, calendarFields, calendarRecurrenceShortname } from './dates.ts';
import { calendarColumns, calendarEvents, monthGrid, newEventValues } from './model.js';
import { allDayRowTime, valueToDayKey } from './rows.ts';

const zone = 'Europe/Amsterdam';
const props = [
  { subject: 'importedDay', shortname: 'lt-google-calendar-property-atomic-calendar-day', datatype: DATE },
  { subject: 'allDay', shortname: calendarFields.allDay },
  { subject: 'endDay', shortname: calendarFields.endDay },
  { subject: 'start', shortname: calendarFields.start },
  { subject: 'end', shortname: calendarFields.end },
  { subject: 'recurrence', shortname: calendarRecurrenceShortname },
  { subject: 'other', shortname: 'other', datatype: TIMESTAMP },
];
const columns = calendarColumns(props, 'importedDay');

const row = (subject, props) => ({ subject, title: subject, props });
const days = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'];

test('month grid includes complete weeks from Monday through Sunday', () => {
  const grid = monthGrid(new Date(2026, 9, 1));
  assert.equal(grid.length % 7, 0);
  assert.deepEqual(grid[0], { key: '2026-09-28', number: 28, inMonth: false });
  assert.equal(grid.filter(day => day.inMonth).length, 31);
});

test('event creation honors the selected Date or Timestamp property', () => {
  const day = '2026-10-31';
  const dateValues = newEventValues(columns, day, 'Event');
  assert.equal(dateValues.importedDay, day);
  assert.equal(dateValues.allDay, true);
  assert.equal(dateValues.endDay, '2026-11-01');

  const timestampValues = newEventValues(calendarColumns(props, 'other'), day, 'Event');
  assert.equal(valueToDayKey(timestampValues.other, TIMESTAMP), day);
  assert.equal(new Date(timestampValues.other).getHours(), 12);
  assert.equal(timestampValues.allDay, undefined);
});

test('event placement preserves exclusive all-day ends and local timed days', () => {
  const { events, invalid } = calendarEvents([
    row('multi-day', { importedDay: days[0], allDay: true, endDay: days[2] }),
    row('timed', {
      importedDay: days[1],
      start: '2026-10-13T23:30:00+00:00',
      end: '2026-10-14T01:00:00+00:00',
    }),
  ], columns, days, zone);
  assert.equal(invalid.length, 0);
  assert.deepEqual(events.get(days[0]).map(event => event.row.subject), ['multi-day']);
  assert.deepEqual(events.get(days[1]).map(event => event.row.subject), ['multi-day']);
  assert.equal(events.get(days[2])[0].start, Date.parse('2026-10-13T23:30:00+00:00'));
});

test('native recurring rows follow the selected date, even with no provider data', () => {
  const payload = nativeCalendarPayload(
    'weekly',
    defaultRepeatRule('weekly', { date: '2026-10-01' }),
    allDayRowTime('2026-10-01'),
  );
  const { events } = calendarEvents([
    row('weekly', { other: new Date('2026-10-02T12:00:00').getTime(), recurrence: JSON.stringify(payload) }),
  ], calendarColumns(props, 'other'), ['2026-10-01', '2026-10-02', '2026-10-09'], zone);
  assert.equal(events.get('2026-10-01').length, 0);
  assert.equal(events.get('2026-10-02')[0].recurring, true);
  assert.equal(events.get('2026-10-09')[0].row.subject, 'weekly');
});

test('provider exceptions mark moves and invalid recurrence leaves other events visible', () => {
  const stamp = time => ({ dateTime: time, timeZone: zone });
  const master = {
    id: 'master',
    start: stamp('2026-10-12T09:00:00+02:00'),
    end: stamp('2026-10-12T10:00:00+02:00'),
    recurrence: ['RRULE:FREQ=DAILY;COUNT=3'],
  };
  const recurring = (subject, event) => row(subject, { recurrence: { calendarId: 'calendar', event } });
  const { events, invalid } = calendarEvents([
    recurring('master', master),
    recurring('moved', {
      id: 'master_moved',
      recurringEventId: 'master',
      originalStartTime: stamp('2026-10-13T09:00:00+02:00'),
      start: stamp('2026-10-15T10:00:00+02:00'),
      end: stamp('2026-10-15T11:00:00+02:00'),
    }),
    recurring('bad', { ...master, id: 'bad', recurrence: ['RRULE:FREQ=DAILY;BYMADEUP=1'] }),
  ], columns, days, zone);
  assert.deepEqual(invalid.map(entry => entry.subject), ['bad']);
  assert.equal(events.get('2026-10-12')[0].row.subject, 'master');
  assert.equal(events.get('2026-10-13')[0].movedTo, '2026-10-15');
  assert.equal(events.get('2026-10-15')[0].movedFrom, '2026-10-13');
});
