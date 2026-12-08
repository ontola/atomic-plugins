import { calendarColumns, calendarEvents, monthGrid, newEventValues } from './model.js';
import { localDayKey } from './rows.ts';

const css = `
.calendar { display:flex; flex-direction:column; height:100%; min-height:0; gap:.4rem; padding:.5rem; }
.calendar button, .calendar input { font:inherit; }
.calendar button { border:0; border-radius:var(--t-radius,.4rem); color:inherit; background:none; cursor:pointer; }
.calendar button:hover { background:var(--t-color-bg-2,#e6e6e8); }
.calendar button:focus-visible, .calendar input:focus-visible { outline:2px solid var(--t-color-main,#695bcc); }
.calendar button:disabled { cursor:default; opacity:.5; }
.calendar-toolbar { display:flex; align-items:center; justify-content:space-between; }
.calendar-month { font-size:1.07em; text-transform:capitalize; margin:0; }
.calendar-nav { display:flex; gap:.2rem; }
.calendar-nav button { padding:.2rem .55rem; }
.calendar-scroll { display:flex; min-height:0; flex:1; flex-direction:column; overflow:auto; }
.calendar-weekdays, .calendar-days { display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:1px; }
.calendar-weekdays { padding-inline:1px; }
.calendar-weekdays span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:.15rem .3rem; font-size:.8em; color:var(--t-color-text-light,#5d5d66); }
.calendar-days { flex:1; min-height:0; border:1px solid var(--t-color-bg-2,#e6e6e8); border-radius:var(--t-radius,.4rem); background:var(--t-color-bg-2,#e6e6e8); }
.calendar-day { min-height:0; min-width:0; display:flex; flex-direction:column; gap:.2rem; overflow:hidden; padding:.2rem; background:var(--t-color-bg,#fff); }
.calendar-day[data-outside-month] > * { opacity:.5; }
.calendar-day[data-today] { outline:2px solid var(--t-color-main,#695bcc); outline-offset:-2px; background:var(--t-color-main-selected-bg,#ece8ff); }
.calendar-day-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; flex:none; }
.calendar-day-head button { min-width:1.5rem; padding:0 .2rem; font-size:.85em; }
.calendar-day-head button[aria-current] { border-radius:1rem; color:white; background:var(--t-color-main,#695bcc); }
.calendar-list { display:flex; flex-direction:column; min-height:0; flex:1; overflow:hidden; gap:.2rem; }
.calendar .calendar-chip, .calendar .calendar-more { display:block; min-width:0; flex:none; padding:.09rem .35rem; text-align:start; font-size:.8em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.calendar .calendar-chip { background:var(--t-color-bg-1,#f3f3f5); }
.calendar .calendar-chip:hover { background:var(--t-color-bg-2,#e6e6e8); }
.calendar .calendar-chip[data-moved-to] { background:none; font-style:italic; color:var(--t-color-text-light,#5d5d66); outline:1px dashed var(--t-color-bg-2,#e6e6e8); outline-offset:-1px; }
.calendar .calendar-chip[data-overflow] { order:2; visibility:hidden; }
.calendar .calendar-more { order:1; font-weight:600; }
.calendar-chip time { font-weight:600; font-variant-numeric:tabular-nums; }
.calendar-moved { display:block; overflow:hidden; text-overflow:ellipsis; font-size:.9em; font-style:italic; }
.calendar .calendar-warning { margin:0; background:var(--t-color-bg-1,#f3f3f5); border-inline-start:.2rem solid var(--t-color-warning,#a66c00); padding:.3rem .6rem; }
.calendar-warning ul { margin:.2rem 0; padding-inline-start:1rem; }
.calendar-warning button { padding:0; text-decoration:underline; }
.calendar-draft { display:flex; gap:.2rem; align-items:center; }
.calendar-draft input { flex:1; min-width:0; border:1px solid var(--t-color-bg-2,#e6e6e8); padding:.2rem .4rem; border-radius:var(--t-radius,.4rem); background:var(--t-color-bg,#fff); color:inherit; }
.calendar-dialog { color:inherit; border:1px solid var(--t-color-bg-2,#e6e6e8); border-radius:var(--t-radius,.4rem); width:min(28rem, calc(100% - 1rem)); max-height:calc(100% - 1rem); overflow:auto; background:var(--t-color-bg,#fff); }
.calendar-dialog::backdrop { background:#15152266; }
.calendar-dialog-head { display:flex; justify-content:space-between; align-items:center; gap:1rem; margin-bottom:.5rem; }
.calendar-dialog-head h2, .calendar-dialog p { margin:0; }
.calendar-dialog-events { display:grid; gap:.3rem; }
.calendar .calendar-dialog .calendar-chip { white-space:normal; padding:.3rem .5rem; font-size:.95em; }
.calendar [hidden] { display:none !important; }
@media (max-width: 430px) { .calendar { padding:.2rem; } .calendar-more-word { display:none; } .calendar-day { padding:.1rem; } }
`;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;

  return node;
}

