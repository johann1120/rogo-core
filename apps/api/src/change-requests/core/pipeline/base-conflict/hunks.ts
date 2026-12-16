// A merge conflict's files → its conflicts (_plans/merge-conflict-with-main.md 1.3). Pure.
//
// A content conflict's marked text (diff3, from `IGitService.mergeConflicts`) is cut into its
// conflicts — left (the target branch), base, right (this change request), three lines of
// context each side, the line it starts at — and the text between them, which `resolve.ts`
// puts back around each decision. Any other file is one file-level conflict. The limits of Open
// decision H turn the files involved into file-level conflicts: a file with a side over
// `MAX_SIDE_CHARS`, and every file when the merge holds more than `MAX_CONFLICTS`.
//
// The markers are matched by their labels — `<<<<<<< <ours>` and `>>>>>>> <theirs>`, the two
// commits as the merge was given them — so a line of the file that merely looks like a marker
// stays text. Inside this change request's side only `|||||||` ends it, inside the base only
// `=======`, inside the target's only the closing marker. Text that cannot be read this way is
// one file-level conflict, never a guess.

import type { MergeConflictFile } from '../../../../shared/core/ports/GitService.port.js';
import {
  type FileConflictWhy,
  MAX_CONFLICTS,
  MAX_SIDE_CHARS,
  type NewBaseConflictItem,
} from '../../domain/base-conflict.js';

const CONTEXT_LINES = 3;

export interface MarkerLabels {
  // This change request's commit, as the merge was given it.
  readonly ours: string;
  // The target branch's commit.
  readonly theirs: string;
}

export interface MarkedConflict {
  readonly left: string;
  readonly base: string | null;
  readonly right: string;
  readonly contextBefore: string;
  readonly contextAfter: string;
  readonly startLine: number;
}

// The file in order: text as merged, and each conflict by its index in `conflicts`.
export type MarkedPiece = { readonly text: string } | { readonly conflict: number };

export interface MarkedFile {
  readonly pieces: readonly MarkedPiece[];
  readonly conflicts: readonly MarkedConflict[];
}

// Each line with its own ending; the last may have none.
function linesOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', from)) {
    out.push(text.slice(from, end + 1));
    from = end + 1;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

