// A merge conflict's decisions → the files the merge writes (_plans/merge-conflict-with-main.md 4.2),
// pure: each text conflict replaced by its decision — left, right, Claude's text, a person's —
// with the text around it kept; a person's edit ended as the region it replaces; a whole-file
// conflict taken whole, a rename's paths together; an undecided conflict refuses the lot.

import { describe, expect, it } from 'vitest';

import type {
  BaseConflictItem,
  ConflictDecisionOutcome,
} from '../../../src/change-requests/core/domain/base-conflict.js';
import { UndecidedConflictsError } from '../../../src/change-requests/core/pipeline/base-conflict/errors.js';
import { itemsOf } from '../../../src/change-requests/core/pipeline/base-conflict/hunks.js';
import {
  fitRegion,
  resolvedPaths,
} from '../../../src/change-requests/core/pipeline/base-conflict/resolve.js';
import type { MergeConflictFile } from '../../../src/shared/core/ports/GitService.port.js';

const OURS = 'a'.repeat(40);
const THEIRS = 'b'.repeat(40);
const LABELS = { ours: OURS, theirs: THEIRS };

function region(right: string, left: string, base = 'x\n'): string {
  return `<<<<<<< ${OURS}\n${right}||||||| base\n${base}=======\n${left}>>>>>>> ${THEIRS}\n`;
}

const TWO: MergeConflictFile = {
  path: 'src/picker.ts',
  kind: 'content',
  oursPath: null,
  theirsPath: null,
  base: null,
  ours: null,
  theirs: null,
  marked: `head\n${region('ours one\n', 'theirs one\n')}middle\n${region('ours two\n', 'theirs two\n')}tail\n`,
};

const BINARY: MergeConflictFile = {
  path: 'logo.png',
  kind: 'binary',
  oursPath: null,
  theirsPath: null,
  base: null,
  ours: null,
  theirs: null,
  marked: null,
};

const RENAME: MergeConflictFile = {
  path: 'old.ts',
  kind: 'rename',
  oursPath: 'mine.ts',
  theirsPath: 'theirs.ts',
  base: 'x',
  ours: 'y',
  theirs: 'z',
  marked: null,
};

type Decided = { outcome: ConflictDecisionOutcome; text?: string | null } | null;

// The stored items of `files`, each decided as given (in order), as the store keeps them.
function stored(
  files: readonly MergeConflictFile[],
  decisions: readonly Decided[],
): BaseConflictItem[] {
  return itemsOf(files, LABELS).map((item, i) => {
    const d = decisions.at(i) ?? null;
    return {
      ...item,
      id: `item-${String(i)}`,
      baseConflictId: 'bc-1',
      proposal: null,
      decision:
        d === null ? null : { outcome: d.outcome, text: d.text ?? null, by: 'ada', at: new Date() },
    };
  });
}

describe('resolvedPaths (merge-conflict-with-main 4.2)', () => {
  it('replaces each conflict by its decision and keeps the text around it', () => {
    const items = stored([TWO], [{ outcome: 'left' }, { outcome: 'right' }]);
    expect(resolvedPaths([TWO], items, LABELS)).toEqual([
      { path: 'src/picker.ts', content: 'head\ntheirs one\nmiddle\nours two\ntail\n' },
    ]);
  });

  it('an approved or edited text goes in as the person approved it', () => {
    const items = stored(
      [TWO],
      [
        { outcome: 'approved', text: 'both one\n' },
        { outcome: 'edited', text: 'mine, rewritten\nover two lines\n' },
      ],
    );
    expect(resolvedPaths([TWO], items, LABELS)).toEqual([
      {
        path: 'src/picker.ts',
        content: 'head\nboth one\nmiddle\nmine, rewritten\nover two lines\ntail\n',
      },
    ]);
  });

  it('an edit without its last newline is ended as the region was; an empty edit removes it', () => {
    const items = stored(
      [TWO],
      [
        { outcome: 'edited', text: 'no newline' },
        { outcome: 'edited', text: '' },
      ],
    );
    expect(resolvedPaths([TWO], items, LABELS)).toEqual([
      { path: 'src/picker.ts', content: 'head\nno newline\nmiddle\ntail\n' },
    ]);
  });

  it('a whole-file conflict takes one side whole; left is the target branch', () => {
    expect(resolvedPaths([BINARY], stored([BINARY], [{ outcome: 'left' }]), LABELS)).toEqual([
      { path: 'logo.png', take: 'theirs' },
    ]);
    expect(resolvedPaths([BINARY], stored([BINARY], [{ outcome: 'right' }]), LABELS)).toEqual([
      { path: 'logo.png', take: 'ours' },
    ]);
  });

  it('a rename settles every path it touches, from the side taken', () => {
    expect(resolvedPaths([RENAME], stored([RENAME], [{ outcome: 'right' }]), LABELS)).toEqual([
      { path: 'old.ts', take: 'ours' },
      { path: 'mine.ts', take: 'ours' },
      { path: 'theirs.ts', take: 'ours' },
    ]);
  });

  it('every file, in the merge’s order', () => {
    const files = [TWO, BINARY];
    const items = stored(files, [{ outcome: 'right' }, { outcome: 'right' }, { outcome: 'left' }]);
    expect(resolvedPaths(files, items, LABELS).map((p) => p.path)).toEqual([
      'src/picker.ts',
      'logo.png',
    ]);
  });

  it('refuses while any conflict is undecided, naming how many', () => {
    const items = stored([TWO, BINARY], [{ outcome: 'left' }, null, null]);
    expect(() => resolvedPaths([TWO, BINARY], items, LABELS)).toThrow(UndecidedConflictsError);
    try {
      resolvedPaths([TWO, BINARY], items, LABELS);
    } catch (error) {
      expect((error as UndecidedConflictsError).undecided).toBe(2);
    }
  });

  it('refuses decisions that are not the merge’s conflicts', () => {
    const one: MergeConflictFile = { ...TWO, marked: `head\n${region('o\n', 't\n')}tail\n` };
    const items = stored([TWO], [{ outcome: 'left' }, { outcome: 'right' }]);
    expect(() => resolvedPaths([one], items, LABELS)).toThrow('not the ones decided');
  });
});

describe('fitRegion', () => {
  it.each([
    ['x', 'a\n', 'x\n'],
    ['x\n', 'a\n', 'x\n'],
    ['x', 'a\r\n', 'x\r\n'],
    ['x', 'a', 'x'],
    ['', 'a\n', ''],
  ])('%j in place of %j is %j', (text, original, fitted) => {
    expect(fitRegion(text, original)).toBe(fitted);
  });
});
