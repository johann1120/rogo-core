// What a phase changed (activity-cards-rework Phase 3), read for the routes, the agent interface's
// `cr_changes` and a run's tools alike (model-step-tools 5.9: moved out of the route file).
//
// A COMMITTED phase is served from `phase_changes` — the exact `parent..sha`
// range the phase committer captured while the worktree still existed. No
// previous-phase heuristic, no merge-base: the row IS the range. The RUNNING
// phase is the one case read from the worktree: `from` is the branch head,
// `to` is null (the working tree, untracked files included). A phase that has
// not started is an empty list. The worktree is deleted when the CR closes
// and closed CRs are the ones people read most — so nothing here depends on
// it beyond the running phase.

import type { ChangedFileWire } from '@rogo/api-schemas';

import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { type FileDiff, getGitService } from '../../../shared/core/ports/GitService.port.js';
import { type FixChanges, readFixChanges } from '../doer-flows/doer-review-and-do/fix-changes.js';
import type { PhaseChanges } from '../domain/phase-changes.js';
import { readNotFound, readRefused } from '../domain/read-refused.js';
import type { PhaseRow } from '../domain/workflow.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { exportProvenanceOf } from '../review-protocol/export-provenance.js';
import { classifyChanges, runningPhaseStart } from './cr-changes.js';

export interface PhaseChangesWire {
  readonly from: string | null;
  readonly to: string | null;
  readonly files: readonly ChangedFileWire[];
}

const EMPTY: PhaseChangesWire = { from: null, to: null, files: [] };

// The same rule `/:id/file` applies: repo-relative, never climbing out.
export function assertSafePath(relPath: unknown): asserts relPath is string {
  if (
    typeof relPath !== 'string' ||
    relPath === '' ||
    relPath.startsWith('/') ||
    relPath.split('/').includes('..')
  ) {
    throw readRefused(400, 'INVALID_PATH', '`path` must be a repository-relative path');
  }
}

async function phaseOf(cr: ChangeRequest, phaseId: string): Promise<PhaseRow> {
  const phase = await getPhaseService().findById(phaseId);
  if (phase?.changeRequestId !== cr.id) throw readNotFound('Phase', phaseId);
  return phase;
}

function fromStore(stored: PhaseChanges): PhaseChangesWire {
  return {
    from: stored.parentSha,
    to: stored.sha,
    files: stored.files.map((f) => ({
      path: f.path,
      op: f.op,
      additions: f.additions,
      deletions: f.deletions,
      pipeline: f.pipeline,
    })),
  };
}

async function fixOf(phase: PhaseRow, reviewRecordId: string): Promise<FixChanges> {
  const stored = await readFixChanges(phase.changeRequestId, phase.id, reviewRecordId);
  if (stored === null) throw readNotFound('ReviewFix', reviewRecordId);
  return stored;
}

async function changesForPhase(cr: ChangeRequest, phase: PhaseRow): Promise<PhaseChangesWire> {
  const stored = await getChangeRequestService().phaseChanges(phase.id);
  if (stored !== null) return fromStore(stored);
  if (phase.status !== 'in_progress') return EMPTY;
  // The running phase, from its start (`cr-changes.ts`, the one owner of what a scope changed).
  const start = await runningPhaseStart(cr, getGitService());
  if (start === null) return EMPTY;
  const rows = await getGitService().changedFiles(cr.repositoryId, cr.id, start, null);
  const provenance = await exportProvenanceOf({
    changeRequestId: cr.id,
    repositoryId: cr.repositoryId,
  });
  const classed = classifyChanges(rows, provenance);
  return {
    from: start,
    to: null,
    files: rowsInOrder(rows, [...classed.files, ...classed.records]),
  };
}

// The classified rows in git's order, as the route always listed them.
function rowsInOrder(
  rows: readonly { path: string }[],
  classed: readonly ChangedFileWire[],
): ChangedFileWire[] {
  const byPath = new Map(classed.map((row) => [row.path, row]));
  return rows.flatMap((row) => {
    const found = byPath.get(row.path);
    return found === undefined ? [] : [found];
  });
}

// Every phase's rows, one row per path: a later phase's op wins, the counts
// add up. `from` is the earliest range start, `to` the latest committed sha —
// or null while any phase is still running.
function mergeAll(perPhase: readonly PhaseChangesWire[]): PhaseChangesWire {
  const byPath = new Map<string, ChangedFileWire>();
  let from: string | null = null;
  let to: string | null = null;
  let running = false;
  for (const changes of perPhase) {
    if (changes.from !== null && from === null) from = changes.from;
    if (changes.to !== null) to = changes.to;
    else if (changes.from !== null) running = true;
    for (const file of changes.files) {
      const prior = byPath.get(file.path);
      byPath.set(file.path, {
        ...file,
        additions: file.additions + (prior?.additions ?? 0),
        deletions: file.deletions + (prior?.deletions ?? 0),
      });
    }
  }
  return { from, to: running ? null : to, files: [...byPath.values()] };
}