function bare(line: string): string {
  if (line.endsWith('\r\n')) return line.slice(0, -2);
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

type RawPiece = { text: string[] } | { right: string; base: string | null; left: string };

// Where the reader is: in the merged text, or in a conflict's side — this change request's
// (right), the base, or the target's (left).
type Side = 'text' | 'right' | 'base' | 'left';

class MarkedReader {
  readonly raw: RawPiece[] = [];
  side: Side = 'text';
  private text: string[] = [];
  private right: string[] = [];
  private base: string[] = [];
  private left: string[] = [];

  constructor(private readonly labels: MarkerLabels) {}

  read(line: string): void {
    const plain = bare(line);
    switch (this.side) {
      case 'text': {
        if (plain === `<<<<<<< ${this.labels.ours}`) this.open();
        else this.text.push(line);
        break;
      }
      case 'right': {
        if (plain === '|||||||' || plain.startsWith('||||||| ')) this.side = 'base';
        else this.right.push(line);
        break;
      }
      case 'base': {
        if (plain === '=======') this.side = 'left';
        else this.base.push(line);
        break;
      }
      case 'left': {
        if (plain === `>>>>>>> ${this.labels.theirs}`) this.close();
        else this.left.push(line);
        break;
      }
    }
  }

  private open(): void {
    this.raw.push({ text: this.text });
    this.text = [];
    this.side = 'right';
  }

  private close(): void {
    this.raw.push({
      right: this.right.join(''),
      base: this.base.join(''),
      left: this.left.join(''),
    });
    [this.right, this.base, this.left] = [[], [], []];
    this.side = 'text';
  }

  end(): RawPiece[] {
    return [...this.raw, { text: this.text }];
  }
}

// Cuts marked text into its text and its conflicts; null when the markers do not close.
export function parseMarked(marked: string, labels: MarkerLabels): MarkedFile | null {
  const reader = new MarkedReader(labels);
  for (const line of linesOf(marked)) reader.read(line);
  if (reader.side !== 'text') return null;
  return withContext(reader.end());
}

function withContext(raw: readonly RawPiece[]): MarkedFile {
  const pieces: MarkedPiece[] = [];
  const conflicts: MarkedConflict[] = [];
  let line = 1;
  raw.forEach((piece, i) => {
    if ('text' in piece) {
      if (piece.text.length > 0) pieces.push({ text: piece.text.join('') });
      line += piece.text.length;
      return;
    }
    const before = raw.at(i - 1);
    const after = raw.at(i + 1);
    conflicts.push({
      left: piece.left,
      base: piece.base,
      right: piece.right,
      contextBefore:
        before !== undefined && 'text' in before ? before.text.slice(-CONTEXT_LINES).join('') : '',
      contextAfter:
        after !== undefined && 'text' in after ? after.text.slice(0, CONTEXT_LINES).join('') : '',
      startLine: line,
    });
    pieces.push({ conflict: conflicts.length - 1 });
    line += linesOf(piece.right).length;
  });
  return { pieces, conflicts };
}

const FILE_WHY: Readonly<Record<Exclude<MergeConflictFile['kind'], 'content'>, FileConflictWhy>> = {
  binary: 'binary',
  added_both: 'added_both',
  // Ours is this change request: right deleted it.
  deleted_ours: 'deleted_right',
  deleted_theirs: 'deleted_left',
  rename: 'rename',
  other: 'other',
};

function longest(...texts: (string | null)[]): number {
  return Math.max(0, ...texts.map((t) => t?.length ?? 0));
}

// One file-level conflict for the file; its sides kept unless one is over the limit.
function fileItem(
  file: MergeConflictFile,
  why: FileConflictWhy,
): Omit<NewBaseConflictItem, 'ordinal'> {
  const tooLarge =
    why === 'too_large' || longest(file.base, file.ours, file.theirs) > MAX_SIDE_CHARS;
  return {
    path: file.path,
    kind: 'file',
    why: tooLarge ? 'too_large' : why,
    leftPath: file.theirsPath,
    rightPath: file.oursPath,
    left: tooLarge ? null : file.theirs,
    right: tooLarge ? null : file.ours,
    base: tooLarge ? null : file.base,
    contextBefore: '',
    contextAfter: '',
    startLine: null,
  };
}

function textItems(
  file: MergeConflictFile,
  labels: MarkerLabels,
): Omit<NewBaseConflictItem, 'ordinal'>[] | null {
  if (file.marked === null) return null;
  const parsed = parseMarked(file.marked, labels);
  if (parsed === null || parsed.conflicts.length === 0) return null;
  return parsed.conflicts.map((c) => ({
    path: file.path,
    kind: 'text',
    why: null,
    leftPath: null,
    rightPath: null,
    left: c.left,
    right: c.right,
    base: c.base,
    contextBefore: c.contextBefore,
    contextAfter: c.contextAfter,
    startLine: c.startLine,
  }));
}

// Every conflict of the merge, numbered in file order then line order.
export function itemsOf(
  files: readonly MergeConflictFile[],
  labels: MarkerLabels,
): NewBaseConflictItem[] {
  const perFile = files.map((file) => {
    if (file.kind !== 'content') return [fileItem(file, FILE_WHY[file.kind])];
    const items = textItems(file, labels);
    if (items === null) return [fileItem(file, 'other')];
    const oversized = items.some((i) => longest(i.left, i.right, i.base) > MAX_SIDE_CHARS);
    return oversized ? [fileItem(file, 'too_large')] : items;
  });
  const total = perFile.reduce((n, items) => n + items.length, 0);
  const all =
    total > MAX_CONFLICTS ? files.map((file) => fileItem(file, 'too_large')) : perFile.flat();
  return all.map((item, ordinal) => ({ ...item, ordinal }));
}
