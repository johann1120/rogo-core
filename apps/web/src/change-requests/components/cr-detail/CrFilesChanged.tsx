'use client';

// The plan panel's Files changed tab: every code file the change request
// changed, put together from the page's per-phase reads
// (`PhaseChangesProvider`, so a tab switch fetches nothing), and its label's
// count. A file opens the diff of the latest phase that touched it — the
// file's most recent change — in the step cards' own popup.

import { useMemo, useRef, useState } from 'react';

import { useSharedPhaseChanges } from '@/change-requests/features/changes/api';
import { type MergedChanges, mergePhaseChanges } from '@/change-requests/features/changes/merge';
import type { FileChangeFacts } from '@/change-requests/lib/fileChanges';

import type { CrSnapshot } from '../../lib/snapshotTypes';
import { FilesChanged, type FilesChangedState } from './kit/FilesChanged';
import { useFileDialog } from './kit/useFileDialog';

function useMergedChanges(snapshot: CrSnapshot) {
  const shared = useSharedPhaseChanges(snapshot);
  const merged = useMemo(
    () => mergePhaseChanges(shared.byPhase, snapshot),
    [shared.byPhase, snapshot],
  );
  return { shared, merged };
}

function stateOf(merged: MergedChanges, errors: ReadonlyMap<string, string>): FilesChangedState {
  const failed = [...errors.values()];
  if (failed.length > 0) return { kind: 'error', message: failed.join('; ') };
  return merged.pending.length > 0 ? { kind: 'loading' } : { kind: 'ready' };
}

/**
 * The tab's label: "Files changed 22", the count of code files. No count
 * until every phase is read — a number while one is loading, or after a
 * read failed, would be a fabricated fact.
 */
export function FilesChangedLabel({ snapshot }: { readonly snapshot: CrSnapshot }) {
  const { shared, merged } = useMergedChanges(snapshot);
  const known = stateOf(merged, shared.errors).kind === 'ready';
  return (
    <>
      Files changed
      {known && (
        <>
          {' '}
          <span className="tabular-nums text-muted-foreground" data-testid="files-changed-count">
            {merged.files.length}
          </span>
        </>
      )}
    </>
  );
}

export function CrFilesChanged({ snapshot }: { readonly snapshot: CrSnapshot }) {
  const { shared, merged } = useMergedChanges(snapshot);
  // The phase whose diff the popup shows: set on the click, before `open`
  // asks `loadDiff` for it.
  const phaseRef = useRef<string | null>(null);
  const [phaseId, setPhaseId] = useState<string | null>(null);
  const changes = useMemo(() => {
    const wire = phaseId === null ? undefined : shared.byPhase.get(phaseId);
    if (wire === undefined) return;
    return new Map<string, FileChangeFacts>(
      wire.files.map((f) => [f.path, { op: f.op, additions: f.additions, deletions: f.deletions }]),
    );
  }, [shared.byPhase, phaseId]);
  const { open, dialog } = useFileDialog(changes, (path) => {
    const at = phaseRef.current;
    if (at === null) return Promise.resolve({ diff: '', truncated: false });
    return shared.loadDiff(at, path);
  });

  const phaseLabel = (id: string) => {
    const phase = snapshot.phases.find((p) => p.phase.id === id)?.phase;
    return phase === undefined ? id : `Phase ${String(phase.phaseNumber)}`;
  };

  return (
    <>
      <FilesChanged
        rows={merged.files}
        state={stateOf(merged, shared.errors)}
        notCaptured={merged.notCaptured.map((id) => phaseLabel(id))}
        onOpen={(path, at) => {
          if (at === undefined) return;
          phaseRef.current = at;
          setPhaseId(at);
          open(path);
        }}
      />
      {dialog}
    </>
  );
}
