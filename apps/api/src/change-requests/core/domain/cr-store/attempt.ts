// An attempt as the CR store writes it (_plans/one-cr-store.md, Phase 5): one `activity_records`
// row, opened by `attempts.start` and changed by `attempts.update`, both through `ICrStore` —
// the one writer of the attempt's place in the run history (`step_key`, `run`, `round`, `seat`,
// beside the `run_id` / `round_id` / `seat_kind` / `seat_key` ids its placement answers).

import type { CrView } from '@rogo/api-schemas';

import type { SeatKind } from '../run-history.js';

// JSON as a column holds it.
export type AttemptJson =
  | null
  | boolean
  | number
  | string
  | readonly AttemptJson[]
  | { readonly [key: string]: AttemptJson | undefined };

// Where the attempt sits: the ids its placement answered, and the link itself — the step's round
// path (`roundPathOf`), the run's number, the innermost round's number and the seat.
export interface AttemptPlacement {
  readonly runId: string;
  readonly roundId: string;
  readonly seatKind: SeatKind;
  readonly seatKey: string;
  readonly stepKey: string;
  readonly run: number;
  readonly round: number;
}

// The seat as the `seat` column names it: `<kind>:<key>`.
export function seatColumnOf(placement: Pick<AttemptPlacement, 'seatKind' | 'seatKey'>): string {
  return `${placement.seatKind}:${placement.seatKey}`;
}

export interface AttemptStart {
  readonly id: string;
  readonly changeRequestId: string;
  readonly phaseId: string | null;
  readonly activityType: string;
  readonly agentId: string;
  readonly attemptNumber: number;
  readonly inputData: unknown;
  readonly correlationId: string | null;
  readonly headAtStart: string | null;
  readonly deploySha: string | null;
  readonly taskQueue: string | null;
  readonly startedAt: Date;
  // Null: unplaced (the intake, or a placement that could not be made).
  readonly placement: AttemptPlacement | null;
  // A Temporal retry of a record that already exists (a stable record id): the row is opened
  // again — its attempt number, agent and build moved, the last try's failure cleared — and its
  // placement written only when `placeOnRetry` (it had none yet).
  readonly retry: boolean;
  readonly placeOnRetry: boolean;
}

// What `attempts.start` refuses, against the change request's document (one-cr-store 6.1, 6.2): the
// foreign keys the folded tables held on the attempt's row — `(run_id, change_request_id) →
// cr_runs`, `(round_id, run_id) → step_rounds` and `phase_id → implementation_phases` — now this
// rule, run by the Postgres adapter and the fake alike (contract: "attempts.start places only in
// the document's runs and phases"). A placement names a run of the change request, a round of that
// run whose link (`stepKey`, `run`, `round`) is the round's own, and a phase the document holds.
// Null when the attempt may start. A retry that keeps its placement is checked on its phase only.
export function attemptStartProblem(
  view: CrView,
  attempt: Pick<AttemptStart, 'phaseId' | 'placement'>,
  // False for a retry that keeps the placement it has: only its phase is checked.
  placing = true,
): string | null {
  if (attempt.phaseId !== null && !(view.phases ?? []).some((p) => p.id === attempt.phaseId)) {
    return `no phase ${attempt.phaseId}`;
  }
  const placement = attempt.placement;
  if (placement === null || !placing) return null;
  const run = (view.runs ?? []).find((one) => one.id === placement.runId);
  if (run === undefined) return `no run ${placement.runId}`;
  if (run.number !== placement.run) {
    return `run ${placement.runId} is number ${String(run.number)}, not ${String(placement.run)}`;
  }
  const link = attemptLinkOf(
    {
      runs: [run],
      steps: run.steps,
      rounds: run.steps.flatMap((step) =>
        step.rounds.map((round) => ({ ...round, runStepId: step.id, runId: run.id })),
      ),
    },
    placement.roundId,
  );
  if (link === null) return `no round ${placement.roundId} in run ${String(run.number)}`;
  if (link.stepKey !== placement.stepKey || link.round !== placement.round) {
    return `round ${placement.roundId} is ${link.stepKey}#${String(link.round)}, not ${placement.stepKey}#${String(placement.round)}`;
  }
  return null;
}

