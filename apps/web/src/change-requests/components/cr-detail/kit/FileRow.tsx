'use client';

// One row per file in a diff/deliverable list — always a real button, never a
// bare path. A file that cannot be opened (no diff, no content) should never
// be listed at all, so this component does not offer a disabled/inert state:
// the caller either has an `onOpen` worth wiring or leaves the file out.

import { Button } from '@/shared/components/ui/button';
import { diffCount, opBadge } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export function FileRow({
  path,
  op,
  additions,
  deletions,
  isTest,
  onOpen,
}: {
  readonly path: string;
  // e.g. 'A' | 'M' | 'D' | 'R', or 'create'/'modify'/'delete' — opaque here,
  // just fed to opBadge().
  readonly op?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly isTest?: boolean;
  readonly onOpen: () => void;
}) {
  const badge = op === undefined ? undefined : opBadge(op);
  const counts =
    additions !== undefined || deletions !== undefined
      ? diffCount(additions ?? 0, deletions ?? 0)
      : undefined;

  return (
    <Button
      variant="ghost"
      className="h-auto w-full justify-between gap-3 rounded-none border-b border-border px-2 py-1.5 font-normal"
      onClick={onOpen}
      data-testid="file-row"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {badge !== undefined && (
          <span className={cn('w-4 font-mono text-xs', badge.cls)}>{badge.char}</span>
        )}
        <span className="min-w-0 truncate font-mono text-xs">{path}</span>
      </span>
      <span className="flex shrink-0 items-center gap-3 text-xs">
        {isTest === true && <span className="text-muted-foreground">test</span>}
        {counts !== undefined && (
          <span className="tabular-nums">
            <span className="text-success">{counts.additions}</span>{' '}
            <span className="text-destructive">{counts.deletions}</span>
          </span>
        )}
      </span>
    </Button>
  );
}
