'use client';

import type { ReactNode } from 'react';

import { type FixRef, useFixChanges } from '../../../features/changes/api';
import { type FileChangeFacts, isPipelineRecord } from '../../../lib/fileChanges';
import { FilesChanged } from '../kit/FilesChanged';
import { useFileDialog } from '../kit/useFileDialog';

function StoredFix({ fix }: { readonly fix: FixRef }) {
  const { state, loadDiff } = useFixChanges(fix);
  const code = state.kind === 'ready' ? state.files.filter((f) => !isPipelineRecord(f.path)) : [];
  const { open, dialog } = useFileDialog(
    new Map<string, FileChangeFacts>(
      code.map((f) => [f.path, { op: f.op, additions: f.additions, deletions: f.deletions }]),
    ),
    loadDiff,
  );
  if (state.kind === 'not_stored') {
    return (
      <p className="text-xs" data-testid="fix-files-not-stored">
        The files this fix changed were not stored.
      </p>
    );
  }
  if (state.kind === 'ready' && code.length === 0) {
    return (
      <p className="text-xs" data-testid="fix-files-none">
        This fix changed no code file.
      </p>
    );
  }
  return (
    <>
      <div className="max-h-96 min-w-0 overflow-auto" data-testid="fix-files-list">
        <FilesChanged
          rows={code.map((f) => ({
            path: f.path,
            op: f.op,
            additions: f.additions,
            deletions: f.deletions,
            phases: [fix.phaseId],
          }))}
          state={state.kind === 'ready' ? { kind: 'ready' } : state}
          onOpen={(path) => {
            open(path);
          }}
        />
      </div>
      {dialog}
    </>
  );
}

export function FixFiles({
  title,
  fix,
  previousLink,
  revisedLink,
}: {
  readonly title: string;
  readonly fix: FixRef | null;
  readonly previousLink: ReactNode;
  readonly revisedLink: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-2 rounded border p-2" data-testid="fix-files">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {fix === null ? (
        <p className="text-xs text-muted-foreground" data-testid="fix-files-unpublished">
          The files show here once the reviewer revision is published.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            From {previousLink} to {revisedLink}.
          </p>
          <StoredFix key={fix.reviewRecordId} fix={fix} />
        </>
      )}
    </section>
  );
}