function control(text, label, action, className) {
  const button = element('button', className, text);
  button.type = 'button';
  if (label) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  button.addEventListener('click', action);

  return button;
}

function dateLabel(day, short = false) {
  const date = new Date(`${day}T12:00:00`);

  return date.toLocaleDateString(undefined, {
    weekday: short ? 'short' : 'long',
    day: 'numeric',
    month: short ? 'short' : 'long',
  });
}

function resizeChips(list) {
  const chips = [...list.querySelectorAll('[data-chip]')];
  const more = list.querySelector('.calendar-more');
  if (chips.length === 0 || !more) return;
  const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
  const heights = chips.map(chip => chip.offsetHeight);
  const height = heights.reduce((total, chip) => total + chip + gap, -gap);
  const available = list.clientHeight;
  let visible = chips.length;

  if (height > available) {
    visible = 0;
    more.hidden = false;
    let used = more.offsetHeight;

    for (const chipHeight of heights) {
      if (used + chipHeight + gap > available) break;
      used += chipHeight + gap;
      visible++;
    }
  }

  for (const [index, chip] of chips.entries()) {
    const overflow = index >= visible;
    chip.toggleAttribute('data-overflow', overflow);
    if (overflow) chip.setAttribute('aria-hidden', 'true');
    else chip.removeAttribute('aria-hidden');
    chip.tabIndex = overflow ? -1 : 0;
  }

  const hidden = chips.length - visible;
  more.firstChild.textContent = `+${hidden}`;
  more.hidden = hidden === 0;
}

