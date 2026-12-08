import {
  calendarFields,
  calendarRecurrenceShortname,
  DATE,
  TIMESTAMP,
  matchesCalendarField,
  nextCalendarDate,
  isAllDayOnDate,
} from './dates.ts';
import { dayInZone, viewerTimeZone } from '@tomic/lib/calendar-recurrence.js';
import { calendarOccurrenceBuckets } from './occurrences.ts';
import {
  calendarRowTime,
  isNativePayload,
  localDayKey,
  readRecurrencePayload,
  rowRecord,
} from './rows.ts';

const NAME = 'https://atomicdata.dev/properties/name';

export function calendarColumns(properties, date) {
  const dateProp = properties.find(property => property.subject === date);

  if (!dateProp || ![DATE, TIMESTAMP].includes(dateProp.datatype)) return;

  const find = field => properties.find(property => matchesCalendarField(property.shortname, field));

  return {
    dateProp,
    calendarDate: matchesCalendarField(dateProp.shortname, calendarFields.day),
    allDayProp: find(calendarFields.allDay),
    endDayProp: find(calendarFields.endDay),
    startProp: find(calendarFields.start),
    endProp: find(calendarFields.end),
    recurrenceProp: find(calendarRecurrenceShortname),
  };
}

export function monthGrid(cursor) {
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  const cells = Math.ceil((offset + length) / 7) * 7;

  return Array.from({ length: cells }, (_, index) => {
    const date = new Date(year, month, index + 1 - offset);

    return {
      key: localDayKey(date),
      number: date.getDate(),
      inMonth: date.getMonth() === month,
    };
  });
}

export function newEventValues(columns, day, title) {
  const values = {
    [NAME]: title,
    [columns.dateProp.subject]:
      columns.dateProp.datatype === TIMESTAMP
        ? new Date(`${day}T12:00:00`).getTime()
        : day,
  };
  if (columns.calendarDate && columns.allDayProp && columns.endDayProp) {
    values[columns.allDayProp.subject] = true;
    values[columns.endDayProp.subject] = nextCalendarDate(day);
  }

  return values;
}

export function calendarEvents(rows, columns, days, zone = viewerTimeZone()) {
  const events = new Map(days.map(day => [day, []]));
  const series = [];
  const invalid = [];
  const nativeRows = new Set();
  const allDay = new Set();
  const bySubject = new Map(rows.map(row => [row.subject, row]));

  for (const row of rows) {
    const get = property => row.props[property];
    const isAllDay = columns.calendarDate && columns.allDayProp && get(columns.allDayProp.subject) === true;
    if (isAllDay) allDay.add(row.subject);
    const payload = columns.recurrenceProp && readRecurrencePayload(get(columns.recurrenceProp.subject));

    try {
      if (payload && !isNativePayload(payload) && columns.calendarDate) {
        series.push({ ...payload, subject: row.subject });
        continue;
      }

      const time = calendarRowTime(get, columns, zone, payload?.event?.start?.timeZone);
      if (!time) continue;

      if (payload && isNativePayload(payload)) {
        nativeRows.add(row.subject);
        series.push(rowRecord(row.subject, payload, time));
        continue;
      }

      if (time.timed) {
        const start = Date.parse(time.start.dateTime);
        events.get(dayInZone(start, zone))?.push({ row, start });
      } else {
        for (const day of days) {
          if (isAllDayOnDate(time.start.date, time.end.date, day)) {
            events.get(day).push({ row, allDay: !!isAllDay });
          }
        }
      }
    } catch (error) {
      invalid.push({ subject: row.subject, message: error.message });
    }
  }

  let error;
  try {
    const result = calendarOccurrenceBuckets(series, days, zone);
    invalid.push(...result.invalid);

    for (const [day, occurrences] of result.buckets) {
      for (const item of occurrences) {
        const row = bySubject.get(item.subject);
        if (!row) continue;
        events.get(day).push({
          row,
          start: item.allDay || item.movedTo ? undefined : item.start,
          allDay: item.allDay && (!nativeRows.has(item.subject) || allDay.has(item.subject)),
          recurring: item.recurring,
          movedFrom: item.movedFrom,
          movedTo: item.movedTo,
        });
      }
    }
  } catch (failure) {
    error = failure.message;
  }

  for (const items of events.values()) {
    items.sort((a, b) => (a.start ?? -Infinity) - (b.start ?? -Infinity));
  }

  return { events, error, invalid, bySubject };
}
