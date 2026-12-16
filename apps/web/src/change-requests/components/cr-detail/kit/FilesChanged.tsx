'use client';

// Every code file a change request — or one phase of it — changed: a totals
// line, then the files grouped by folder, each a `FileRow` that opens its
// diff. The plan panel's Files changed tab and the developer step panel both
// render it, so the CR's files read the same wherever they appear.
//
// Code only: pipeline records (`_rogo/`, `_adf/`) never appear here, by
// decision (2026-10-14) — a caller that wants to count them folds them
// beside this, as the developer panel does.
//
// Nothing shown is never a fabricated fact: a read that failed says so, a
// phase whose changes were never captured says so, and "No files changed
// yet" appears only when every phase was read and none changed a code file.

import { useState } from 'react';

import { Disclosure } from '@/shared/components/ui/disclosure';
import { LoadError } from '@/shared/components/ui/load-error';
import { diffCount } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { isPipelineRecord } from '../../../lib/fileChanges';
import { FOLD_HEADING } from '../stepPanelKit';
import { FileRow } from './FileRow';
import { type NumberItem, Numbers } from './Numbers';

export interface FilesChangedRow {
  readonly path: string;
  /** git's letter (`A`/`M`/`D`/`R`) or the agent's `create`/`modify`/`delete`. */
  readonly op?: string | undefined;
  /** Absent when git has no counts for the file (not captured). */
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly isTest?: boolean | undefined;
  /** The phases that touched it, in phase order; a click opens the last one's diff. */
  readonly phases: readonly string[];
}

export type FilesChangedState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready' };

// The repository-root files' group: a key no folder can have, shown as "root".
const ROOT_GROUP = '';
// Monorepo roots one level deeper: `apps/web`, `packages/api-schemas`.
const TWO_LEVEL_ROOTS = new Set(['apps', 'packages']);

/**
 * The folder a path is grouped under: its first segment, or its first two
 * under `apps/` or `packages/`; a file at the repository root is in the root group (`''`, shown as
 * "root" — no folder, not even one named `root`, shares it).
 */
export function folderOf(path: string): string {
  const parts = path.split('/');
  if (parts.length === 1) return ROOT_GROUP;
  const [first = '', second] = parts;
  if (TWO_LEVEL_ROOTS.has(first) && parts.length > 2 && second !== undefined) {
    return `${first}/${second}`;
  }
  return first;
}

interface Group {
  readonly folder: string;
  readonly rows: readonly FilesChangedRow[];
}

// Groups in path order, root files first; files in path order within each.
export function groupByFolder(rows: readonly FilesChangedRow[]): Group[] {
  const byFolder = new Map<string, FilesChangedRow[]>();
  for (const row of rows.toSorted((a, b) => a.path.localeCompare(b.path))) {
    const folder = folderOf(row.path);
    const list = byFolder.get(folder) ?? [];
    list.push(row);
    byFolder.set(folder, list);
  }
  return [...byFolder.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([folder, list]) => ({ folder, rows: list }));
}

function totalsOf(rows: readonly FilesChangedRow[]): NumberItem[] {
  const items: NumberItem[] = [{ value: rows.length, label: rows.length === 1 ? 'file' : 'files' }];
  const counted = rows.filter((r) => r.additions !== undefined || r.deletions !== undefined);
  if (counted.length === 0) return items;
  const sum = counted.reduce(
    (acc, r) => ({
      additions: acc.additions + (r.additions ?? 0),
      deletions: acc.deletions + (r.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );
  const counts = diffCount(sum.additions, sum.deletions);
  items.push({
    value: (
      <>
        <span className="text-success">{counts.additions}</span>{' '}
        <span className="text-destructive">{counts.deletions}</span>
      </>
    ),
    label: 'lines',
  });
  return items;
}

// One folder's files, open until the operator folds it.
function FolderGroup({
  folder,
  count,
  children,
}: {
  readonly folder: string;
  readonly count: number;
  readonly children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <Disclosure
      open={open}
      onToggle={setOpen}
      summaryClassName={cn('py-1 font-mono', FOLD_HEADING)}
      summary={`${folder === ROOT_GROUP ? 'root' : folder} (${String(count)})`}
      data-testid="files-group"
    >
      {children}
    </Disclosure>
  );
}

export function FilesChanged({
  rows,
  state,
  notCaptured = [],
  onOpen,
  renderExtra,
  totals = true,
}: {
  readonly rows: readonly FilesChangedRow[];
  readonly state: FilesChangedState;
  /** Labels of the phases committed with no capture: their files are not known. */
  readonly notCaptured?: readonly string[];
  readonly onOpen: (path: string, phaseId: string | undefined) => void;
  /** Anything shown under one file's row — the developer's per-file summary. */
  readonly renderExtra?: (path: string) => React.ReactNode;
  /** False when the caller shows its own numbers line. */
  readonly totals?: boolean;
}) {
  const code = rows.filter((r) => !isPipelineRecord(r.path));
  const groups = groupByFolder(code);

  if (state.kind === 'error') {
    return <LoadError what="the files this change request changed" error={state.message} />;
  }

  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="files-changed">
      {totals && code.length > 0 && <Numbers items={totalsOf(code)} />}
      {notCaptured.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="files-not-captured">
          {`${notCaptured.join(', ')}: changes not captured`}
        </p>
      )}
      {state.kind === 'loading' && (
        <p className="text-xs text-muted-foreground" data-testid="files-loading">
          Loading the changed files…
        </p>
      )}
      {state.kind === 'ready' && code.length === 0 && notCaptured.length === 0 && (
        <p className="text-xs text-muted-foreground" data-testid="files-empty">
          No files changed yet
        </p>
      )}
      {groups.map((group) => (
        <FolderGroup key={group.folder} folder={group.folder} count={group.rows.length}>
          {group.rows.map((row) => (
            <div key={row.path}>
              <FileRow
                path={row.path}
                {...(row.op === undefined ? {} : { op: row.op })}
                {...(row.isTest === undefined ? {} : { isTest: row.isTest })}
                {...(row.additions === undefined && row.deletions === undefined
                  ? {}
                  : { additions: row.additions ?? 0, deletions: row.deletions ?? 0 })}
                onOpen={() => {
                  onOpen(row.path, row.phases.at(-1));
                }}
              />
              {renderExtra?.(row.path)}
            </div>
          ))}
        </FolderGroup>
      ))}
    </div>
  );
}
