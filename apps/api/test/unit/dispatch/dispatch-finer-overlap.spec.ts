// The finer overlap (_plans/dispatcher-keeps-work-moving.md, 6.2): the files each piece of work
// touches (`work-files.ts`, read from what is stored: the detailed design's file list and
// non-path artifacts, the committed phases' changes) and what the hold makes of them
// (`overlap/files.ts`, `hold.ts`). Two pieces of work in one repository that meet on a functional
// area but whose known, complete file sets share no file are not held — the overlap stays in the
// report, marked `files: 'none'`; unknown or incomplete evidence holds exactly as before. The
// Dispatcher's hold, its pause, its release and the start admission read the same rule.

import { WORK_FILES_MAX, type WorkFiles } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { NO_DESIGN } from '../../../src/change-requests/core/pipeline/in-flight/areas.js';
import {
  artifactToken,
  changeEvidenceOf,
  NO_CHANGES,
  workFilesOf,
  workPathOf,
} from '../../../src/change-requests/core/pipeline/in-flight/work-files.js';
import { mayStartAlone } from '../../../src/dispatch/core/act.js';
import type { StartedWork } from '../../../src/dispatch/core/facts/facts.js';
import { fileContactOf } from '../../../src/dispatch/core/overlap/files.js';
import {
  areasMetOf,
  holdIn,
  holdOf,
  metOf,
  pausesOf,
  permitted,
} from '../../../src/dispatch/core/overlap/hold.js';
import { runningWork } from '../../../src/dispatch/core/overlap/work.js';
import type { StoredPermission } from '../../../src/dispatch/core/ports/DispatchStore.port.js';
import { releaseHold } from '../../../src/dispatch/core/release-hold.js';
import { reportOf } from '../../../src/dispatch/core/report.js';
import {
  type AdmissionRow,
  decideAdmission,
  decideRelease,
} from '../../../src/dispatch/infrastructure/data/prisma/admission-decision.js';
import {
  CODE_MAP,
  CUSTOMER,
  codeMap,
  crId,
  dcr,
  dispatchFacts,
  NOW,
  REPO,
  REPO_B,
  TREE,
} from '../../_helpers/dispatch.js';

const complete = (...paths: string[]): WorkFiles => ({ paths, incomplete: [] });

// ── the producer: what is stored, as evidence ──────────────────────────────

describe('changeEvidenceOf — what the committed phases changed', () => {
  it('counts every code path, a deletion and a rename by both its paths; bookkeeping is left out', () => {
    expect(
      changeEvidenceOf([
        {
          committed: true,
          files: [
            { path: 'src/pay.ts', op: 'M', pipeline: false },
            { path: 'src/gone.ts', op: 'D', pipeline: false },
            { path: 'src/new-name.ts', op: 'R', from: 'src/old-name.ts', pipeline: false },
            { path: '_rogo/change-requests/cr-1/plan.yaml', op: 'A', pipeline: true },
          ],
        },
        // Planned, not committed: nothing yet.
        { committed: false, files: null },
      ]),
    ).toEqual({
      paths: ['src/pay.ts', 'src/gone.ts', 'src/new-name.ts', 'src/old-name.ts'],
      incomplete: [],
    });
  });

  it('a rename captured before its former path was kept is incomplete', () => {
    expect(
      changeEvidenceOf([
        { committed: true, files: [{ path: 'src/new-name.ts', op: 'R', pipeline: false }] },
      ]),
    ).toEqual({ paths: ['src/new-name.ts'], incomplete: ['rename_unrecorded'] });
  });

  it('a committed phase with no capture, or one that cannot be read, is incomplete', () => {
    expect(changeEvidenceOf([{ committed: true, files: null }]).incomplete).toEqual([
      'changes_unrecorded',
    ]);
    expect(changeEvidenceOf([{ committed: true, files: { path: 'x' } }]).incomplete).toEqual([
      'changes_unrecorded',
    ]);
    expect(
      changeEvidenceOf([{ committed: true, files: [{ path: 'src/a.ts' }] }]).incomplete,
    ).toEqual(['changes_unrecorded']);
  });
});

// A detailed design's output as stored: its hoisted file list and its payload's other artifacts.
function detailed(
  files: unknown,
  otherArtifacts: { kind: string; name: string }[] = [],
): typeof NO_DESIGN {
  return { detailed: { areas: [], files, payload: { otherArtifacts } }, architect: null };
}

const line = (path: string, status: 'existing' | 'new' | 'removed' = 'existing') => ({
  path,
  status,
  areas: [],
});

