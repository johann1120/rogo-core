'use client';

// One file, full overlay — a unified diff or plain content, never both. Built
// entirely on <Dialog>: this component owns only the body (line numbering,
// coloring, the scroll-to-line behaviour), never the header chrome or the
// scroll box, both of which <Dialog> already provides.

import { useEffect, useRef } from 'react';

import { Dialog } from '@/shared/components/ui/dialog';
import { diffCount, diffLineClass, opBadge } from '@/shared/lib/status';

interface DiffRow {
  readonly key: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly text: string;
}

// `@@ -oldStart,oldLen +newStart,newLen @@` — oldLen/newLen are unused, so
// this reads only the two start numbers. Hand-rolled rather than a regex: a
// pattern general enough to accept both the `,len` and bare-number forms
// pairs two adjacent digit-quantified groups, which is exactly the shape
// static ReDoS linting (rightly) refuses to pass.
function parseHunkHeader(line: string): { oldStart: number; newStart: number } | undefined {
  if (!line.startsWith('@@ -')) return undefined;
  const rest = line.slice(4);
  const plusAt = rest.indexOf(' +');
  if (plusAt === -1) return undefined;
  const oldStart = Number.parseInt(rest.slice(0, plusAt).split(',')[0] ?? '', 10);
  const newStart = Number.parseInt(rest.slice(plusAt + 2).split(',')[0] ?? '', 10);
  if (Number.isNaN(oldStart) || Number.isNaN(newStart)) return undefined;
  return { oldStart, newStart };
}

// Drops the `diff --git`/`index`/`---`/`+++` preamble (everything before the
// first hunk header) and turns the rest into one row per content line, each
// carrying the running old/new line numbers a unified diff never repeats.
function parseDiffRows(diff: string): DiffRow[] {
  const lines = diff.split('\n');
  const start = lines.findIndex((line) => line.startsWith('@@'));
  if (start === -1) return [];

  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let rowIndex = 0;

  for (const line of lines.slice(start)) {
    const hunk = parseHunkHeader(line);
    if (hunk !== undefined) {
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ key: `r${String(rowIndex)}`, newLine, text: line });
      newLine += 1;
    } else if (line.startsWith('-')) {
      rows.push({ key: `r${String(rowIndex)}`, oldLine, text: line });
      oldLine += 1;
    } else {
      rows.push({ key: `r${String(rowIndex)}`, oldLine, newLine, text: line });
      oldLine += 1;
      newLine += 1;
    }
    rowIndex += 1;
  }
  return rows;
}

const TRUNCATED_NOTE = 'Diff cut at 20,000 lines. Open the worktree in VS Code to read the rest.';

function LineNumber({ value }: { readonly value: number | undefined }) {
  return (
    <span className="w-10 shrink-0 select-none text-right tabular-nums text-muted-foreground">
      {value ?? ''}
    </span>
  );
}

function DiffBody({ diff }: { readonly diff: string }) {
  const rows = parseDiffRows(diff);
  return (
    <>
      {rows.map((row) => (
        <div
          key={row.key}
          data-line={row.newLine ?? row.oldLine}
          className="flex gap-2"
          style={{ contentVisibility: 'auto' }}
        >
          <LineNumber value={row.oldLine} />
          <LineNumber value={row.newLine} />
          <span className={`whitespace-pre ${diffLineClass(row.text)}`}>{row.text}</span>
        </div>
      ))}
    </>
  );
}

function ContentBody({ content }: { readonly content: string }) {
  const lines = content.split('\n');
  return (
    <>
      {lines.map((line, i) => {
        const lineNumber = i + 1;
        return (
          <div
            key={lineNumber}
            data-line={lineNumber}
            className="flex gap-2"
            style={{ contentVisibility: 'auto' }}
          >
            <LineNumber value={lineNumber} />
            <span className="whitespace-pre">{line}</span>
          </div>
        );
      })}
    </>
  );
}

export function FileDialog({
  open,
  onClose,
  path,
  op,
  additions,
  deletions,
  diff,
  content,
  truncated,
  scrollToLine,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly path: string;
  readonly op?: string;
  readonly additions?: number;
  readonly deletions?: number;
  // Raw output of `git diff <from> [<to>] -- <path>`, may include a short
  // preamble before the first `@@` hunk header.
  readonly diff?: string;
  // Plain file text, used when there is no diff (e.g. a produced document
  // with no repo history yet). Mutually exclusive with `diff`.
  readonly content?: string;
  readonly truncated?: boolean;
  // Scroll this line (NEW-side line number in diff mode, or line number in
  // content mode) into view on open.
  readonly scrollToLine?: number;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || scrollToLine === undefined) return;
    bodyRef.current
      ?.querySelector(`[data-line="${String(scrollToLine)}"]`)
      ?.scrollIntoView({ block: 'center' });
  }, [open, scrollToLine]);

  const badge = op === undefined ? undefined : opBadge(op);
  const counts =
    additions !== undefined || deletions !== undefined
      ? diffCount(additions ?? 0, deletions ?? 0)
      : undefined;

  const title = (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="min-w-0 truncate font-mono text-sm">{path}</span>
      <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
        {badge !== undefined && <span>{badge.label}</span>}
        {counts !== undefined && (
          <span className="tabular-nums">
            <span className="text-success">{counts.additions}</span>{' '}
            <span className="text-destructive">{counts.deletions}</span>
          </span>
        )}
      </span>
    </div>
  );

  const hasDiff = diff !== undefined && diff.length > 0;
  const hasContent = content !== undefined && content.length > 0;

  return (
    <Dialog size="wide" open={open} onClose={onClose} title={title}>
      <div ref={bodyRef} className="overflow-x-auto font-mono text-xs">
        {hasDiff && <DiffBody diff={diff} />}
        {!hasDiff && hasContent && <ContentBody content={content} />}
        {!hasDiff && !hasContent && (
          <p className="text-muted-foreground">No changes captured for this file.</p>
        )}
        {truncated === true && <p className="mt-2 text-muted-foreground">{TRUNCATED_NOTE}</p>}
      </div>
    </Dialog>
  );
}
