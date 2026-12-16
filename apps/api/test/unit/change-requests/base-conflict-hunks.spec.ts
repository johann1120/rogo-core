// A merge conflict's files → its conflicts (_plans/merge-conflict-with-main.md 1.3): the marked
// text cut into conflicts and the text between them, each file-level conflict as one, and the
// limits that turn files into file-level conflicts.

import { describe, expect, it } from 'vitest';

import {
  MAX_CONFLICTS,
  MAX_SIDE_CHARS,
} from '../../../src/change-requests/core/domain/base-conflict.js';
import {
  itemsOf,
  parseMarked,
} from '../../../src/change-requests/core/pipeline/base-conflict/hunks.js';
import type { MergeConflictFile } from '../../../src/shared/core/ports/GitService.port.js';

const OURS = 'a'.repeat(40);
const THEIRS = 'b'.repeat(40);
const LABELS = { ours: OURS, theirs: THEIRS };

// One conflict as git writes it, diff3, with these line endings.
function conflict(right: string, base: string, left: string, eol = '\n'): string {
  return (
    `<<<<<<< ${OURS}${eol}${right}||||||| 1234567${eol}${base}=======${eol}${left}` +
    `>>>>>>> ${THEIRS}${eol}`
  );
}

function content(path: string, marked: string): MergeConflictFile {
  return {
    path,
    kind: 'content',
    oursPath: null,
    theirsPath: null,
    base: 'b',
    ours: 'o',
    theirs: 't',
    marked,
  };
}

describe('parseMarked', () => {
  it.each([
    {
      name: 'one conflict between text',
      marked: `one\ntwo\nthree\nfour\n${conflict('cr\n', 'base\n', 'dev\n')}five\nsix\nseven\neight\n`,
      conflicts: [
        {
          right: 'cr\n',
          base: 'base\n',
          left: 'dev\n',
          contextBefore: 'two\nthree\nfour\n',
          contextAfter: 'five\nsix\nseven\n',
          startLine: 5,
        },
      ],
      pieces: [
        { text: 'one\ntwo\nthree\nfour\n' },
        { conflict: 0 },
        { text: 'five\nsix\nseven\neight\n' },
      ],
    },
    {
      name: 'several conflicts: the later line counts this CR’s side of the earlier',
      marked: `x\n${conflict('r1\nr1b\n', 'b1\n', 'l1\n')}mid\n${conflict('r2\n', 'b2\n', 'l2\n')}`,
      conflicts: [
        {
          right: 'r1\nr1b\n',
          left: 'l1\n',
          contextBefore: 'x\n',
          contextAfter: 'mid\n',
          startLine: 2,
        },
        { right: 'r2\n', left: 'l2\n', contextBefore: 'mid\n', contextAfter: '', startLine: 5 },
      ],
      pieces: [{ text: 'x\n' }, { conflict: 0 }, { text: 'mid\n' }, { conflict: 1 }],
    },
    {
      name: 'a conflict at the first and at the last line',
      marked: `${conflict('first-cr\n', 'first\n', 'first-dev\n')}middle\n${conflict('last-cr\n', 'last\n', 'last-dev\n')}`,
      conflicts: [
        { right: 'first-cr\n', contextBefore: '', contextAfter: 'middle\n', startLine: 1 },
        { right: 'last-cr\n', contextBefore: 'middle\n', contextAfter: '', startLine: 3 },
      ],
      pieces: [{ conflict: 0 }, { text: 'middle\n' }, { conflict: 1 }],
    },
    {
      name: 'text after the last conflict with no trailing newline',
      marked: `${conflict('cr\n', 'base\n', 'dev\n')}tail`,
      conflicts: [{ right: 'cr\n', contextAfter: 'tail', startLine: 1 }],
      pieces: [{ conflict: 0 }, { text: 'tail' }],
    },
    {
      name: 'CRLF line endings, markers included',
      marked: `one\r\n${conflict('cr\r\n', 'base\r\n', 'dev\r\n', '\r\n')}two\r\n`,
      conflicts: [
        {
          right: 'cr\r\n',
          base: 'base\r\n',
          left: 'dev\r\n',
          contextBefore: 'one\r\n',
          contextAfter: 'two\r\n',
          startLine: 2,
        },
      ],
      pieces: [{ text: 'one\r\n' }, { conflict: 0 }, { text: 'two\r\n' }],
    },
    {
      name: 'an empty side (both added it: no base; this CR removed its lines)',
      marked: conflict('', '', 'dev only\n'),
      conflicts: [{ right: '', base: '', left: 'dev only\n', startLine: 1 }],
      pieces: [{ conflict: 0 }],
    },
    {
      name: 'marker-like text inside a side stays text',
      marked: conflict('<<<<<<< HEAD\n=======\n>>>>>>> other\n', 'base\n', '<<<<<<< x\n|||||||\n'),
      conflicts: [
        {
          right: '<<<<<<< HEAD\n=======\n>>>>>>> other\n',
          base: 'base\n',
          left: '<<<<<<< x\n|||||||\n',
        },
      ],
      pieces: [{ conflict: 0 }],
    },
    {
      name: 'a marker-like line outside a conflict stays text',
      marked: `<<<<<<< not-ours\n=======\n${conflict('cr\n', 'b\n', 'dev\n')}`,
      conflicts: [{ right: 'cr\n', contextBefore: '<<<<<<< not-ours\n=======\n', startLine: 3 }],
      pieces: [{ text: '<<<<<<< not-ours\n=======\n' }, { conflict: 0 }],
    },
  ])('$name', ({ marked, conflicts, pieces }) => {
    const parsed = parseMarked(marked, LABELS);
    expect(parsed?.pieces).toEqual(pieces);
    expect(parsed?.conflicts).toHaveLength(conflicts.length);
    conflicts.forEach((c, i) => {
      expect(parsed?.conflicts.at(i)).toMatchObject(c);
    });
  });

  it('markers that never close read as nothing', () => {
    expect(parseMarked(`a\n<<<<<<< ${OURS}\ncr\n||||||| x\nb\n`, LABELS)).toBeNull();
    expect(parseMarked(`a\n<<<<<<< ${OURS}\ncr\n||||||| x\nb\n=======\ndev\n`, LABELS)).toBeNull();
  });

  it('the text and each side put back together give the merged file', () => {
    const marked = `x\n${conflict('r\n', 'b\n', 'l\n')}y\n`;
    const parsed = parseMarked(marked, LABELS);
    const rebuilt = parsed?.pieces
      .map((p) => ('text' in p ? p.text : (parsed.conflicts.at(p.conflict)?.right ?? '')))
      .join('');
    expect(rebuilt).toBe('x\nr\ny\n');
  });
});

