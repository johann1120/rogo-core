'use client';

// The developer's files on its Summary: a plain list by functional area — the area the detailed
// design placed the path in, else its folder — each file one clickable row that opens its diff,
// as on Detail. No per-file summary, no totals: Detail has those.

import type { FileChangeFacts, FileDiffFacts } from '@/change-requests/lib/fileChanges';
import { isPipelineRecord } from '@/change-requests/lib/fileChanges';

import { FileRow } from '../kit/FileRow';
import { folderOf } from '../kit/FilesChanged';
import { useFileDialog } from '../kit/useFileDialog';

export interface DeveloperFile {
  readonly path: string;
  readonly op: string;
  readonly isTest: boolean;
}

interface Group {
  readonly title: string;
  readonly files: readonly DeveloperFile[];
}

/** The files by the area each path lands in (`areaOf`), else by its folder; tests last. */
export function groupDeveloperFiles(
  files: readonly DeveloperFile[],
  areaOf: (path: string) => string | null,
): Group[] {
  const groups = new Map<string, DeveloperFile[]>();
  for (const file of files) {
    if (isPipelineRecord(file.path)) continue;
    const title = areaOf(file.path) ?? folderOf(file.path);
    groups.set(title, [...(groups.get(title) ?? []), file]);
  }
  return [...groups].map(([title, grouped]) => ({
    title,
    files: grouped.toSorted(
      (a, b) => Number(a.isTest) - Number(b.isTest) || a.path.localeCompare(b.path),
    ),
  }));
}

export function DeveloperFiles({
  files,
  areaOf,
  changes,
  loadDiff,
}: {
  readonly files: readonly DeveloperFile[];
  readonly areaOf: (path: string) => string | null;
  readonly changes?: ReadonlyMap<string, FileChangeFacts> | undefined;
  readonly loadDiff?: ((path: string) => Promise<FileDiffFacts>) | undefined;
}) {
  const { open, dialog } = useFileDialog(changes, loadDiff);
  const groups = groupDeveloperFiles(files, areaOf);
  if (groups.length === 0) return null;
  return (
    <section aria-label="Files changed" className="flex flex-col gap-3" data-testid="summary-files">
      {groups.map((g) => (
        <div key={g.title} className="flex flex-col gap-0.5">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {g.title}
          </h3>
          {g.files.map((f) => {
            const facts = changes?.get(f.path);
            return (
              <FileRow
                key={f.path}
                path={f.path}
                op={facts?.op ?? f.op}
                isTest={f.isTest}
                {...(facts === undefined
                  ? {}
                  : { additions: facts.additions, deletions: facts.deletions })}
                onOpen={() => {
                  open(f.path);
                }}
              />
            );
          })}
        </div>
      ))}
      {dialog}
    </section>
  );
}