// What a later write of the attempt sets: only the columns named. A JSON column takes any JSON
// value (`AttemptJson`); null is the column's NULL.
export interface AttemptPatch {
  readonly status?: string;
  readonly errorMessage?: string | null;
  readonly failureClass?: unknown;
  readonly errorDetail?: unknown;
  readonly completedAt?: Date | null;
  readonly inputData?: unknown;
  readonly outputData?: unknown;
  readonly timing?: unknown;
  readonly caps?: unknown;
  readonly trigger?: unknown;
  readonly documentsDelivered?: unknown;
  readonly captureReadyAt?: Date | null;
  readonly deliveryError?: string | null;
  readonly deliveredSha?: string | null;
  readonly submitAttempts?: number | null;
  readonly lastRejection?: string | null;
  readonly submitRejections?: unknown;
  readonly sessionPath?: string | null;
  readonly lastProgressAt?: Date | null;
}

// Which attempts `attempts.find` reads (_plans/one-cr-store.md 10.1): every condition named holds.
// A phase of null is a change-request-level attempt; `phaseIds` keeps any of the phases.
export interface AttemptQuery {
  readonly crId?: string;
  readonly ids?: readonly string[];
  readonly phaseId?: string | null;
  readonly phaseIds?: readonly string[];
  readonly activityType?: string;
  readonly status?: string;
  // The round and seat the attempt is placed in (its placement, one-cr-store 5.1).
  readonly roundId?: string;
  readonly seat?: { readonly kind: string; readonly key: string };
  // Only the change request's current run (`run-history-scope.ts`): an attempt with no run is kept.
  readonly runScope?: { readonly currentRunId: string | null; readonly hasRuns: boolean };
  // A panel member's attempt left out (`inputData.panel.role` is 'member'; review-panels 3.6).
  readonly notPanelMember?: boolean;
  // In this order, each key ascending unless `desc`; Postgres's NULL order (last ascending, first
  // descending). No order: the store's own.
  readonly orderBy?: readonly AttemptOrder[];
  readonly limit?: number;
}

export interface AttemptOrder {
  readonly by: 'createdAt' | 'startedAt' | 'completedAt' | 'id';
  readonly desc?: boolean;
}

// The link of a placement inside a run history the caller holds (a restored seed's): the round's
// path of step keys up through its parents, its run's number and its own. Null when the round is
// not in it.
export function attemptLinkOf(
  history: {
    readonly runs: readonly { readonly id: string; readonly number: number }[];
    readonly steps: readonly {
      readonly id: string;
      readonly stepKey: string;
      readonly parentRoundId: string | null;
    }[];
    readonly rounds: readonly {
      readonly id: string;
      readonly runStepId: string;
      readonly runId: string;
      readonly number: number;
    }[];
  },
  roundId: string,
): { stepKey: string; run: number; round: number } | null {
  const round = history.rounds.find((candidate) => candidate.id === roundId);
  const run = history.runs.find((candidate) => candidate.id === round?.runId);
  if (round === undefined || run === undefined) return null;
  const keys: string[] = [];
  let at: string | null = round.id;
  for (let depth = 0; at !== null && depth < 8; depth += 1) {
    const level = history.rounds.find((candidate) => candidate.id === at);
    const step = history.steps.find((candidate) => candidate.id === level?.runStepId);
    if (step === undefined) return null;
    keys.unshift(step.stepKey);
    at = step.parentRoundId;
  }
  return at === null ? { stepKey: keys.join('/'), run: run.number, round: round.number } : null;
}

// `attempts.start` refused the attempt (`attemptStartProblem`): nothing was written.
export class AttemptStartRefusedError extends Error {
  constructor(
    readonly attemptId: string,
    why: string,
  ) {
    super(`attempt ${attemptId} refused: ${why}`);
    this.name = 'AttemptStartRefusedError';
  }
}

// The check `attempts.start` runs, by the Postgres adapter and the fake alike: a new row is
// checked whole, a retry of an existing row on its phase and — only when it is placed now — its
// placement.
export function assertAttemptStart(
  view: CrView,
  attempt: Pick<AttemptStart, 'id' | 'phaseId' | 'placement' | 'retry' | 'placeOnRetry'>,
  existed: boolean,
): void {
  const placing = !attempt.retry || !existed || attempt.placeOnRetry;
  const problem = attemptStartProblem(view, attempt, placing);
  if (problem !== null) throw new AttemptStartRefusedError(attempt.id, problem);
}
