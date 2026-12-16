// The files a change request's work touches (_plans/dispatcher-keeps-work-moving.md, 6.2): what
// its latest detailed design names and what its committed phases changed, with why the set may
// not be all of it (`workFilesSchema`). The Dispatcher's overlap hold compares two of these when
// two pieces of work meet on a functional area: only two known, complete and disjoint sets let
// both through. Pure; derived on read from what is already stored — the design's hoisted `files`
// and `payload.otherArtifacts`, and `phase_changes.files` — never recorded.

import type { WorkFiles, WorkFilesIncomplete } from '@rogo/api-schemas';
import { DETAILED_DESIGN_DELIVERY, WORK_FILES_MAX } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { DetailedDesignDelivery } from '../../doer-reviewer/contract.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';

import type { DesignOutputs } from './areas.js';

// What a change request's committed phases changed, as evidence: every code path (a rename's
// former one too), and why that may not be all.
export interface ChangeEvidence {
  paths: string[];
  incomplete: WorkFilesIncomplete[];
}

export const NO_CHANGES: ChangeEvidence = { paths: [], incomplete: [] };

// One phase as stored: its commit (null until it lands) and `phase_changes.files` (null when no
// capture was recorded).
export interface PhaseChangeRow {
  committed: boolean;
  files: unknown;
}

// The token a non-path artifact of the design stands for: one per kind, since every artifact of a
// kind lands in one shared place. `other` names no place: the set is then incomplete.
const ARTIFACT_KINDS: ReadonlySet<string> = new Set([
  'migration',
  'setting',
  'env',
  'seed',
  'assignment',
  'dependency',
  'doc',
]);

export function artifactToken(kind: string): string {
  return `<artifact:${kind}>`;
}

// A path as compared: `normalizeRepoPath`'s, the one answer to it. Null for one that is not a
// repository file path: absolute, climbing out, the root, or a pattern (`*`, `?`, `[`) that names
// files without listing them.
export function workPathOf(raw: string): string | null {
  const path = normalizeRepoPath(raw);
  if (path === null || path === '' || /[*?[]/.test(path)) return null;
  return path;
}

// The code files the committed phases changed — `_rogo/` bookkeeping (`pipeline: true`) left out,
// as `codeFilesOf` leaves it — a rename by both its paths. A committed phase with no capture, or one
// that cannot be read, makes the evidence incomplete; so does a rename captured before its former
// path was kept.
export function changeEvidenceOf(phases: readonly PhaseChangeRow[]): ChangeEvidence {
  const paths = new Set<string>();
  const incomplete = new Set<WorkFilesIncomplete>();
  for (const phase of phases) {
    if (phase.files === null || phase.files === undefined) {
      if (phase.committed) incomplete.add('changes_unrecorded');
    } else if (Array.isArray(phase.files)) {
      for (const entry of phase.files as unknown[]) addChange(paths, incomplete, entry);
    } else {
      incomplete.add('changes_unrecorded');
    }
  }
  return { paths: [...paths], incomplete: [...incomplete] };
}

// One row of `phase_changes.files`: a code path, a rename by both its paths.
function addChange(paths: Set<string>, incomplete: Set<WorkFilesIncomplete>, entry: unknown): void {
  const file = (typeof entry === 'object' && entry !== null ? entry : {}) as {
    path?: unknown;
    op?: unknown;
    from?: unknown;
    pipeline?: unknown;
  };
  if (file.pipeline === true) return;
  if (typeof file.path !== 'string' || file.pipeline !== false) {
    incomplete.add('changes_unrecorded');
    return;
  }
  addPath(paths, incomplete, file.path);
  if (file.op !== 'R') return;
  if (typeof file.from === 'string') addPath(paths, incomplete, file.from);
  else incomplete.add('rename_unrecorded');
}

// The files its work touches, once its detailed design exists; undefined before (unknown). The
// design names them — every file line, `removed` included — and its non-path artifacts by kind;
// what the committed phases changed is added, so work that reached beyond its design is counted.
export function workFilesOf(design: DesignOutputs, changes: ChangeEvidence): WorkFiles | undefined {
  if (design.detailed === null) return undefined;
  const paths = new Set<string>();
  const incomplete = new Set<WorkFilesIncomplete>(changes.incomplete);
  const files = detailedDeliveryOf(design.detailed).files;
  if (!Array.isArray(files) || files.length === 0) incomplete.add('no_file_list');
  for (const entry of Array.isArray(files) ? (files as unknown[]) : []) {
    const path = (entry as { path?: unknown } | null)?.path;
    if (typeof path === 'string') addPath(paths, incomplete, path);
    else incomplete.add('no_file_list');
  }
  for (const artifact of otherArtifactsOf(design.detailed)) {
    if (ARTIFACT_KINDS.has(artifact)) paths.add(artifactToken(artifact));
    else incomplete.add('unlisted_artifact');
  }
  for (const path of changes.paths) paths.add(path);
  if (paths.size > WORK_FILES_MAX) incomplete.add('over_cap');
  return {
    paths: incomplete.has('over_cap') ? [] : [...paths].toSorted((a, b) => a.localeCompare(b)),
    incomplete: [...incomplete].toSorted((a, b) => a.localeCompare(b)),
  };
}

function addPath(paths: Set<string>, incomplete: Set<WorkFilesIncomplete>, raw: string): void {
  const path = workPathOf(raw);
  if (path === null) incomplete.add('not_a_path');
  else paths.add(path);
}

// The kinds of the design's non-path artifacts (`payload.otherArtifacts`); a malformed entry reads
// as `other`.
function otherArtifactsOf(detailed: Record<string, unknown>): string[] {
  const payload = detailedDeliveryOf(detailed).read.payloads.stored;
  const list =
    typeof payload === 'object' && payload !== null
      ? (payload as { otherArtifacts?: unknown }).otherArtifacts
      : undefined;
  if (!Array.isArray(list)) return [];
  return (list as unknown[]).map((entry) => {
    const kind = (entry as { kind?: unknown } | null)?.kind;
    return typeof kind === 'string' ? kind : 'other';
  });
}

// The detailed design's record read as its pair's delivery (its `files` extension part, its
// payload), either layout.
function detailedDeliveryOf(
  detailed: Record<string, unknown>,
): Pick<DetailedDesignDelivery, 'files' | 'read'> {
  return readDoerDelivery(detailed, { extension: DETAILED_DESIGN_DELIVERY, side: 'doer' });
}
