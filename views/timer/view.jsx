import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from 'styled-components';
import {
  BooleanCell,
  Cell,
  CellAlign,
  CellWrapper,
  CursorMode,
  DateCell,
  FancyTable,
  FloatCell,
  InputBase,
  IntegerCell,
  TableHostProvider,
  TimerRowButton,
  TimerStartBar,
  TruncatedText,
  UNPARSED,
  useCommittedText,
  useTableEditorContext,
} from '@tomic/table';
import { defaultUITheme } from '@tomic/ui';
import { DropdownPortalContext } from '@tomic/ui/components/Dropdown/dropdownContext';
import {
  ControlLockProvider,
  useHasControlLock,
} from '@tomic/ui/hooks/useControlLock';
import {
  FaAngleDown,
  FaAngleUp,
  FaAtom,
  FaCalendar,
  FaClock,
  FaEllipsisVertical,
  FaFont,
  FaGripVertical,
  FaHashtag,
  FaLink,
  FaPlus,
  FaRegSquareCheck,
} from 'react-icons/fa6';
import { Header, ScreenReaderLabel } from './gridStyles.js';
import { Totals } from './Totals.jsx';
import {
  clock,
  datatypeName,
  formatLocalTimestamp,
  parseText,
  readInstant,
  valueLabel,
} from './values.js';

const NAME = 'https://atomicdata.dev/properties/name';
const GridContext = createContext(null);
const cssColors = {
  bgBody: 'bg-body',
  bg1: 'bg-1',
  bg2: 'bg-2',
  textLight: 'text-light',
  textLight2: 'text-light-2',
  mainLight: 'main-light',
  mainDark: 'main-dark',
  mainSelectedBg: 'main-selected-bg',
  mainSelectedFg: 'main-selected-fg',
  alertLight: 'alert-light',
};

function readTheme() {
  const styles = getComputedStyle(document.documentElement);
  const colors = Object.fromEntries(
    Object.entries(defaultUITheme.colors).map(([name, value]) => [
      name,
      styles.getPropertyValue(`--t-color-${cssColors[name] ?? name}`).trim() ||
        value,
    ]),
  );

  return {
    ...defaultUITheme,
    colors,
    radius:
      styles.getPropertyValue('--t-radius').trim() || defaultUITheme.radius,
    darkMode: styles.colorScheme === 'dark',
  };
}

function useTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

const columnIcons = {
  string: FaFont,
  text: FaFont,
  timestamp: FaClock,
  date: FaCalendar,
  integer: FaHashtag,
  float: FaHashtag,
  boolean: FaRegSquareCheck,
  'atomic-url': FaLink,
  'resource-array': FaLink,
};

function ColumnHeading({ column, dragListeners, dragAttributes }) {
  const { snapshot, collection, run, openMenu } = useContext(GridContext);
  const [hovered, setHovered] = useState(false);
  const sorted =
    column.property && snapshot.sorting?.property === column.property;
  const datatypeIcon = columnIcons[datatypeName(column.datatype)] ?? FaAtom;
  const Icon = sorted
    ? snapshot.sorting.descending
      ? FaAngleDown
      : FaAngleUp
    : !column.property || (dragListeners && hovered)
      ? FaGripVertical
      : datatypeIcon;
  return (
    <Header
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onContextMenu={event => {
        if (!column.menu || (!snapshot.canWrite && !column.property)) return;
        event.preventDefault();
        openMenu(column.key, event.currentTarget);
      }}
    >
      {snapshot.canWrite && dragListeners && (
        <button
          type='button'
          title='Drag column'
          aria-label={`Drag ${column.label}`}
          data-drag=''
          {...dragAttributes}
          {...dragListeners}
        >
          <Icon />
        </button>
      )}
      {column.property ? (
        <button
          type='button'
          title={column.label}
          aria-description={`Sort by ${column.label}`}
          data-label=''
          onClick={() => run(() => collection.sort(column.property))}
        >
          {column.label}
        </button>
      ) : (
        <span title={column.label}>{column.label}</span>
      )}
      {column.menu && (snapshot.canWrite || column.property) && (
        <button
          type='button'
          title={`Edit ${column.label}`}
          aria-label={`Edit ${column.label}`}
          aria-haspopup='menu'
          onClick={e => openMenu(column.key, e.currentTarget)}
        >
          <FaEllipsisVertical />
        </button>
      )}
    </Header>
  );
}

