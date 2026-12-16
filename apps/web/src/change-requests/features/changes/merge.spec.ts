// mergePhaseChanges — the whole change request's code files, put together from
// the per-phase `/changes` reads: one row per path, the op relative to the CR,
// counts summed across phases, pipeline records left out, and the phases it
// could not read (not captured, not fetched yet) said aloud.
import type { ChangedFileWire } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { phase, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import type { PhaseChangesWire } from './api';
import { mergePhaseChanges } from './merge';

function file(over: Partial<ChangedFileWire> & Pick<ChangedFileWire, 'path'>): ChangedFileWire {
  return { op: 'M', additions: 0, deletions: 0, pipeline: false, ...over };
}

function wire(files: ChangedFileWire[], over?: Partial<PhaseChangesWire>): PhaseChangesWire {
  return { from: 'parent', to: 'sha', files, ...over };
}

// Phases p1, p2, … numbered in the order given, committed unless said otherwise.
function phases(...ids: string[]) {
  return snapshot({
    phases: ids.map((id, i) => ({
      phase: phase({ id, phaseNumber: i + 1, commitSha: `sha-${id}` }),
      activityRecords: [],
    })),
  });
}

describe('mergePhaseChanges', () => {
  it('add then edit: stays A, the counts add up, both phases listed in phase order', () => {
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/a.ts', op: 'A', additions: 10 })])],
      ['p2', wire([file({ path: 'src/a.ts', op: 'M', additions: 3, deletions: 1 })])],
    ]);
    const merged = mergePhaseChanges(byPhase, phases('p1', 'p2'));
    expect(merged.files).toEqual([
      { path: 'src/a.ts', op: 'A', additions: 13, deletions: 1, phases: ['p1', 'p2'] },
    ]);
    expect(merged.notCaptured).toEqual([]);
    expect(merged.pending).toEqual([]);
  });

  it('reads the phases by phaseNumber, whatever order the snapshot lists them in', () => {
    const snap = snapshot({
      phases: [
        { phase: phase({ id: 'p2', phaseNumber: 2, commitSha: 'b' }), activityRecords: [] },
        { phase: phase({ id: 'p1', phaseNumber: 1, commitSha: 'a' }), activityRecords: [] },
      ],
    });
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/a.ts', op: 'A', additions: 10 })])],
      ['p2', wire([file({ path: 'src/a.ts', op: 'M', additions: 3 })])],
    ]);
    expect(mergePhaseChanges(byPhase, snap).files).toEqual([
      { path: 'src/a.ts', op: 'A', additions: 13, deletions: 0, phases: ['p1', 'p2'] },
    ]);
  });

  it('add then delete: the file never existed for the change request — dropped', () => {
    const byPhase = new Map([
      [
        'p1',
        wire([
          file({ path: 'src/tmp.ts', op: 'A', additions: 4 }),
          file({ path: 'src/kept.ts', op: 'M', additions: 1 }),
        ]),
      ],
      ['p2', wire([file({ path: 'src/tmp.ts', op: 'D', deletions: 4 })])],
    ]);
    expect(mergePhaseChanges(byPhase, phases('p1', 'p2')).files.map((f) => f.path)).toEqual([
      'src/kept.ts',
    ]);
  });

  it('added, deleted, then written again: new to the change request, so A', () => {
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/x.ts', op: 'A', additions: 2 })])],
      ['p2', wire([file({ path: 'src/x.ts', op: 'D', deletions: 2 })])],
      ['p3', wire([file({ path: 'src/x.ts', op: 'M', additions: 5 })])],
    ]);
    expect(mergePhaseChanges(byPhase, phases('p1', 'p2', 'p3')).files).toEqual([
      { path: 'src/x.ts', op: 'A', additions: 7, deletions: 2, phases: ['p1', 'p2', 'p3'] },
    ]);
  });

  it('a rename sits on its new path as R, and an edit after it keeps it R', () => {
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/new-name.ts', op: 'R', additions: 1, deletions: 1 })])],
      ['p2', wire([file({ path: 'src/new-name.ts', op: 'M', additions: 2 })])],
    ]);
    expect(mergePhaseChanges(byPhase, phases('p1')).files).toEqual([
      { path: 'src/new-name.ts', op: 'R', additions: 1, deletions: 1, phases: ['p1'] },
    ]);
    expect(mergePhaseChanges(byPhase, phases('p1', 'p2')).files).toEqual([
      { path: 'src/new-name.ts', op: 'R', additions: 3, deletions: 1, phases: ['p1', 'p2'] },
    ]);
  });

  it('pipeline records (`_rogo/`, `_adf/`, flagged pipeline) are never listed', () => {
    const byPhase = new Map([
      [
        'p1',
        wire([
          file({ path: '_rogo/cr-1/design.md', op: 'A', additions: 40, pipeline: true }),
          file({ path: '_adf/legacy/plan.md', op: 'M', additions: 2, pipeline: true }),
          file({ path: 'src/a.ts', op: 'M', additions: 1 }),
        ]),
      ],
      ['p2', wire([file({ path: '_rogo/cr-1/phase-2/review.md', op: 'A', pipeline: true })])],
    ]);
    const merged = mergePhaseChanges(byPhase, phases('p1', 'p2'));
    expect(merged.files).toEqual([
      { path: 'src/a.ts', op: 'M', additions: 1, deletions: 0, phases: ['p1'] },
    ]);
  });

  it('a committed phase with no capture (from null) is not captured, its files not listed', () => {
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/a.ts', op: 'A', additions: 3 })])],
      ['p2', wire([file({ path: 'src/b.ts', op: 'A', additions: 9 })], { from: null })],
    ]);
    const merged = mergePhaseChanges(byPhase, phases('p1', 'p2'));
    expect(merged.notCaptured).toEqual(['p2']);
    expect(merged.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(merged.pending).toEqual([]);
  });

  it('a phase not fetched yet is pending, and the fetched ones still merge', () => {
    const byPhase = new Map([['p1', wire([file({ path: 'src/a.ts', op: 'A', additions: 3 })])]]);
    const merged = mergePhaseChanges(byPhase, phases('p1', 'p2', 'p3'));
    expect(merged.pending).toEqual(['p2', 'p3']);
    expect(merged.notCaptured).toEqual([]);
    expect(merged.files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('a phase that has not started (no commit, from null) is neither pending nor not captured', () => {
    const snap = snapshot({
      phases: [
        { phase: phase({ id: 'p1', phaseNumber: 1, commitSha: 'a' }), activityRecords: [] },
        {
          phase: phase({ id: 'p2', phaseNumber: 2, commitSha: null, status: 'pending' }),
          activityRecords: [],
        },
      ],
    });
    const byPhase = new Map([
      ['p1', wire([file({ path: 'src/a.ts', op: 'A' })])],
      ['p2', wire([], { from: null, to: null })],
    ]);
    const merged = mergePhaseChanges(byPhase, snap);
    expect(merged).toEqual({
      files: [{ path: 'src/a.ts', op: 'A', additions: 0, deletions: 0, phases: ['p1'] }],
      notCaptured: [],
      pending: [],
    });
  });
});
