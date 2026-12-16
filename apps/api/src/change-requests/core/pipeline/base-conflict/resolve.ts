// A merge conflict's decisions → each file as the merge writes it (_plans/merge-conflict-with-main.md
// 4.2). Pure.
//
// A text file's marked text (the merge's own, read again from `IGitService.mergeConflicts`) is cut
// into its text and its conflicts (`parseMarked`), and every conflict is replaced by its decision:
// the target's side (`left`), this change request's (`right`), or the text a person approved —
// Claude's (`approved`) or their own (`edited`). A whole-file conflict takes one side whole,
// which removes the file where that side has none; a rename's paths are settled together.
// Nothing is guessed: an undecided conflict refuses the lot.

import type {
  MergeConflictFile,
  ResolvedPath,
} from '../../../../shared/core/ports/GitService.port.js';
import type { BaseConflictItem } from '../../domain/base-conflict.js';

import { UndecidedConflictsError } from './errors.js';
import { type MarkerLabels, parseMarked } from './hunks.js';

// The line ending a region's text ends with; '' when it ends without one (the file's last line).
function endingOf(text: string): string {
  if (text.endsWith('\r\n')) return '\r\n';
  return text.endsWith('\n') ? '\n' : '';
}

// A decided text, ended as the region it replaces ended: a person's edit in a text box loses its
// last newline, and the next line of the file must not run on into it.
export function fitRegion(text: string, region: string): string {
  if (text === '') return text;
  const ending = endingOf(region);
  return ending === '' || text.endsWith('\n') ? text : `${text}${ending}`;
}

// What one decided text conflict puts in the file.
function decidedText(item: BaseConflictItem): string {
  const decision = item.decision;
  if (decision === null) throw new UndecidedConflictsError(1);
  const region = item.right ?? item.left ?? '';
  switch (decision.outcome) {
    case 'left': {
      return item.left ?? '';
    }
    case 'right': {
      return item.right ?? '';
    }
    case 'approved':
    case 'edited': {
      return fitRegion(decision.text ?? '', region);
    }
  }
}

function sideOf(item: BaseConflictItem): 'ours' | 'theirs' {
  const outcome = item.decision?.outcome;
  // Left is the target branch — `theirs` to the merge; right is this change request — `ours`.
  if (outcome === 'left') return 'theirs';
  if (outcome === 'right') return 'ours';
  throw new Error(
    `${item.path} is a whole-file conflict: it takes one side, not ${String(outcome)}`,
  );
}

function wholeFile(file: MergeConflictFile, item: BaseConflictItem): ResolvedPath[] {
  const take = sideOf(item);
  const paths = [file.path, file.oursPath, file.theirsPath].filter((p): p is string => p !== null);
  return [...new Set(paths)].map((path) => ({ path, take }));
}

function textFile(
  file: MergeConflictFile,
  items: readonly BaseConflictItem[],
  labels: MarkerLabels,
): ResolvedPath {
  const parsed = file.marked === null ? null : parseMarked(file.marked, labels);
  if (parsed?.conflicts.length !== items.length) {
    throw new Error(`${file.path}: its conflicts are not the ones decided`);
  }
  const content = parsed.pieces
    .map((piece) => {
      if ('text' in piece) return piece.text;
      const item = items[piece.conflict];
      if (item === undefined) throw new Error(`${file.path}: no decision for its conflict`);
      return decidedText(item);
    })
    .join('');
  return { path: file.path, content };
}

/**
 * Every conflicted file of the merge, as its decisions leave it — in the merge's order. The items
 * are the stored ones, which the caller has checked are what the merge leaves (`itemsOf` over the
 * same files); `labels` are the two commits the files were read with.
 */
export function resolvedPaths(
  files: readonly MergeConflictFile[],
  items: readonly BaseConflictItem[],
  labels: MarkerLabels,
): ResolvedPath[] {
  const undecided = items.filter((item) => item.decision === null).length;
  if (undecided > 0) throw new UndecidedConflictsError(undecided);
  return files.flatMap((file) => {
    const own = items
      .filter((item) => item.path === file.path)
      .toSorted((a, b) => a.ordinal - b.ordinal);
    const [first] = own;
    if (first === undefined) throw new Error(`${file.path}: no conflict of it was stored`);
    if (first.kind === 'file') return wholeFile(file, first);
    return [textFile(file, own, labels)];
  });
}