describe('workFilesOf — the files a change request’s work touches', () => {
  it('is unknown before a detailed design exists', () => {
    expect(workFilesOf(NO_DESIGN, NO_CHANGES)).toBeUndefined();
  });

  it('names every design file — new and removed too — the artifacts by kind, and what the phases changed', () => {
    expect(
      workFilesOf(
        detailed(
          [line('src/b.ts'), line('./src/a.ts', 'new'), line('src/c.ts', 'removed')],
          [
            { kind: 'migration', name: 'add_wallet' },
            { kind: 'dependency', name: 'zod' },
            { kind: 'migration', name: 'add_ledger' },
          ],
        ),
        { paths: ['src/beyond.ts'], incomplete: [] },
      ),
    ).toEqual({
      paths: [
        artifactToken('dependency'),
        artifactToken('migration'),
        'src/a.ts',
        'src/b.ts',
        'src/beyond.ts',
        'src/c.ts',
      ].toSorted((a, b) => a.localeCompare(b)),
      incomplete: [],
    });
  });

  it.each([
    ['no file list', detailed(null), 'no_file_list'],
    ['an empty file list', detailed([]), 'no_file_list'],
    ['a line with no path', detailed([{ status: 'new' }]), 'no_file_list'],
    ['a pattern', detailed([line('src/**/*.ts')]), 'not_a_path'],
    ['a path climbing out', detailed([line('../other/a.ts')]), 'not_a_path'],
    ['an absolute path', detailed([line('/etc/passwd')]), 'not_a_path'],
    [
      'an artifact that names no place',
      detailed([line('src/a.ts')], [{ kind: 'other', name: 'x' }]),
      'unlisted_artifact',
    ],
  ] as const)('is incomplete with %s', (_label, design, reason) => {
    expect(workFilesOf(design, NO_CHANGES)?.incomplete).toEqual([reason]);
  });

  it('carries the phases’ incompleteness', () => {
    expect(
      workFilesOf(detailed([line('src/a.ts')]), { paths: [], incomplete: ['rename_unrecorded'] }),
    ).toEqual({ paths: ['src/a.ts'], incomplete: ['rename_unrecorded'] });
  });

  it('past the cap, is incomplete and lists nothing: the view stays bounded', () => {
    const many = Array.from({ length: WORK_FILES_MAX + 1 }, (_, i) => line(`src/f${String(i)}.ts`));
    expect(workFilesOf(detailed(many), NO_CHANGES)).toEqual({
      paths: [],
      incomplete: ['over_cap'],
    });
  });

  it('normalises a path as the shared helper does', () => {
    expect(workPathOf(String.raw`src\a//b.ts`)).toBe('src/a/b.ts');
    expect(workPathOf('.')).toBeNull();
  });
});

// ── the comparison ─────────────────────────────────────────────────────────

const a = (files: WorkFiles | null, repositoryId = REPO) => ({ repositoryId, files });

describe('fileContactOf — whether two pieces of work share a file', () => {
  it('none: both known and complete, no file in both', () => {
    expect(fileContactOf(a(complete('src/a.ts')), a(complete('src/b.ts')))).toBe('none');
  });

  it('shared: one file in both, compared without case, or a folder one names holding the other’s file', () => {
    expect(fileContactOf(a(complete('src/a.ts')), a(complete('src/a.ts', 'x')))).toBe('shared');
    expect(fileContactOf(a(complete('src/A.ts')), a(complete('src/a.ts')))).toBe('shared');
    expect(fileContactOf(a(complete('src/pay')), a(complete('src/pay/x.ts')))).toBe('shared');
    expect(fileContactOf(a(complete('src/pay/x.ts')), a(complete('src/pay')))).toBe('shared');
    expect(fileContactOf(a(complete('src/pay')), a(complete('src/payments/x.ts')))).toBe('none');
  });

  it('shared: two designs naming an artifact of the same kind', () => {
    const migration = artifactToken('migration');
    expect(fileContactOf(a(complete(migration, 'a')), a(complete(migration, 'b')))).toBe('shared');
  });

  it('unknown: either unknown or incomplete, or two repositories', () => {
    expect(fileContactOf(a(null), a(complete('b')))).toBe('unknown');
    expect(fileContactOf(a({ paths: ['a'], incomplete: ['over_cap'] }), a(complete('b')))).toBe(
      'unknown',
    );
    expect(fileContactOf(a(complete('a')), a(complete('b'), REPO_B))).toBe('unknown');
  });
});

// ── the hold ───────────────────────────────────────────────────────────────