function NewColumn() {
  const { snapshot, openMenu } = useContext(GridContext);
  if (!snapshot.canWrite) return null;

  return (
    <Header>
      <button
        type='button'
        title='Add column'
        aria-label='Add column'
        aria-haspopup='menu'
        onClick={e => openMenu('add', e.currentTarget)}
      >
        <FaPlus />
      </button>
    </Header>
  );
}

function GridFooter({ columns }) {
  const { snapshot, grid, command, openMenu } = useContext(GridContext);
  return (
    <Totals
      columns={columns}
      grid={grid}
      canWrite={snapshot.canWrite}
      command={command}
      openMenu={openMenu}
    />
  );
}

const editors = {
  boolean: BooleanCell,
  date: DateCell,
  float: FloatCell,
  integer: IntegerCell,
};
const textTypes = new Set([
  'string',
  'text',
  'slug',
  'markdown',
  'localizedtext',
  'timestamp',
]);

function TextEditor({ datatype, value, onChange, seed, label }) {
  const timestamp = datatype === 'timestamp';
  const input = useCommittedText({
    value,
    onChange,
    seed,
    format: timestamp ? formatLocalTimestamp : value => String(value ?? ''),
    parse: text => {
      if (text === '') return null;
      if (timestamp) return readInstant(text) ?? UNPARSED;
      return parseText(text, datatype) ?? UNPARSED;
    },
  });
  return (
    <InputBase
      autoFocus
      aria-label={label}
      type={timestamp ? 'datetime-local' : 'text'}
      step={timestamp ? 0.001 : undefined}
      {...input}
    />
  );
}

function FieldCell({ row, column, index, col }) {
  const { cursorMode, selectedRow, selectedColumn } = useTableEditorContext();
  const { snapshot, collection, run, save } = useContext(GridContext);
  const [seed, setSeed] = useState();
  const datatype =
    datatypeName(column.datatype) || (column.property === NAME ? 'string' : '');
  const editor = editors[datatype];
  const editable = snapshot.canWrite && (!row || row.canWrite);
  const isEditing =
    editable &&
    cursorMode === CursorMode.Edit &&
    selectedRow === index &&
    selectedColumn === col;
  const stored = row?.props[column.property];
  const lang = column.languageTag ?? snapshot.locale;
  const value =
    datatype === 'localizedtext' && stored && typeof stored === 'object'
      ? stored[lang]
      : stored;
  const label = `Edit ${column.label}${row ? ` for ${row.title}` : ''}`;
  const onChange = next =>
    save(
      row,
      column.property,
      datatype === 'localizedtext' ? { ...stored, [lang]: next } : next,
    );
  const options = snapshot.options?.[column.property];
  const display =
    options && new Map(options.map(option => [option.subject, option.title]));

  useEffect(() => {
    if (!isEditing) setSeed(undefined);
  }, [isEditing]);
  useEffect(() => {
    if (isEditing && row && !editor && !textTypes.has(datatype))
      void run(() => collection.open(row.subject));
  }, [isEditing, row?.subject, datatype, editor]);

  return (
    <Cell
      rowIndex={index}
      columnIndex={col}
      role='gridcell'
      disabled={!editable}
      align={
        datatype === 'integer' || datatype === 'float'
          ? CellAlign.End
          : undefined
      }
      ariaDescription={column.label}
      onEnterEditModeWithCharacter={setSeed}
      onClearCell={
        editable && row && column.property !== NAME
          ? () => onChange(null)
          : undefined
      }
    >
      {isEditing && editor ? (
        <editor.Edit
          value={value ?? null}
          property={column.property}
          onChange={onChange}
          seed={seed}
        />
      ) : isEditing && textTypes.has(datatype) ? (
        <TextEditor
          datatype={datatype}
          value={value}
          onChange={onChange}
          seed={seed}
          label={label}
        />
      ) : editor &&
        (datatype !== 'boolean' || editable) &&
        datatype !== 'date' ? (
        <editor.Display
          value={value ?? null}
          property={column.property}
          onChange={onChange}
        />
      ) : (
        <TruncatedText
          value={
            value == null
              ? ''
              : valueLabel(value, column.datatype, display, snapshot.locale)
          }
        />
      )}
    </Cell>
  );
}

