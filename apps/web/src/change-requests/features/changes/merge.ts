// The whole change request's code files, put together in the browser from
// the per-phase `/changes` reads the page already makes (`usePhaseChanges`)
// — the plan panel's Files changed tab. The server's merged `/changes` is
// not used: one cache, one source.
//
// One row per path, pipeline records (`_rogo/`, `_adf/`) left out. The op is
// relative to the change request: a file one phase added stays added however
// often later phases edit it, and one added then deleted never existed for
// it. A rename sits on its new path (the wire carries no old one). Counts add
// up across phases — phase-history churn, not the net branch diff.

import type { ChangedFileWire } from '@rogo/api-schemas';

import { isPipelineRecord } from '@/change-requests/lib/fileChanges';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';

import type { PhaseChangesWire } from './api';

export type ChangeOp = ChangedFileWire['op'];

export interface MergedFileChange {
  readonly path: string;
  readonly op: ChangeOp;
  readonly additions: number;
  readonly deletions: number;
  /** The phases that touched it, in phase order. */
  readonly phases: readonly string[];
}

export interface MergedChanges {
  readonly files: readonly MergedFileChange[];
  /** Phases committed with no capture (`from === null`): their files are not known. */
  readonly notCaptured: readonly string[];
  /** Phases not read yet. */
  readonly pending: readonly string[];
}

// A later phase's op on a path an earlier phase already touched, relative to
// the change request's base. `null`: the path no longer differs from it —
// added then deleted; the base never had it, so a re-add is new.
function nextOp(prior: ChangeOp | null, op: ChangeOp): ChangeOp | null {
  if (prior === null) return op === 'D' ? null : 'A';
  if (op === 'D') return prior === 'A' ? null : 'D';
  if (prior === 'A') return 'A';
  // Deleted, then written again: it differs from the base, it is not new.
  if (prior === 'D') return 'M';
  if (prior === 'R') return op === 'M' ? 'R' : op;
  return op;
}

interface Acc {
  op: ChangeOp | null;
  additions: number;
  deletions: number;
  phases: string[];
}

// The wire's flag, or the path itself: the two never disagree on a real
// response, and a pipeline record must never reach the list.
function isPipeline(file: ChangedFileWire): boolean {
  return file.pipeline || isPipelineRecord(file.path);
}

function add(byPath: Map<string, Acc>, file: ChangedFileWire, phaseId: string): void {
  const prior = byPath.get(file.path);
  if (prior === undefined) {
    byPath.set(file.path, {
      op: file.op,
      additions: file.additions,
      deletions: file.deletions,
      phases: [phaseId],
    });
    return;
  }
  prior.op = nextOp(prior.op, file.op);
  prior.additions += file.additions;
  prior.deletions += file.deletions;
  prior.phases.push(phaseId);
}

// The rows that still differ from the base, in first-touched order.
function filesOf(byPath: ReadonlyMap<string, Acc>): MergedFileChange[] {
  const files: MergedFileChange[] = [];
  for (const [path, { op, additions, deletions, phases }] of byPath) {
    if (op !== null) files.push({ path, op, additions, deletions, phases });
  }
  return files;
}

export function mergePhaseChanges(
  byPhase: ReadonlyMap<string, PhaseChangesWire>,
  snapshot: Pick<CrSnapshot, 'phases'>,
): MergedChanges {
  const byPath = new Map<string, Acc>();
  const notCaptured: string[] = [];
  const pending: string[] = [];
  const ordered = snapshot.phases.toSorted((a, b) => a.phase.phaseNumber - b.phase.phaseNumber);

  for (const { phase } of ordered) {
    const wire = byPhase.get(phase.id);
    if (wire === undefined) pending.push(phase.id);
    else if (phase.commitSha !== null && wire.from === null) notCaptured.push(phase.id);
    else for (const file of wire.files) if (!isPipeline(file)) add(byPath, file, phase.id);
  }

  return { files: filesOf(byPath), notCaptured, pending };
}
