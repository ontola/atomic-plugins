export function readInstant(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;

  // Match the native duration formula's interpretation of a date with no zone.
  const civil = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (civil) {
    const local = new Date(0);
    local.setFullYear(Number(civil[1]), Number(civil[2]) - 1, Number(civil[3]));
    local.setHours(0, 0, 0, 0);

    return local.getTime();
  }

  const timestamp = Date.parse(value);

  return Number.isNaN(timestamp) ? undefined : timestamp;
}

export function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function datatypeName(datatype) {
  return typeof datatype === 'string' ? datatype.split('/').at(-1) : '';
}

export function valueLabel(value, datatype, options, locale) {
  if (value === undefined || value === null || value === '') return '—';
  if (datatypeName(datatype) === 'timestamp') {
    const ms = readInstant(value);
    const date = ms === undefined ? undefined : new Date(ms);

    return date && Number.isFinite(date.getTime())
      ? date.toLocaleString(locale === 'en' ? 'en-GB' : locale, {
          dateStyle: 'short',
          timeStyle: 'short',
        })
      : '—';
  }
  if (Array.isArray(value)) {
    return (
      value.map(item => options?.get(item) ?? valueLabel(item)).join(', ') ||
      '—'
    );
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);

  return options?.get(value) ?? String(value);
}

export function formatLocalTimestamp(value) {
  const ms = readInstant(value);
  if (ms === undefined) return '';
  const date = new Date(ms);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return Number.isNaN(local.getTime()) ? '' : local.toISOString().slice(0, -1);
}

export function parseText(text, datatype) {
  return datatype === 'slug' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)
    ? undefined
    : text;
}