function Duration({ from, until }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (from === undefined || until !== undefined) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [from, until]);
  return from === undefined ? null : clock((until ?? now) - from);
}

function RenderRow({ index }) {
  const { snapshot, grid, collection, queueTimer, command, pending } =
    useContext(GridContext);
  const row = snapshot.rows[index];

  return grid.columns.map((column, col) => {
    if (column.property)
      return (
        <FieldCell
          key={column.key}
          row={row}
          column={column}
          index={index}
          col={col + 1}
        />
      );
    if (!row)
      return (
        <CellWrapper
          key={column.key}
          index={col + 1}
          aria-colindex={col + 2}
          role='gridcell'
        />
      );
    if (column.action) {
      const started =
        readInstant(row.props[snapshot.bindings.start]) !== undefined;
      const running =
        started && readInstant(row.props[snapshot.bindings.end]) === undefined;
      return (
        <CellWrapper
          key={column.key}
          index={col + 1}
          aria-colindex={col + 2}
          role='gridcell'
        >
          {snapshot.canWrite && (row.canWrite || (started && !running)) && (
            <TimerRowButton
              started={started}
              running={running}
              pending={pending}
              onAction={action =>
                queueTimer(() =>
                  collection.timerAction({ action, subject: row.subject }),
                )
              }
            />
          )}
        </CellWrapper>
      );
    }
    const duration = column.liveDuration;
    return (
      <CellWrapper
        key={column.key}
        index={col + 1}
        aria-colindex={col + 2}
        role='gridcell'
      >
        {column.rowAction ? (
          <button
            type='button'
            disabled={!row.canWrite || pending}
            onClick={() =>
              command('rowAction', { key: column.key, subject: row.subject })
            }
          >
            {column.label}
          </button>
        ) : (
          <span data-testid={duration ? 'derived-duration' : undefined}>
            {duration ? (
              <Duration
                from={readInstant(row.props[duration.start])}
                until={readInstant(row.props[duration.end])}
              />
            ) : (
              row.computed?.[column.key]
            )}
          </span>
        )}
      </CellWrapper>
    );
  });
}

