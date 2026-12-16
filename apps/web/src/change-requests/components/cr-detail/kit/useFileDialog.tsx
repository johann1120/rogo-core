'use client';

// Every implementation/review card that lists files repeats the same shape:
// a path is a button, clicking it opens `FileDialog` over whatever `/changes`
// knows about that path, fetching the diff on demand when the row itself
// didn't already carry one. One hook, so the five Phase 4/5 panels don't each
// hand-roll their own open-state and loading dance.

import { useState } from 'react';

import type { FileChangeFacts, FileDiffFacts } from '@/change-requests/lib/fileChanges';

import { FileDialog } from './FileDialog';

export interface FileDialogController {
  readonly open: (path: string, line?: number) => void;
  readonly dialog: React.ReactNode;
}

function diffFactsOf(
  facts: FileChangeFacts | undefined,
  loaded: { path: string; facts: FileDiffFacts } | null,
  path: string,
): FileDiffFacts | undefined {
  if (loaded !== null && loaded.path === path) return loaded.facts;
  if (facts?.diff === undefined) return undefined;
  return { diff: facts.diff, truncated: facts.truncated ?? false };
}

export function useFileDialog(
  changes: ReadonlyMap<string, FileChangeFacts> | undefined,
  loadDiff: ((path: string) => Promise<FileDiffFacts>) | undefined,
): FileDialogController {
  const [target, setTarget] = useState<{ path: string; line?: number } | null>(null);
  const [loaded, setLoaded] = useState<{ path: string; facts: FileDiffFacts } | null>(null);

  const open = (path: string, line?: number): void => {
    setTarget(line === undefined ? { path } : { path, line });
    const facts = changes?.get(path);
    if (loadDiff !== undefined && facts?.diff === undefined) {
      loadDiff(path)
        .then((fetched) => {
          setLoaded({ path, facts: fetched });
        })
        .catch(() => {
          setLoaded({ path, facts: { diff: '', truncated: false } });
        });
    }
  };

  if (target === null) return { open, dialog: null };

  const facts = changes?.get(target.path);
  const diffFacts = diffFactsOf(facts, loaded, target.path);

  const dialog = (
    <FileDialog
      open
      onClose={() => {
        setTarget(null);
      }}
      path={target.path}
      {...(facts?.op === undefined ? {} : { op: facts.op })}
      {...(facts === undefined ? {} : { additions: facts.additions, deletions: facts.deletions })}
      {...(diffFacts === undefined ? {} : { diff: diffFacts.diff, truncated: diffFacts.truncated })}
      {...(target.line === undefined ? {} : { scrollToLine: target.line })}
    />
  );
  return { open, dialog };
}