function started(n: number, over: Partial<StartedWork> = {}): StartedWork {
  return {
    id: crId(n),
    repositoryId: REPO,
    declared: ['payments'],
    changed: [],
    startedAt: `2026-09-29T0${String(n % 10)}:00:00.000Z`,
    claimed: false,
    ...over,
  };
}

const world = { trees: new Map([[REPO, TREE]]), capabilities: [], permissions: [] };

describe('holdOf, pausesOf — a shared area and no shared file', () => {
  const candidate = (files: WorkFiles | null | undefined) =>
    holdOf({
      ...world,
      candidate: {
        id: crId(99),
        repositoryId: REPO,
        declared: ['refunds'],
        ...(files !== undefined && { files }),
      },
      started: [started(1, { files: complete('src/payments/pay.ts') })],
    });

  it('is not held when both file sets are known, complete and disjoint', () => {
    expect(candidate(complete('src/payments/refunds/refund.ts'))).toEqual({
      held: false,
      reason: null,
      waitsFor: [],
    });
  });

  it('holds as today when they share a file', () => {
    expect(candidate(complete('src/payments/pay.ts'))).toEqual({
      held: true,
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['refunds'] }],
    });
  });

  it.each([
    ['unknown', undefined],
    ['unknown (null)', null],
    ['incomplete', { paths: ['src/x.ts'], incomplete: ['unlisted_artifact'] } satisfies WorkFiles],
  ])('holds as today when the evidence is %s', (_label, files) => {
    expect(candidate(files)).toEqual({
      held: true,
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['refunds'] }],
    });
  });

  it('pauses neither of two running ones that share the area and no file; one shared file pauses the later', () => {
    const early = started(1, { files: complete('src/payments/pay.ts') });
    expect(
      pausesOf(world, [early, started(2, { files: complete('src/payments/refund.ts') })]),
    ).toEqual([]);
    expect(
      pausesOf(world, [early, started(2, { files: complete('src/payments/pay.ts') })]),
    ).toEqual([
      {
        changeRequestId: crId(2),
        waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
      },
    ]);
    expect(pausesOf(world, [early, started(2)])).toHaveLength(1);
  });

  it('a permission is kept and compared on the functional areas alone: one granted stands once the files come to be shared', () => {
    const earlier = started(1, { files: complete('src/payments/pay.ts') });
    const apart = started(2, { files: complete('src/payments/refund.ts') });
    expect(metOf(world, earlier, apart)).toEqual([]);
    expect(areasMetOf(world, earlier, apart)).toEqual(['payments']);
    const grant: StoredPermission = {
      id: '00000000-0000-4000-8000-00000000b012',
      customerId: CUSTOMER,
      repositoryId: REPO,
      earlierChangeRequestId: crId(1),
      laterChangeRequestId: crId(2),
      declaredAtGrant: ['payments'],
      earlierDeclaredAtGrant: ['payments'],
      metAtGrant: areasMetOf(world, earlier, apart),
      grantedBy: 'auth0|ops',
      grantedAt: NOW,
      revokedBy: null,
      revokedAt: null,
    };
    const sharing = started(2, { files: complete('src/payments/pay.ts') });
    expect(permitted({ ...world, permissions: [grant] }, earlier, sharing)).toBe(true);
  });
});