function TimerGrid({ collection, initial }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const refresh = useRef();
  const theme = useTheme();
  const grid = snapshot.config.timerGrid;
  const timerQueue = useRef(Promise.resolve());
  const hasControlLock = useHasControlLock();

  useEffect(() => {
    let active = true;
    let dirty = false;
    let reading;
    async function read() {
      dirty = true;
      if (!reading) {
        reading = (async () => {
          while (dirty && active) {
            dirty = false;
            try {
              const next = await collection.snapshot();
              if (active) setSnapshot(next);
            } catch (reason) {
              if (active) setError(String(reason.message ?? reason));
            }
          }
        })().finally(() => {
          reading = undefined;
        });
      }
      return reading;
    }
    refresh.current = read;
    const unsubscribe = collection.subscribe(read);
    void read();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [collection]);

  async function run(mutate) {
    setError('');
    try {
      await mutate();
      await refresh.current?.();
    } catch (reason) {
      setError(String(reason.message ?? reason));
    }
  }
  function queueTimer(mutate) {
    setPending(true);
    const job = timerQueue.current.then(() => run(mutate));
    timerQueue.current = job;
    void job.then(() => {
      if (timerQueue.current === job) setPending(false);
    });
  }
  const command = (operation, args) =>
    run(() => collection.timerGrid(operation, args));
  const openMenu = (key, trigger = document.activeElement) => {
    const rect = trigger?.getBoundingClientRect();
    command('columnMenu', {
      key,
      x: Math.max(0, rect?.left ?? 0),
      y: Math.min(innerHeight, rect?.bottom ?? 0),
    });
  };
  const save = (row, property, value) => {
    if (property === NAME && (typeof value !== 'string' || value.trim() === ''))
      return;
    if (!row && value === null) return;
    if (row)
      return run(() => collection.patch(row.subject, { [property]: value }));
    return run(() =>
      collection.create({ [NAME]: 'Untitled entry', [property]: value }),
    );
  };
  const clearCells = cells => {
    const patches = new Map();
    for (const [index, column] of cells) {
      const row = snapshot.rows[index];
      if (!row?.canWrite || !column.property || column.property === NAME)
        continue;
      if (!patches.has(row.subject)) patches.set(row.subject, {});
      patches.get(row.subject)[column.property] = null;
    }
    return run(async () => {
      for (const [subject, patch] of patches)
        await collection.patch(subject, patch);
    });
  };
  const start = params => queueTimer(() => collection.timerAction(params));

  return (
    <ThemeProvider theme={theme}>
      <TableHostProvider value={{ hasControlLock }}>
        <GridContext.Provider
          value={{
            collection,
            snapshot,
            grid,
            pending,
            openMenu,
            run,
            queueTimer,
            command,
            save,
          }}
        >
          <main data-testid='timer-view'>
            <ScreenReaderLabel id='timer-grid-label'>
              Time entries
            </ScreenReaderLabel>
            {snapshot.canWrite && (
              <TimerStartBar
                exclusive={snapshot.config.exclusive !== false}
                setExclusive={exclusive =>
                  queueTimer(() => collection.setConfig({ exclusive }))
                }
                onStart={name => start({ action: 'create', name })}
              />
            )}
            {error && <p role='alert'>{error}</p>}
            <FancyTable
              readOnly={!snapshot.canWrite}
              busy={grid.rowsLoading}
              columns={grid.columns}
              columnSizes={grid.sizes}
              itemCount={snapshot.rows.length + (snapshot.canWrite ? 1 : 0)}
              itemKey={index => snapshot.rows[index]?.subject ?? 'draft'}
              columnToKey={column => column.key}
              labelledBy='timer-grid-label'
              onClearCells={clearCells}
              onRowExpand={index => {
                const row = snapshot.rows[index];
                if (row) void run(() => collection.open(row.subject));
              }}
              onCellResize={sizes => command('resize', { sizes })}
              onColumnReorder={(from, to) => command('reorder', { from, to })}
              HeadingComponent={ColumnHeading}
              NewColumnButtonComponent={NewColumn}
              FooterComponent={GridFooter}
            >
              {RenderRow}
            </FancyTable>
          </main>
        </GridContext.Provider>
      </TableHostProvider>
    </ThemeProvider>
  );
}

export async function view({ root, store }) {
  const collection = store.collection;
  const initial = await collection.snapshot();
  if (
    !initial.config?.timerGrid ||
    typeof collection.timerGrid !== 'function'
  ) {
    throw new Error('This host does not support the Timer grid.');
  }
  const app = createRoot(root);
  app.render(
    <DropdownPortalContext.Provider value={{ current: document.body }}>
      <ControlLockProvider>
        <TimerGrid collection={collection} initial={initial} />
      </ControlLockProvider>
    </DropdownPortalContext.Provider>,
  );
  window.addEventListener('pagehide', () => app.unmount(), { once: true });
}