export async function view({ root, store }) {
  const collection = store.collection;
  const calendar = element('section', 'calendar');
  calendar.dataset.testid = 'calendar-view';
  const warning = element('div', 'calendar-warning');
  warning.setAttribute('role', 'status');
  warning.hidden = true;
  const heading = element('h2', 'calendar-month');
  const nav = element('nav', 'calendar-nav');
  nav.setAttribute('aria-label', 'Calendar navigation');
  const toolbar = element('header', 'calendar-toolbar');
  toolbar.append(heading, nav);

  const scroll = element('div', 'calendar-scroll');
  const weekdays = element('div', 'calendar-weekdays');
  for (let index = 0; index < 7; index++) {
    const label = new Date(2024, 0, index + 1).toLocaleDateString(undefined, { weekday: 'short' });
    const weekday = element('span', null, label);
    weekday.dataset.testid = 'calendar-weekday';
    weekdays.append(weekday);
  }

  const grid = element('div', 'calendar-days');
  scroll.append(weekdays, grid);

  const dialog = element('dialog', 'calendar-dialog');
  dialog.setAttribute('aria-labelledby', 'calendar-day-heading');
  const dayHeading = element('h2');
  dayHeading.id = 'calendar-day-heading';
  dayHeading.dataset.testid = 'calendar-day-list-title';
  const close = control('×', 'Close day', () => dialog.close());
  const dialogHeader = element('div', 'calendar-dialog-head');
  dialogHeader.append(dayHeading, close);
  const dayEvents = element('div', 'calendar-dialog-events');
  dayEvents.dataset.testid = 'calendar-day-list';
  const draftForm = element('form', 'calendar-draft');
  const draft = element('input');
  draft.placeholder = 'New item…';
  draft.setAttribute('aria-label', 'New event title');
  draft.required = true;
  const submit = element('button', null, 'Add');
  submit.type = 'button';
  draftForm.append(draft, submit);
  draftForm.hidden = true;
  dialog.append(dialogHeader, dayEvents, draftForm);
  calendar.append(toolbar, warning, scroll, dialog);
  root.replaceChildren(element('style', null, css), calendar);

  let cursor = new Date();
  let snapshot;
  let columns;
  let data;
  let listedDay;
  let error;
  let draftError;
  let request = 0;
  let creating = false;
  let stopped = false;

  nav.append(
    control('‹', 'Previous month', () => shiftMonth(-1)),
    control('Today', null, () => {
      cursor = new Date();
      render();
    }),
    control('›', 'Next month', () => shiftMonth(1)),
  );

  function shiftMonth(amount) {
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + amount, 1);
    render();
  }

  const observer = new ResizeObserver(entries => {
    for (const entry of entries) resizeChips(entry.target);
  });

  function showError(problem) {
    error = problem instanceof Error ? problem.message : String(problem);
    renderWarning();
  }

  function openRow(subject) {
    void collection.open(subject).catch(showError);
  }

  function eventChip(event) {
    const { row, start, allDay, recurring, movedTo, movedFrom } = event;
    const name = row.title || row.subject;
    const chip = control('', null, () => openRow(row.subject), 'calendar-chip');
    chip.dataset.chip = '';
    chip.dataset.testid = movedTo ? 'calendar-event-moved-away' : 'calendar-event';

    if (movedTo) {
      chip.dataset.movedTo = movedTo;
      chip.append(element('span', null, '↷ '));
    }
    if (movedFrom) chip.dataset.movedFrom = movedFrom;
    if (recurring && !movedTo) {
      chip.dataset.recurring = 'true';
      const repeat = element('span', null, '↻ ');
      repeat.setAttribute('aria-label', 'Recurring meeting');
      chip.append(repeat);
    }
    if (allDay && !movedTo) {
      chip.dataset.allDay = 'true';
      chip.append(element('small', null, 'All day '));
    }
    if (start !== undefined) {
      const date = new Date(start);
      const time = element('time', null, date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
      time.dateTime = date.toISOString();
      chip.append(time, ' ');
    }

    chip.append(name);
    if (movedTo || movedFrom) {
      const label = movedTo ? 'Moved to' : 'Moved from';
      chip.append(element('span', 'calendar-moved', `${label} ${dateLabel(movedTo ?? movedFrom, true)}`));
      chip.title = `${name} · ${label} ${dateLabel(movedTo ?? movedFrom)}`;
    } else {
      chip.title = recurring ? `${name} · Recurring meeting` : name;
    }

    if (collection.menu) {
      chip.addEventListener('contextmenu', event => {
        event.preventDefault();
        void collection.menu(row.subject, { x: event.clientX, y: event.clientY }).catch(showError);
      });
    }

    return chip;
  }

  function openDay(day, add = false) {
    if (listedDay !== day) {
      draft.value = '';
      draftError = undefined;
    }
    listedDay = day;
    draftForm.hidden = !add;
    renderDay();
    if (!dialog.open) dialog.showModal();
    if (add) draft.focus();
  }

  const draftFeedback = element('p');
  draftFeedback.setAttribute('role', 'status');
  draftForm.after(draftFeedback);

  function renderDay() {
    if (!listedDay) return;
    dayHeading.textContent = dateLabel(listedDay);
    const events = data?.events.get(listedDay) ?? [];
    dayEvents.replaceChildren(...(events.length
      ? events.map(eventChip)
      : [element('p', null, 'Nothing on this day.')]));
    if (!snapshot?.canWrite || !columns) draftForm.hidden = true;
    draftFeedback.textContent = draftError ?? '';
  }

  dialog.addEventListener('close', () => {
    listedDay = undefined;
    draftError = undefined;
    draft.value = '';
  });

  // A collection frame is sandboxed without allow-forms. Handle both
  // activation paths before the browser tries to submit the HTML form.
  submit.addEventListener('click', () => void createEvent());
  draft.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void createEvent();
  });

  async function createEvent() {
    const title = draft.value.trim();
    if (!title || !columns || !listedDay || creating || !snapshot?.canWrite) return;

    creating = true;
    submit.disabled = true;
    draftError = undefined;
    try {
      await collection.create(newEventValues(columns, listedDay, title));
      draft.value = '';
      await refresh();
    } catch (problem) {
      draftError = problem instanceof Error ? problem.message : String(problem);
      renderDay();
    } finally {
      submit.disabled = false;
      creating = false;
    }
  }

  function renderWarning() {
    warning.replaceChildren();
    const message = error ?? data?.error ?? (snapshot && !columns ? 'No date column is configured for this view.' : undefined);
    if (message) warning.append(element('p', null, message));

    const invalid = data?.invalid ?? [];
    if (invalid.length) {
      warning.append(element('strong', null, 'Some calendar events could not be displayed'));
      const list = element('ul');
      list.dataset.testid = 'calendar-invalid-recurrences';
      for (const failure of invalid) {
        const name = data.bySubject.get(failure.subject)?.title || failure.subject;
        const item = element('li');
        item.append(control(name, null, () => openRow(failure.subject)), `: ${failure.message}`);
        list.append(item);
      }
      warning.append(list);
    }

    warning.hidden = !warning.firstChild;
  }

  function render() {
    heading.textContent = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const days = monthGrid(cursor);
    const today = localDayKey(new Date());
    const activeDay = grid.contains(document.activeElement)
      ? document.activeElement.closest('[data-date]')?.dataset.date
      : undefined;
    grid.style.gridTemplateRows = `repeat(${days.length / 7}, minmax(5rem, 1fr))`;
    observer.disconnect();

    if (snapshot && columns) {
      data = calendarEvents(snapshot.rows, columns, days.map(day => day.key));
    } else {
      data = undefined;
    }

    const lists = [];
    const cells = days.map(day => {
      const cell = element('div', 'calendar-day');
      cell.dataset.testid = 'calendar-day';
      cell.dataset.date = day.key;
      cell.toggleAttribute('data-outside-month', !day.inMonth);
      cell.toggleAttribute('data-today', day.key === today);
      const label = dateLabel(day.key);
      const head = element('div', 'calendar-day-head');
      const number = control(day.number, `Show all events on ${label}`, () => openDay(day.key));
      number.dataset.testid = 'calendar-day-open';
      if (day.key === today) number.setAttribute('aria-current', 'date');
      head.append(number);
      if (snapshot?.canWrite && columns) {
        const add = control('+', `Add item on ${label}`, () => openDay(day.key, true));
        add.dataset.testid = 'calendar-day-add';
        head.append(add);
      }
      const list = element('div', 'calendar-list');
      const events = data?.events.get(day.key) ?? [];
      for (const event of events) list.append(eventChip(event));

      if (events.length) {
        const more = control('', `Show all ${events.length} events on ${label}`, () => openDay(day.key), 'calendar-more');
        more.append(document.createTextNode(''), element('span', 'calendar-more-word', ' more'));
        more.dataset.testid = 'calendar-day-more';
        more.hidden = true;
        list.append(more);
        lists.push(list);
      }

      cell.append(head, list);
      cell.addEventListener('click', event => {
        if (!event.target.closest('button')) openDay(day.key);
      });

      return cell;
    });

    grid.replaceChildren(...cells);
    for (const list of lists) observer.observe(list);
    if (activeDay && !dialog.open) grid.querySelector(`[data-date="${activeDay}"] button`)?.focus();
    renderDay();
    renderWarning();
  }

  async function refresh() {
    const current = ++request;
    try {
      const next = await collection.snapshot();
      if (stopped || current !== request) return;
      snapshot = next;
      columns = calendarColumns(next.properties, next.bindings?.date);
      error = undefined;
      render();
    } catch (problem) {
      if (!stopped && current === request) showError(problem);
    }
  }

  const subscribe = collection.subscribe(() => void refresh());
  render();
  await refresh();

  return () => {
    stopped = true;
    observer.disconnect();
    subscribe();
  };
}
