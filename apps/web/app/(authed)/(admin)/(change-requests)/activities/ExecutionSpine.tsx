'use client';

import type { Activity, Agent, EffectiveAssignmentRow, ScopeLevel } from '@rogo/api-schemas';
import { useMemo, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';

import {
  buildRows,
  DEFAULT_SORT,
  filterRows,
  type Sort,
  type SortKey,
  sortRows,
  unassignedCount,
} from './rows';
import { type LockedRun, SPINE_COLUMN_COUNT, StepRow } from './StepRow';

// One flat table of activities, in pipeline order. The operator does their own
// grouping — sort a column to bring every dsh step (or every design step)
// together, type in the filter to keep only what they came for.
//
// One activity is one BLOCK, not always one line: an activity whose assignment
// is keyed on an assurance level runs a different agent depending on what the
// design triage resolved, and one line can only state one of those. The keyed
// line sits directly under the activity it belongs to, repeats none of its
// cells, and travels with it through every sort.
//
// Only one editor open at a time, keyed on the LINE (`item.key`) rather than
// the activity type — opening the editor on an activity's L3 line must not
// open it on the line above.

// Must match the cell order in `StepRow` exactly — SPINE_COLUMN_COUNT there
// is the count these add up to, plus the unlabelled Change column.
const COLUMNS: readonly { key: SortKey; label: string }[] = [
  { key: 'activity', label: 'Activity' },
  { key: 'type', label: 'Type' },
  { key: 'stage', label: 'Stage' },
  { key: 'harness', label: 'Harness' },
  { key: 'session', label: 'Session' },
  { key: 'model', label: 'Model' },
  { key: 'effort', label: 'Effort' },
  { key: 'assurance', label: 'Assurance level' },
  { key: 'source', label: 'Source' },
];

// The header's two sort affordances — the accessible state and the visible
// arrow — read off the same two facts, so a screen reader and the glyph can
// never disagree about which column is sorted which way.
function ariaSort(sort: Sort, key: SortKey): 'ascending' | 'descending' | 'none' {
  if (sort.key !== key) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

function sortArrow(sort: Sort, key: SortKey): string {
  if (sort.key !== key) return '';
  return sort.dir === 'asc' ? '↑' : '↓';
}

export function ExecutionSpine({
  rows,
  activities,
  agents,
  scope,
  scopeId,
  lockedRuns,
}: {
  readonly rows: readonly EffectiveAssignmentRow[];
  readonly activities: readonly Activity[];
  readonly agents: readonly Agent[];
  readonly scope: ScopeLevel;
  readonly scopeId: string | null;
  // CR Execution tab only (Phase 5) — a completed record locks its line.
  readonly lockedRuns?: ReadonlyMap<string, LockedRun> | undefined;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);

  const all = useMemo(
    () => buildRows(rows, activities, agents, scope),
    [rows, activities, agents, scope],
  );
  const visible = useMemo(() => sortRows(filterRows(all, query), sort), [all, query, sort]);

  const unassigned = useMemo(() => unassignedCount(all), [all]);

  function toggle(key: string): void {
    setOpenKey((current) => (current === key ? null : key));
  }

  // First click on a new column sorts it ascending; clicking the sorted
  // column flips direction. There is no third "off" state — the table is
  // always in SOME order, and "pipeline" is the one to come back to.
  function sortBy(key: SortKey): void {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' },
    );
  }

  if (all.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No live activities to show at this scope.</p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {scope === 'global' && unassigned > 0 && (
        <p
          role="status"
          className="rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          {unassigned === 1
            ? '1 activity has no global assignment — a request that reaches it stalls.'
            : `${String(unassigned)} activities have no global assignment — a request that reaches one stalls.`}{' '}
          Apply the default policy, top right, to fill them.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Label htmlFor="activity-filter" className="sr-only">
          Filter activities
        </Label>
        <Input
          id="activity-filter"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Filter — name, type, stage, harness, model, level…"
          className="w-full max-w-sm"
        />
        <span className="text-xs tabular-nums text-muted-foreground">
          {visible.length === all.length
            ? `${String(all.length)} activities`
            : `${String(visible.length)} of ${String(all.length)} activities`}
        </span>
        {sort.key !== DEFAULT_SORT.key && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSort(DEFAULT_SORT);
            }}
          >
            Pipeline order
          </Button>
        )}
      </div>

      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border">
            {COLUMNS.map((column) => (
              <th
                key={column.key}
                scope="col"
                aria-sort={ariaSort(sort, column.key)}
                className="pb-2 pr-4 text-left text-xs font-normal text-muted-foreground"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto p-0 text-xs font-normal text-muted-foreground"
                  onClick={() => {
                    sortBy(column.key);
                  }}
                >
                  {column.label}
                  <span aria-hidden="true" className="ml-1">
                    {sortArrow(sort, column.key)}
                  </span>
                </Button>
              </th>
            ))}
            <th scope="col" className="pb-2">
              <span className="sr-only">Change</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={SPINE_COLUMN_COUNT} className="py-4 text-sm text-muted-foreground">
                Nothing matches “{query}”. Clear the filter to see every activity.
              </td>
            </tr>
          ) : (
            visible.map((item) => (
              <StepRow
                key={item.key}
                item={item}
                agents={agents}
                scope={scope}
                scopeId={scopeId}
                isOpen={openKey === item.key}
                onToggle={() => {
                  toggle(item.key);
                }}
                locked={lockedRuns?.get(item.activityType)}
              />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