describe('the Dispatcher’s facts — hold, release and report agree', () => {
  const running = dcr(1, {
    started: true,
    declared: ['payments'],
    files: complete('src/payments/pay.ts'),
  });

  it('a draft is unknown (no design): held as today', () => {
    const draft = dcr(2, { declared: ['refunds'] });
    const facts = dispatchFacts({ changeRequests: [running, draft] });
    expect(holdIn(facts, draft).held).toBe(true);
    expect(mayStartAlone(draft, facts)).toBe(false);
    // Unknown carries no mark on the overlap.
    expect(reportFor(facts).overlaps).toHaveLength(1);
    expect(reportFor(facts).overlaps[0]).not.toHaveProperty('files');
  });

  it('one waiting at its stop with a disjoint design is released; the report keeps the overlap, marked', () => {
    const waiting = dcr(2, {
      started: true,
      declared: ['refunds'],
      designed: ['refunds'],
      stop: { after: 'detailed_design', stoppedAt: NOW.toISOString(), releasedAt: null },
      files: complete('src/payments/refunds/refund.ts'),
    });
    // No cap beyond the hold: the release is the overlap's to decide.
    const uncapped = new Map([
      [REPO, { stopAfter: 'detailed_design' as const, maxImplementing: 0 }],
    ]);
    const facts = dispatchFacts({
      changeRequests: [running, waiting],
      repositorySettings: uncapped,
    });
    expect(holdIn(facts, waiting).held).toBe(false);
    expect(releaseHold(waiting, facts)).toBeNull();
    const report = reportFor(facts);
    expect(report.overlaps).toMatchObject([
      { a: { id: crId(1) }, b: { id: crId(2) }, files: 'none', permission: null },
    ]);

    // Sharing a file, it is held at its release, and the report says they share one.
    const sharing = { ...waiting, files: complete('src/payments/pay.ts') };
    const held = dispatchFacts({
      changeRequests: [running, sharing],
      repositorySettings: uncapped,
    });
    expect(releaseHold(sharing, held)).toEqual({ held: 'overlap', waitsFor: [crId(1)] });
    expect(reportFor(held).overlaps).toMatchObject([{ files: 'shared' }]);
  });

  it('two running ones apart are not paused, and their overlap is reported with no file shared', () => {
    const later = dcr(2, {
      started: true,
      declared: ['refunds'],
      files: complete('src/payments/refunds/refund.ts'),
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const facts = dispatchFacts({
      changeRequests: [
        { ...running, basis: { ...running.basis, startedAt: '2026-09-29T08:00:00.000Z' } },
        later,
      ],
    });
    expect(pausesOf(facts, runningWork(facts))).toEqual([]);
    expect(reportFor(facts).overlaps).toMatchObject([{ files: 'none', proposes: null }]);
  });
});

function reportFor(facts: ReturnType<typeof dispatchFacts>) {
  return reportOf({
    facts,
    acts: true,
    acted: [],
    workItemDisplayOf: () => null,
    epicDisplayOf: () => null,
    repositoryNameOf: () => 'shop',
    held: () => null,
    pausesItself: true,
  });
}

// ── the start admission, under its lock ────────────────────────────────────

const designOf = (...paths: string[]) => detailed(paths.map((p) => line(p)));

const row = (over: Partial<AdmissionRow>): AdmissionRow => ({
  id: crId(1),
  number: 1,
  repositoryId: REPO,
  status: 'implementation',
  startedBy: 'auth0|someone',
  startedAt: new Date('2026-09-29T08:00:00.000Z'),
  declaredAreas: ['payments'],
  changedFiles: [],
  changes: NO_CHANGES,
  design: designOf('src/payments/pay.ts'),
  ...over,
});

describe('decideRelease — the admission re-checks the same rule', () => {
  const ARRIVAL = { generation: 0, epoch: 1, parkId: 'stop-arrival' };
  const waiting = (over: Partial<AdmissionRow> = {}) => ({
    id: crId(99),
    repositoryId: REPO,
    declaredAreas: ['refunds'],
    changes: NO_CHANGES,
    design: designOf('src/payments/refunds/refund.ts'),
    stop: { arrival: ARRIVAL, passed: false, claimed: false },
    ...over,
  });
  const release = async (candidate: ReturnType<typeof waiting>, started: AdmissionRow[]) =>
    decideRelease(
      candidate,
      started,
      {
        maps: new Map([[REPO, await codeMap(REPO, CODE_MAP)]]),
        capabilities: [],
        permissions: [],
        acts: true,
      },
      { acknowledged: false, arrival: ARRIVAL },
    );

  it('admits a release that shares the area and no file', async () => {
    expect(await release(waiting(), [row({})])).toEqual({ admitted: true });
  });

  it('holds one that shares a file — a file the earlier one changed beyond its design included', async () => {
    expect(
      await release(waiting({ design: designOf('src/payments/pay.ts') }), [row({})]),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_HELD' });
    expect(
      await release(waiting(), [
        row({ changes: { paths: ['src/payments/refunds/refund.ts'], incomplete: [] } }),
      ]),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_HELD' });
  });

  it('holds as today when either side’s changes were not read or are incomplete', async () => {
    const unread: AdmissionRow = row({});
    delete unread.changes;
    expect(await release(waiting(), [unread])).toMatchObject({
      admitted: false,
      code: 'OVERLAP_HELD',
    });
    expect(
      await release(waiting({ changes: { paths: [], incomplete: ['rename_unrecorded'] } }), [
        row({}),
      ]),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_HELD' });
  });

  it('a draft has no design: its start is held as today', async () => {
    expect(
      decideAdmission(
        { id: crId(99), repositoryId: REPO, declaredAreas: ['refunds'] },
        [row({})],
        {
          maps: new Map([[REPO, await codeMap(REPO, CODE_MAP)]]),
          capabilities: [],
          permissions: [],
          acts: true,
        },
        { acknowledged: false, exempt: false },
      ),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_HELD' });
  });
});
