import { createContext, useContext, useEffect, useState } from 'react';
import {
  TotalsAmount,
  TotalsButton,
  TotalsCell,
  TotalsCountCell,
  TotalsFillerCell,
  TotalsHint,
  TotalsLabel,
  TotalsRow,
  TotalsUnavailable,
  TotalsValue,
} from '@tomic/table';
import { DropdownMenu } from '@tomic/ui/components/Dropdown/index';

const labels = {
  sum: 'Sum',
  count: 'Count',
  avg: 'Average',
  min: 'Minimum',
  max: 'Maximum',
};
const TriggerContent = createContext(null);

function Trigger({ ref, id, menuId, isActive, onClick }) {
  const { content, label } = useContext(TriggerContent);

  return (
    <TotalsButton
      ref={ref}
      id={id}
      type='button'
      onClick={onClick}
      aria-controls={menuId}
      aria-expanded={isActive}
      aria-haspopup='menu'
      aria-label={label}
      title={label}
    >
      {content}
    </TotalsButton>
  );
}

function TotalMenu({ label, content, items }) {
  return (
    <TriggerContent.Provider value={{ label, content }}>
      <DropdownMenu Trigger={Trigger} items={items} />
    </TriggerContent.Provider>
  );
}

export function Totals({ columns, grid, canWrite, command, openMenu }) {
  const [extraRows, setExtraRows] = useState(0);
  useEffect(() => setExtraRows(0), [grid.rowTotal]);
  const totals = new Map(
    grid.totals.map(total => [`${total.row}:${total.key}`, total]),
  );
  const rows = grid.rowTotal + extraRows;
  const count = grid.rowsLoading ? '' : grid.rowCount.toLocaleString();
  const clearBreakdown = {
    id: 'clear-breakdown',
    label: 'Clear breakdown',
    onClick: () => command('clearBreakdown'),
  };

  return Array.from({ length: rows }, (_, row) => {
    const countItems = [
      {
        id: 'add-row',
        label: 'Add a totals row',
        onClick: () => setExtraRows(1),
      },
      ...(rows > 1
        ? [
            {
              id: 'remove-row',
              label: 'Remove this totals row',
              onClick: () =>
                row < grid.rowTotal
                  ? command('removeTotal', { row })
                  : setExtraRows(0),
            },
          ]
        : []),
      {
        id: 'breakdown',
        label: grid.breakdown ? 'Change breakdown…' : 'Break down by…',
        onClick: () => openMenu('breakdown'),
      },
      ...(grid.breakdown ? [clearBreakdown] : []),
    ];

    return (
      <TotalsRow
        key={row}
        data-testid={row === 0 ? 'table-totals' : `table-totals-${row}`}
      >
        <TotalsCountCell aria-colindex={1}>
          {canWrite ? (
            <TotalMenu
              label={`${count} rows — the totals menu`}
              content={row === 0 ? count : ''}
              items={countItems}
            />
          ) : (
            row === 0 && count
          )}
        </TotalsCountCell>
        {columns.map((column, index) => {
          const total = totals.get(`${row}:${column.key}`);
          const content = total && (
            <TotalsValue>
              <TotalsLabel>{labels[total.fn]}</TotalsLabel>
              <TotalsAmount>{total.display}</TotalsAmount>
            </TotalsValue>
          );
          const pick = fn => command('total', { key: column.key, row, fn });

          return (
            <TotalsCell key={column.key} aria-colindex={index + 2}>
              {column.totals.length === 0 ? (
                <TotalsUnavailable>–</TotalsUnavailable>
              ) : canWrite ? (
                <TotalMenu
                  label={
                    total
                      ? `${labels[total.fn]} of ${column.label} — click to change`
                      : `Total ${column.label}`
                  }
                  content={
                    content || <TotalsHint data-hint='true'>Σ</TotalsHint>
                  }
                  items={[
                    { id: 'none', label: 'None', onClick: () => pick(null) },
                    ...column.totals.map(fn => ({
                      id: fn,
                      label: labels[fn],
                      onClick: () => pick(fn),
                    })),
                  ]}
                />
              ) : (
                content
              )}
            </TotalsCell>
          );
        })}
        <TotalsFillerCell aria-colindex={columns.length + 2} />
      </TotalsRow>
    );
  });
}
