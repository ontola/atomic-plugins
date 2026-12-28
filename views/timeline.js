/**
 * A read-only view over the date column chosen by the host. A snapshot holds
 * the complete filtered collection. Sort before paging, independent of table
 * order, and leave rows on the same day in table order for ties.
 */
const PAGE_SIZE = 80;

function localDay(instant) {
  const year = instant.getFullYear();
  if (year < 1 || year > 9999 || !Number.isInteger(year)) return;
  return [
    String(year).padStart(4, '0'),
    String(instant.getMonth() + 1).padStart(2, '0'),
    String(instant.getDate()).padStart(2, '0'),
  ].join('-');
}

function when(value) {
  if (typeof value === 'number') {
    // Atomic timestamps are epoch milliseconds. Group on the viewer's day.
    const instant = new Date(value);
    const day = localDay(instant);
    if (day) return { day, instant };
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    // A date has no timezone. Round-trip to reject impossible dates that
    // Date silently rolls over, such as 2025-02-29.
    const date = new Date(value);
    if (date.getUTCFullYear() > 0 && date.toISOString().slice(0, 10) === value)
      return { day: value };
  }
  return {};
}

export function timelineRows(rows, property) {
  return rows
    .map(row => ({ row, ...when(row.props[property]) }))
    .sort((a, b) => {
      if (!a.day || !b.day) return Number(!a.day) - Number(!b.day);
      if (a.day !== b.day) return a.day < b.day ? -1 : 1;
      if (a.instant && b.instant) return a.instant - b.instant;
      return Number(!!a.instant) - Number(!!b.instant);
    });
}

const css = `
.atomic-timeline {
  --ink: var(--t-color-text, CanvasText);
  --paper: var(--t-color-bg-body, Canvas);
  --muted: color-mix(in srgb, var(--ink) 68%, var(--paper));
  --rule: color-mix(in srgb, var(--ink) 16%, var(--paper));
  --accent: var(--t-color-main, Highlight);
  --rail: 4.65rem;
  color: var(--ink);
  background: var(--paper);
  font: .9375rem/1.45 var(--t-font-family, system-ui, sans-serif);
  overflow: auto;
  padding: .5rem 1rem 2rem;
  box-sizing: border-box;
}
.atomic-timeline * { box-sizing: border-box; }
.atomic-timeline main { max-width: 52rem; margin-inline: auto; }
.atomic-timeline h1 {
  position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap;
}
.atomic-timeline h2 {
  display: flex; align-items: center; gap: .9rem;
  margin: 1.5rem 0 .55rem; font: 650 1.05rem/1.5 var(--t-font-family-header, system-ui, sans-serif);
}
.atomic-timeline h2:first-child { margin-top: .5rem; }
.atomic-timeline h2::after { content: ''; height: 1px; background: var(--rule); flex: 1; }
.atomic-timeline section {
  display: grid; grid-template-columns: var(--rail) minmax(0, 1fr);
  padding-block: .35rem; position: relative;
}
.atomic-timeline h3 { margin: 0; font: inherit; }
.atomic-timeline time { font-variant-numeric: tabular-nums; }
.atomic-timeline h3 time {
  display: grid; justify-items: center; width: calc(var(--rail) - 1rem);
  font-size: .79rem; line-height: 1.25; color: var(--muted);
}
.atomic-timeline strong { font-size: 1.2rem; font-weight: 600; color: var(--ink); }
.atomic-timeline [aria-current=date] strong { color: var(--accent); }
.atomic-timeline section::before, .atomic-timeline h3::after {
  content: ''; position: absolute; inset-inline-start: var(--rail); top: 1.7rem;
}
.atomic-timeline section:has(+ section)::before {
  height: 100%; border-inline-start: 1px solid var(--rule);
}
.atomic-timeline h3::after {
  margin-block-start: -.25rem; margin-inline-start: calc(-.25rem + .5px);
  width: .5rem; height: .5rem;
  box-sizing: border-box; background: var(--paper); border: 1.5px solid var(--muted);
  border-radius: 50%;
}
.atomic-timeline h3:has([aria-current])::after {
  background: var(--accent); border-color: var(--accent);
}
.atomic-timeline ul { margin: 0; padding: 0; list-style: none; }
.atomic-timeline section ul { margin-inline-start: .85rem; }
.atomic-timeline button {
  font: inherit; color: inherit; text-align: start; background: transparent;
  cursor: pointer; border: 0; border-radius: var(--t-radius, .45rem);
  padding: .55rem .7rem; min-height: 2.75rem;
}
.atomic-timeline [data-subject] {
  display: flex; align-items: baseline; justify-content: space-between;
  gap: .7rem; width: 100%; overflow-wrap: anywhere; font-weight: 500;
}
.atomic-timeline button time { font-size: .85rem; color: var(--muted); white-space: nowrap; }
.atomic-timeline button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.atomic-timeline button:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--ink) 6%, transparent);
}
.atomic-timeline .tl-more { margin: 1rem auto 0; display: block; border: 1px solid var(--rule); }
.atomic-timeline [role=status] { color: var(--muted); }
.atomic-timeline [role=status]:not(:empty) { padding: .75rem; }
@media (max-width: 480px) {
  .atomic-timeline { --rail: 3.45rem; padding-inline: .5rem; }
  .atomic-timeline section ul { margin-inline-start: .45rem; }
  .atomic-timeline [data-subject] { padding-inline: .45rem; }
}
`;

