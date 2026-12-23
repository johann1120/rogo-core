// A gate run's earlier rounds, built from retained accepted step deliveries (_plans/gate-cycle-history.md, Phase 1). Pure: the reader
// (`infrastructure/agents/execution/gate-history-builder.ts`) hands over the
// retained files and their delivery times, and this decides which
// of them belong to THIS gate run.
//
// Two rules keep a round honest:
//
//   - a folder counts only when its activity is the gate's producer, one of
//     its validators at any level, or the refuter — never by being there;
//   - a folder is dated by its delivery, and a round is only as new as the
//     round before it. Neither a redo nor a blocked gate's resume ("Resume
//     re-runs the gate from cycle 1") deletes a step folder, so a folder dated
//     before the delivery it would be answering is left over from an earlier
//     run of the gate and is dropped.

import {
  activityStepId,
  MARKER_FILES,
  REJECTION_MD,
  RESULT_JSON,
  RESULT_MD,
} from '../deliverables/layout.js';
import { bareSubmission } from '../deliverables/submission-file.js';

import { type GatePosition, REFUTER_ACTIVITY_TYPE } from './gate.js';

export type TrailRole = 'producer' | 'reviewer' | 'refuter';

// One retained file of a delivered step folder.
export interface StepFolderFile {
  record?: { id: string; activityType: string; inputData?: unknown; outputData: unknown };
  name: string;
  content: string;
  // Unix seconds of the durable delivery completion; null when unavailable.
  committedAt: number | null;
  // The delivery receipt's commit SHA, when known.
  commitSha?: string;
}

export interface StepFolder {
  // As the folder is named: `<gateStepId>--<activityType>`.
  stepId: string;
  cycle: number;
  files: readonly StepFolderFile[];
}

// What a round's entry delivered: the structured payload, a `.md` verdict or
// report, or a file saying it never will.
export type TrailResult =
  | { kind: 'json'; payload: unknown }
  | { kind: 'md'; content: string }
  | { kind: 'marker'; file: string; content: string }
  | { kind: 'refused'; content: string };

export interface TrailEntry {
  record?: StepFolderFile['record'];
  role: TrailRole;
  activityType: string;
  result: TrailResult;
  deliveredAt: number | null;
  // The commit that delivered it, when known — a design or plan gate diffs
  // the producer's documents from here (`docs-now.ts`).
  deliveredSha: string | null;
}

export interface TrailRound {
  cycle: number;
  producer: TrailEntry | null;
  // In the gate's validator order.
  reviewers: TrailEntry[];
  refuter: TrailEntry | null;
}

export interface GateTrail {
  rounds: TrailRound[];
}

// The rounds before the current one, oldest first. Round N is the producer's
// delivery N (cycle 1 is the step that opened the gate) and the reviews of it.
export function buildGateTrail(position: GatePosition, folders: readonly StepFolder[]): GateTrail {
  const byCycle = entriesByCycle(position, folders);
  const rounds: TrailRound[] = [];
  // Nothing in this gate run can predate the delivery that opened it.
  let floor: number | null = null;
  for (let cycle = 1; cycle < position.cycle; cycle++) {
    const next = roundAt(position, cycle, byCycle.get(cycle) ?? [], floor);
    floor = next.floor;
    if (next.round !== null) rounds.push(next.round);
  }
  return { rounds };
}

// Every folder of this gate, classified by the gate config and read to its
// outcome, keyed by round. Folders of the round in flight or later are left out.
function entriesByCycle(
  position: GatePosition,
  folders: readonly StepFolder[],
): Map<number, TrailEntry[]> {
  const roleOf = new Map<string, TrailRole>([
    [activityStepId(position.gateStepId, position.producer), 'producer'],
    ...position.validators.map((v): [string, TrailRole] => [
      activityStepId(position.gateStepId, v),
      'reviewer',
    ]),
    [activityStepId(position.gateStepId, REFUTER_ACTIVITY_TYPE), 'refuter'],
  ]);
  const byCycle = new Map<number, TrailEntry[]>();
  for (const folder of folders) {
    const role = roleOfFolder(position, roleOf, folder);
    if (role === null) continue;
    const entry = entryOf(role, activityOf(folder.stepId, position), folder.files);
    if (entry === null) continue;
    byCycle.set(folder.cycle, [...(byCycle.get(folder.cycle) ?? []), entry]);
  }
  return byCycle;
}

function roleOfFolder(
  position: GatePosition,
  roleOf: ReadonlyMap<string, TrailRole>,
  folder: StepFolder,
): TrailRole | null {
  if (folder.cycle >= position.cycle) return null;
  if (folder.stepId === position.openingStepId) return folder.cycle === 1 ? 'producer' : null;
  const role = roleOf.get(folder.stepId) ?? null;
  // Inside the gate the producer only ever runs from cycle 2 on — cycle 1 is
  // the step that opened it — so a gate-folder producer at cycle 1 is not one
  // this gate wrote.
  if (role === 'producer' && folder.cycle === 1) return null;
  return role;
}