describe('itemsOf', () => {
  it('numbers every conflict in file order, then line order, left the target and right this CR', () => {
    const items = itemsOf(
      [
        content(
          'a.ts',
          `${conflict('r1\n', 'b1\n', 'l1\n')}mid\n${conflict('r2\n', 'b2\n', 'l2\n')}`,
        ),
        content('b.ts', conflict('rb\n', 'bb\n', 'lb\n')),
      ],
      LABELS,
    );
    expect(items.map((i) => [i.ordinal, i.path, i.kind, i.left, i.right])).toEqual([
      [0, 'a.ts', 'text', 'l1\n', 'r1\n'],
      [1, 'a.ts', 'text', 'l2\n', 'r2\n'],
      [2, 'b.ts', 'text', 'lb\n', 'rb\n'],
    ]);
    expect(items[0]).toMatchObject({ why: null, leftPath: null, rightPath: null, startLine: 1 });
  });

  it.each([
    ['deleted_theirs', 'deleted_left', { theirs: null, ours: 'cr\n' }],
    ['deleted_ours', 'deleted_right', { ours: null, theirs: 'dev\n' }],
    ['binary', 'binary', { ours: null, theirs: null, base: null }],
    ['added_both', 'added_both', { ours: null, theirs: null, base: null }],
    ['other', 'other', {}],
  ] as const)('a %s file is one file-level conflict: %s', (kind, why, sides) => {
    const file: MergeConflictFile = {
      path: 'f.txt',
      kind,
      oursPath: null,
      theirsPath: null,
      base: 'base\n',
      ours: 'cr\n',
      theirs: 'dev\n',
      marked: null,
      ...sides,
    };
    const [item, ...rest] = itemsOf([file], LABELS);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      ordinal: 0,
      path: 'f.txt',
      kind: 'file',
      why,
      left: file.theirs,
      right: file.ours,
      base: file.base,
      contextBefore: '',
      contextAfter: '',
      startLine: null,
    });
  });

  it('a rename keeps each side’s path: left the target’s, right this CR’s', () => {
    const [item] = itemsOf(
      [
        {
          path: 'moved.txt',
          kind: 'rename',
          oursPath: 'moved-cr.txt',
          theirsPath: 'moved-dev.txt',
          base: 'x\n',
          ours: 'x\n',
          theirs: 'x\n',
          marked: null,
        },
      ],
      LABELS,
    );
    expect(item).toMatchObject({
      kind: 'file',
      why: 'rename',
      leftPath: 'moved-dev.txt',
      rightPath: 'moved-cr.txt',
    });
  });

  it('marked text that does not parse is one file-level conflict', () => {
    const [item, ...rest] = itemsOf([content('a.ts', `<<<<<<< ${OURS}\nnever closed\n`)], LABELS);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ kind: 'file', why: 'other' });
  });

  it(`a side over ${String(MAX_SIDE_CHARS)} characters turns its file into one, without its text`, () => {
    const huge = `${'x'.repeat(MAX_SIDE_CHARS)}\n`;
    const items = itemsOf(
      [
        content('big.ts', `${conflict(huge, 'b\n', 'l\n')}mid\n${conflict('r\n', 'b\n', 'l\n')}`),
        content('small.ts', conflict('r\n', 'b\n', 'l\n')),
      ],
      LABELS,
    );
    expect(items.map((i) => [i.path, i.kind, i.why])).toEqual([
      ['big.ts', 'file', 'too_large'],
      ['small.ts', 'text', null],
    ]);
    expect(items[0]).toMatchObject({ left: null, right: null, base: null });
  });

  it(`more than ${String(MAX_CONFLICTS)} conflicts turns every file into one`, () => {
    const many = Array.from({ length: MAX_CONFLICTS }, (_, i) =>
      conflict(`r${String(i)}\n`, 'b\n', 'l\n'),
    ).join('sep\n');
    const items = itemsOf(
      [content('many.ts', many), content('one.ts', conflict('r\n', 'b\n', 'l\n'))],
      LABELS,
    );
    expect(items.map((i) => [i.ordinal, i.path, i.kind, i.why])).toEqual([
      [0, 'many.ts', 'file', 'too_large'],
      [1, 'one.ts', 'file', 'too_large'],
    ]);
  });
});