export async function view({ root, store: { collection } }) {
  const doc = root.ownerDocument;
  const el = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (text, action) => {
    const node = el('button', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  };

  root.classList.add('atomic-timeline');
  const status = el('div', 'Loading…');
  status.setAttribute('role', 'status');
  const list = el('div');
  const main = el('main');
  main.append(el('h1', 'Timeline'), status, list);
  root.replaceChildren(el('style', css), main);

  let limit = PAGE_SIZE;
  let stopped = false;
  let loading = false;
  let pending = false;

  async function openRow(subject) {
    status.textContent = '';
    try {
      await collection.open(subject);
    } catch (error) {
      if (!stopped) status.textContent = error.message || 'Could not open this row.';
    }
  }

  function render(rows, locale, more = false) {
    const focused = doc.activeElement?.dataset.subject;
    const today = localDay(new Date());
    const formatDate = options =>
      new Intl.DateTimeFormat(locale, { calendar: 'gregory', timeZone: 'UTC', ...options });
    const month = formatDate({ month: 'long', year: 'numeric' });
    const weekday = formatDate({ weekday: 'short' });
    const dayNumber = formatDate({ day: 'numeric' });
    const fullDate = formatDate({ dateStyle: 'full' });
    const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
    const fragment = doc.createDocumentFragment();
    let items;
    let previous;
    let focus;
    for (const [index, { row, day, instant }] of rows.slice(0, limit).entries()) {
      if (!items || day !== previous) {
        items = el('ul');
        if (day) {
          const date = new Date(day);
          if (previous?.slice(0, 7) !== day.slice(0, 7))
            fragment.append(el('h2', month.format(date)));
          const stamp = el('time');
          stamp.dateTime = day;
          if (day === today) stamp.setAttribute('aria-current', 'date');
          stamp.append(el('strong', dayNumber.format(date)), el('span', weekday.format(date)));
          const heading = el('h3');
          heading.setAttribute('aria-label', fullDate.format(date));
          heading.append(stamp);
          const section = el('section');
          section.append(heading, items);
          fragment.append(section);
        } else {
          fragment.append(el('h2', 'No date'), items);
        }
        previous = day;
      }

      const open = button(row.title || 'Untitled', () => openRow(row.subject));
      open.dataset.subject = row.subject;
      if (instant) {
        const time = el('time', clock.format(instant));
        time.dateTime = instant.toISOString();
        open.append(time);
      }
      const item = el('li');
      item.append(open);
      items.append(item);
      if (more ? index === limit - PAGE_SIZE : row.subject === focused) focus = open;
    }

    if (limit < rows.length) {
      const next = button('Show more', () => {
        limit += PAGE_SIZE;
        render(rows, locale, true);
      });
      next.className = 'tl-more';
      if (doc.activeElement?.classList.contains('tl-more')) focus ??= next;
      fragment.append(next);
    }
    list.replaceChildren(fragment);
    focus?.focus({ preventScroll: !more });
  }

  list.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...list.querySelectorAll('button')];
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    const target = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    event.preventDefault();
    buttons[target]?.focus();
  });

  // A change can arrive while the host is assembling a snapshot. Coalesce
  // bursts and never let an older response replace a newer one.
  async function refresh() {
    if (stopped) return;
    if (loading) {
      pending = true;
      return;
    }
    loading = true;
    do {
      pending = false;
      try {
        const { bindings, rows, locale } = await collection.snapshot();
        if (stopped) return;
        if (!bindings.date) throw new Error('Choose a date column for this view.');
        status.textContent = rows.length ? '' : 'No rows to display.';
        render(timelineRows(rows, bindings.date), locale || undefined);
      } catch (error) {
        if (stopped) return;
        list.replaceChildren();
        status.textContent = error.message || 'Could not load timeline.';
        status.append(button('Retry', refresh));
      }
    } while (pending);
    loading = false;
  }

  const unsubscribe = collection.subscribe(refresh);
  await refresh();
  return () => {
    stopped = true;
    unsubscribe();
  };
}