// What the CR changed: one phase's range when `phaseId` is given, else every
// phase merged. Throws `notFound` for an unknown CR, or a phase of another CR.
// `/:id/changes` and the agent interface's `cr_changes` both read this.
export async function changesOf(
  changeRequestId: string,
  phaseId?: string,
  reviewRecordId?: string,
): Promise<PhaseChangesWire> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw readNotFound('ChangeRequest', changeRequestId);

  if (phaseId !== undefined) {
    const phase = await phaseOf(cr, phaseId);
    if (reviewRecordId === undefined) return changesForPhase(cr, phase);
    const { from, to, files } = await fixOf(phase, reviewRecordId);
    return { from, to, files };
  }
  const phases = await getPhaseService().findByCrId(cr.id);
  const perPhase: PhaseChangesWire[] = [];
  for (const phase of phases) perPhase.push(await changesForPhase(cr, phase));
  return mergeAll(perPhase);
}

// One file's section of a concatenated diff: the chunk whose `diff --git`
// header ends in ` b/<path>`. Empty when the file has no section (a pipeline
// record, or a file the cap cut off).
export function fileSection(diff: string, relPath: string): string {
  const chunks = diff.split(/^(?=diff --git )/m);
  const suffix = ` b/${relPath}`;
  for (const chunk of chunks) {
    const header = chunk.slice(0, chunk.indexOf('\n'));
    if (header.startsWith('diff --git ') && header.endsWith(suffix)) return chunk;
  }
  return '';
}

const NO_DIFF: FileDiff = { diff: '', truncated: false };

// One file's diff within one phase. Throws 400 `INVALID_PATH` for a path that
// is not repository-relative, `notFound` for an unknown CR, a missing phase id
// or a phase of another CR. Empty when the phase has not run or its worktree
// is gone. `/:id/changes/file` and `cr_changes` both read this.
export async function changeFileOf(
  changeRequestId: string,
  opts: { readonly phaseId?: string; readonly path: string; readonly reviewRecordId?: string },
): Promise<FileDiff> {
  const relPath: unknown = opts.path;
  assertSafePath(relPath);
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw readNotFound('ChangeRequest', changeRequestId);
  if (opts.phaseId === undefined) throw readNotFound('Phase', '');
  const phase = await phaseOf(cr, opts.phaseId);
  if (opts.reviewRecordId !== undefined) {
    const fix = await fixOf(phase, opts.reviewRecordId);
    return { diff: fileSection(fix.diff, relPath), truncated: fix.truncated };
  }

  const stored = await getChangeRequestService().phaseChanges(phase.id);
  if (stored !== null) {
    return { diff: fileSection(stored.diff, relPath), truncated: stored.truncated };
  }
  if (phase.status !== 'in_progress') return NO_DIFF;
  const start = await runningPhaseStart(cr, getGitService());
  if (start === null) return NO_DIFF;
  return getGitService().fileDiff(cr.repositoryId, cr.id, start, null, relPath);
}

// ── Each phase apart, and the files more than one touched (model-step-tools 9.4) ──

export interface PhaseChangeSummary extends PhaseChangesWire {
  readonly phaseId: string;
  readonly phaseNumber: number;
  readonly phaseName: string;
  readonly status: PhaseRow['status'];
}

// A file more than one phase changed: where one phase's work meets another's.
export interface PhaseSeam {
  readonly path: string;
  // The phases that changed it, in order, with each one's op and counts.
  readonly phases: readonly {
    readonly phaseNumber: number;
    readonly op: ChangedFileWire['op'];
    readonly additions: number;
    readonly deletions: number;
  }[];
}

/** What each of the change request's phases changed, in phase order (`changesForPhase`). */
export async function phaseChangesOf(changeRequestId: string): Promise<PhaseChangeSummary[]> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw readNotFound('ChangeRequest', changeRequestId);
  const rows = await getPhaseService().findByCrId(cr.id);
  const phases = rows.toSorted((a, b) => a.phaseNumber - b.phaseNumber);
  const out: PhaseChangeSummary[] = [];
  for (const phase of phases) {
    out.push({
      phaseId: phase.id,
      phaseNumber: phase.phaseNumber,
      phaseName: phase.phaseName,
      status: phase.status,
      ...(await changesForPhase(cr, phase)),
    });
  }
  return out;
}

/**
 * The files more than one phase changed (`seams`), Rogo's own records left out: a seam is where a
 * later phase rewrote or built on an earlier one's file, the place a whole-change review looks.
 */
export function seamsOf(phases: readonly PhaseChangeSummary[]): PhaseSeam[] {
  const byPath = new Map<string, PhaseSeam['phases'][number][]>();
  for (const phase of phases) {
    for (const file of phase.files) {
      if (file.pipeline) continue;
      const touched = byPath.get(file.path) ?? [];
      touched.push({
        phaseNumber: phase.phaseNumber,
        op: file.op,
        additions: file.additions,
        deletions: file.deletions,
      });
      byPath.set(file.path, touched);
    }
  }
  return [...byPath]
    .filter(([, touched]) => touched.length > 1)
    .map(([path, touched]) => ({ path, phases: touched }))
    .toSorted((a, b) => a.path.localeCompare(b.path));
}