// One round, and the floor the next one must not predate: its producer's
// delivery answers these reviews, so it cannot be older than the newest.
function roundAt(
  position: GatePosition,
  cycle: number,
  entries: readonly TrailEntry[],
  floorIn: number | null,
): { round: TrailRound | null; floor: number | null } {
  const producer = entries.find((e) => e.role === 'producer' && fresh(e, floorIn)) ?? null;
  let floor = producer?.deliveredAt ?? floorIn;
  const reviewers = entries
    .filter((e) => e.role === 'reviewer' && fresh(e, floor))
    .toSorted(
      (a, b) =>
        position.validators.indexOf(a.activityType) - position.validators.indexOf(b.activityType),
    );
  const refuter = entries.find((e) => e.role === 'refuter' && fresh(e, floor)) ?? null;
  for (const r of reviewers) floor = later(floor, r.deliveredAt);
  if (producer === null && reviewers.length === 0) return { round: null, floor };
  return { round: { cycle, producer, reviewers, refuter }, floor };
}

function later(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

// A file never committed cannot be dated, and is kept: the floor only ever
// drops what git proves is older.
function fresh(entry: TrailEntry, floor: number | null): boolean {
  return floor === null || entry.deliveredAt === null || entry.deliveredAt >= floor;
}

function activityOf(stepId: string, position: GatePosition): string {
  if (stepId === position.openingStepId) return position.producer;
  return stepId.slice(position.gateStepId.length + 2);
}

// The folder's outcome: whichever of its result, end marker or refusal was
// committed LAST — a re-run overwrites the folder it writes and leaves the
// rest, so a stale `failed.md` beside a fresh `result.json` is history, not
// the outcome. A tie goes to the result.
function entryOf(
  role: TrailRole,
  activityType: string,
  files: readonly StepFolderFile[],
): TrailEntry | null {
  const candidates: {
    result: TrailResult;
    at: number | null;
    sha: string | null;
    rank: number;
    record?: StepFolderFile['record'];
  }[] = [];
  for (const file of files) {
    const result = resultOf(file);
    if (result === null) continue;
    const rank = result.kind === 'json' || result.kind === 'md' ? 0 : 1;
    candidates.push({
      record: file.record,
      result,
      at: file.committedAt,
      sha: file.commitSha ?? null,
      rank,
    });
  }
  const best = candidates.toSorted((a, b) => atOf(b) - atOf(a) || a.rank - b.rank)[0];
  if (best === undefined) return null;
  return {
    role,
    activityType,
    result: best.result,
    ...(best.record && { record: best.record }),
    deliveredAt: best.at,
    deliveredSha: best.sha,
  };
}

// Never committed sorts as newest: it was written after every commit.
function atOf(c: { at: number | null }): number {
  return c.at ?? Number.POSITIVE_INFINITY;
}

function resultOf(file: StepFolderFile): TrailResult | null {
  if (file.name === RESULT_JSON) {
    try {
      // The bare submission; a delivery-shaped file reads as the payload it carries.
      return { kind: 'json', payload: bareSubmission(JSON.parse(file.content)) };
    } catch {
      // silent-catch-ok: parse probe — a result that is not JSON is read as markdown
      return { kind: 'md', content: file.content };
    }
  }
  if (file.name === RESULT_MD) return { kind: 'md', content: file.content };
  if ((MARKER_FILES as readonly string[]).includes(file.name)) {
    return { kind: 'marker', file: file.name, content: file.content };
  }
  if (file.name === REJECTION_MD) return { kind: 'refused', content: file.content };
  return null;
}

// The files a reader must fetch from each step folder — nothing else in it
// (instructions, traces, rendered documents) is part of the history.
export const TRAIL_FILES: readonly string[] = [
  RESULT_JSON,
  RESULT_MD,
  ...MARKER_FILES,
  REJECTION_MD,
];

// The entries of the round in flight for `activityTypes`, in that order: what
// already delivered in it before this run started — the gate's verifiers,
// which under `verify-before-review` finish before any reviewer starts
// (_plans/pipeline-efficiency.md #10). Dated like the trail: an entry older
// than the producer delivery this round reviews is left over from an earlier
// run of the gate, and is dropped.
export function roundInFlight(
  position: GatePosition,
  folders: readonly StepFolder[],
  activityTypes: readonly string[],
): TrailEntry[] {
  const inRound = (stepId: string | null): StepFolder | undefined =>
    stepId === null
      ? undefined
      : folders.find((f) => f.stepId === stepId && f.cycle === position.cycle);
  // Round 1 reviews the step that opened the gate; round N the producer's
  // revise turn filed under N.
  const producerFolder = inRound(
    position.cycle === 1
      ? position.openingStepId
      : activityStepId(position.gateStepId, position.producer),
  );
  const delivery =
    producerFolder === undefined
      ? null
      : entryOf('producer', position.producer, producerFolder.files);
  const floor = delivery?.deliveredAt ?? null;
  return activityTypes.flatMap((type) => {
    const folder = inRound(activityStepId(position.gateStepId, type));
    const entry = folder === undefined ? null : entryOf('reviewer', type, folder.files);
    return entry !== null && fresh(entry, floor) ? [entry] : [];
  });
}
