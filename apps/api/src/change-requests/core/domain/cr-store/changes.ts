// The closed set of changes the CR store applies (_plans/one-cr-store.md, 3.2): every write of a CR
// fact is one of these, and `apply.ts` holds the one rule for each. A new fact is a new variant
// here and a section of `CrView` (@rogo/api-schemas `cr-view.ts`) — never a write elsewhere.

import {
  crStateInputSchema,
  crViewAskSchema,
  crViewBaseVerificationSchema,
  crViewBranchHeadSchema,
  crViewDisputeSchema,
  crViewEvidenceSchema,
  crViewInputSchema,
  crViewMergeOrderSchema,
  crViewPhaseChangesSchema,
  crViewPhaseSchema,
  crViewRunSchema,
  personAskAnswerItemSchema,
  personAskJudgeRecordSchema,
  personAskShownItemSchema,
  stopPointSourceSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import { FILES_CHANGES } from './changes-files.js';
import { INTERVENTION_CHANGES } from './changes-interventions.js';
import { PLAN_AMENDMENT_CHANGES } from './changes-plan-amendments.js';
import { PROGRESS_CHANGES } from './changes-progress.js';
import { RECORD_CHANGES } from './changes-records.js';
import { SKIP_CHANGES } from './changes-skips.js';
import { SUBMISSION_CHANGES } from './changes-submission.js';

const generation = z.number().int().nonnegative();

// A new generation of the change request (3.1): only this change moves the generation, so an
// activity left over from an execution recovery terminated can never write again. A recovery
// restart takes the next one; a stranded reset's draft takes the one past every generation its
// kept facts used (`next`, at least one past the current).
const recoveryStarted = z.strictObject({
  kind: z.literal('recoveryStarted'),
  generation,
  reason: z.enum(['restart', 'reset']),
});

const at = z.iso.datetime();
const hostMergeObserved = z.strictObject({
  kind: z.literal('hostMergeObserved'),
  sha: z.string().min(1),
  at,
});
const askId = z.string().min(1);

// The asks of the person (Phase 4), one change per guarded transition of today's
// `IPersonAskStore`: the rule refuses a transition its ask is not in, so a caller decides on the
// document it read and the store applies it only to that document.
//
//   askDrafted    a new ask, `drafted` (the tool stored it) or `asked` (a hosted session showed it)
//   askAsked      drafted → asked, with its ticket and the session the answer resumes
//   askClaimed    an asked, unclaimed, unanswered ask is claimed for an answer being accepted
//   askReleased   a claim that stored nothing is let go
//   askAnswered   the answers, once
//   askDelivered  the re-run read them
//   askWithdrawn  never shown (`drafted`), or open when a restart closed its run (`open`: drafted,
//                 or asked and never answered)
const askDrafted = z.strictObject({
  kind: z.literal('askDrafted'),
  ask: crViewAskSchema.extend({
    state: z.enum(['drafted', 'asked']),
    items: z.array(personAskShownItemSchema),
    judge: personAskJudgeRecordSchema,
    answers: z.null(),
    claimedAt: z.null(),
    answeredBy: z.null(),
    answeredAt: z.null(),
    deliveredAt: z.null(),
  }),
});
const askAsked = z.strictObject({
  kind: z.literal('askAsked'),
  askId,
  ticketId: z.string().nullable(),
  sessionId: z.string().nullable(),
});
const askClaimed = z.strictObject({ kind: z.literal('askClaimed'), askId, at });
const askReleased = z.strictObject({ kind: z.literal('askReleased'), askId });
const askAnswered = z.strictObject({
  kind: z.literal('askAnswered'),
  askId,
  answers: z.array(personAskAnswerItemSchema).min(1),
  by: z.string().min(1),
  at,
});
const askDelivered = z.strictObject({ kind: z.literal('askDelivered'), askId, at });
const askWithdrawn = z.strictObject({
  kind: z.literal('askWithdrawn'),
  askIds: z.array(askId).min(1),
  from: z.enum(['drafted', 'open']),
});

// The stop (Phases 7.5, 7.6): set once at the start from `dispatcher.stopAfter` (`after` null:
// none), and where the run is against it, as the run itself says.
const stopSet = z.strictObject({
  kind: z.literal('stopSet'),
  source: stopPointSourceSchema.optional(),
  predecessorsOverridden: z.literal(true).optional(),
  after: z.string().min(1).nullable(),
});
const stopReached = z.strictObject({
  kind: z.literal('stopReached'),
  at: z.enum(['arrived', 'left', 'passed']),
  stopAfter: z.string().min(1),
  stepIndex: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
  when: at,
});

// A verifier dispute asked of the person (Phase 7.4), once per ask.
const disputeRecorded = z.strictObject({
  kind: z.literal('disputeRecorded'),
  dispute: crViewDisputeSchema,
});

// ── Control inputs (Phase 6.5) ─────────────────────────────────────────────────────────────────
//
//   inputCreated     a new input, pending: its id and its source each new to the document (the
//                    table's primary key and its (change request, source) unique key, now the rule)
//   inputRecorded    the workflow's receipt: accepted, applied or refused — never after an applied,
//                    refused or superseded one (a delayed answer never regresses it)
//   inputsSuperseded still pending (or accepted) when a restart closed the run
const receiptSchema = z.looseObject({
  accepted: z.boolean(),
  inputId: z.string().min(1),
  generation,
  seq: z.number().int().nonnegative(),
  reason: z.string().optional(),
  applied: z.boolean().optional(),
});
const inputCreated = z.strictObject({
  kind: z.literal('inputCreated'),
  input: crViewInputSchema.extend({
    input: crStateInputSchema,
    disposition: z.literal('pending'),
    receipt: z.null(),
  }),
});
const inputRecorded = z.strictObject({
  kind: z.literal('inputRecorded'),
  inputId: z.string().min(1),
  disposition: z.enum(['accepted', 'applied', 'refused']),
  receipt: receiptSchema,
  at,
});
const inputsSuperseded = z.strictObject({
  kind: z.literal('inputsSuperseded'),
  inputIds: z.array(z.string().min(1)).min(1),
  at,
});

// ── Evidence (Phase 6.6) ───────────────────────────────────────────────────────────────────────
//
//   evidenceSaved    a piece of evidence, its content already a blob: its id and its
//                    (generation, key) each new to the document (the table's primary key and its
//                    unique key, now the rule). Written at the generation it names: the store's
//                    generation fence refuses it from any other.
const evidenceSaved = z.strictObject({
  kind: z.literal('evidenceSaved'),
  evidence: crViewEvidenceSchema.extend({ checked: z.literal(true) }),
});

const branchHeadRecorded = z.strictObject({
  kind: z.literal('branchHeadRecorded'),
  head: crViewBranchHeadSchema,
});

//   baseVerificationRecorded  the repository's checks on the base (early-lint 3.2): replaces the
//                    one recorded before — a later run on the same base is the newer fact, one on
//                    another base supersedes it. The base it names is decided by its writer.
//                    Fenced (4.11): refused in another generation than the run started in, and a
//                    result refused unless its own run (`runId`) holds the fact.
const baseVerificationRecorded = z.strictObject({
  kind: z.literal('baseVerificationRecorded'),
  result: crViewBaseVerificationSchema,
});

// ---- Run history (6.1) --------------------------------------------------------------------------
// The one writer of `doc.runs` and `doc.currentRunId` (what `IRecordPlacement` stores; the
// workflow decides every fact, these only store what it told):
//
//   runOpened  a start or a start-over opens the next run, ending `ends` (the open run) as
//              `restarted`; it becomes the current run
//   runEnded   a stranded reset ends the open run (`runId`; null when none is open) and clears the
//              current run
//   runPlaced  each step and round along an attempt's path that is not there yet, made with the
//              ids the caller minted; one already there is kept as its first placement made it
const runId = z.string().min(1);
const runOpened = z.strictObject({
  kind: z.literal('runOpened'),
  run: crViewRunSchema.extend({
    endedAt: z.null(),
    endReason: z.null(),
    steps: z.array(crViewRunSchema.shape.steps.element).max(0),
  }),
  ends: z.strictObject({ runId, at }).nullable(),
});
const runEnded = z.strictObject({
  kind: z.literal('runEnded'),
  runId: runId.nullable(),
  reason: z.literal('stranded_reset'),
  at,
});
const runPlacedLevel = z.strictObject({
  // The ids a new step and a new round take; an existing one keeps its own.
  stepId: z.string().min(1),
  roundId: z.string().min(1),
  stepKey: z.string().min(1),
  phaseNumber: z.number().int().nullable(),
  stepIndex: z.number().int(),
  kind: z.enum(['activity', 'gate_cycle', 'child_workflow', 'phase']),
  round: z.number().int().positive(),
  openedBy: z.enum(['first', 'send_back', 'redo']),
  redoRequestId: z.string().nullable(),
  gateCycle: z.number().int().nullable(),
  phaseId: z.string().nullable(),
});
export type RunPlacedLevel = z.infer<typeof runPlacedLevel>;
const runPlaced = z.strictObject({
  kind: z.literal('runPlaced'),
  runId,
  levels: z.array(runPlacedLevel).min(1).max(3),
  source: z.enum(['workflow', 'inferred', 'backfill']),
  at,
});
// A cr:test seed's run history restored into its new change request, ids already allocated
// (activity-data-model 3.6): only into a document with no run yet.
const runsRestored = z.strictObject({
  kind: z.literal('runsRestored'),
  runs: z.array(crViewRunSchema).min(1),
  currentRunId: runId.nullable(),
});

// ---- Implementation phases (6.2) ----------------------------------------------------------------
// The one writer of `doc.phases`, one change per write of today's `IPhaseService`:
//
//   phaseCreated           a phase the planner's output made: the next generation of its number
//   phaseStatusSet         its status (its first `in_progress` stamps `startedAt`, its first
//                          `completed` stamps `completedAt`)
//   phaseCommitRecorded    the phase committer's commit
//   phasesSuperseded       archived (a redo, a design correction, a restart): a phase already
//                          archived keeps its stamp
//   phasesRedone           a redo's immutable effects: the old identities archived, the kept ones
//                          reset to pending, in one write
//   phaseChangesRecorded   what its commit changed (its diff a document, by digest)
const phaseId = z.string().min(1);
const phaseCreated = z.strictObject({
  kind: z.literal('phaseCreated'),
  phase: crViewPhaseSchema.extend({
    status: z.literal('pending'),
    commitSha: z.null(),
    commitMessage: z.null(),
    startedAt: z.null(),
    completedAt: z.null(),
    supersededAt: z.null(),
    changes: z.null(),
  }),
});
const phaseStatusSet = z.strictObject({
  kind: z.literal('phaseStatusSet'),
  phaseId,
  status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'blocked', 'cancelled']),
  at,
});
const phaseCommitRecorded = z.strictObject({
  kind: z.literal('phaseCommitRecorded'),
  phaseId,
  sha: z.string().min(1),
  message: z.string(),
  at,
});
const phasesSuperseded = z.strictObject({
  kind: z.literal('phasesSuperseded'),
  phaseIds: z.array(phaseId).min(1),
  at,
});
const phasesRedone = z.strictObject({
  kind: z.literal('phasesRedone'),
  superseded: z.array(phaseId),
  reset: z.array(phaseId),
  at,
});
const phaseChangesRecorded = z.strictObject({
  kind: z.literal('phaseChangesRecorded'),
  phaseId,
  changes: crViewPhaseChangesSchema,
});

const mergeOrderRecorded = z.strictObject({
  kind: z.literal('mergeOrderRecorded'),
  order: crViewMergeOrderSchema,
});

export const crChangeSchema = z.discriminatedUnion('kind', [
  recoveryStarted,
  askDrafted,
  askAsked,
  askClaimed,
  askReleased,
  askAnswered,
  askDelivered,
  askWithdrawn,
  stopSet,
  stopReached,
  disputeRecorded,
  // ── Phase 6.3, 6.4: the CR's own records (`changes-records.ts`) ──
  ...RECORD_CHANGES,
  // Phase 6.5, 6.6
  inputCreated,
  inputRecorded,
  inputsSuperseded,
  evidenceSaved,
  branchHeadRecorded,
  baseVerificationRecorded,
  mergeOrderRecorded,
  hostMergeObserved,
  // Run history (6.1).
  runOpened,
  runEnded,
  runPlaced,
  runsRestored,
  // Implementation phases (6.2).
  phaseCreated,
  phaseStatusSet,
  phaseCommitRecorded,
  phasesSuperseded,
  phasesRedone,
  phaseChangesRecorded,
  // A running step's interventions (7.1, `changes-interventions.ts`).
  ...INTERVENTION_CHANGES,
  // The workflow's progress (8.2, `changes-progress.ts`).
  ...PROGRESS_CHANGES,
  ...SUBMISSION_CHANGES,
  // The plan steps skipped (`changes-skips.ts`, agent-cr-wait-note-and-step-handoff 3.2).
  ...SKIP_CHANGES,
  // The plan steps amended (`changes-plan-amendments.ts`, plan-amend-step).
  ...PLAN_AMENDMENT_CHANGES,
  ...FILES_CHANGES,
]);
export type CrChange = z.infer<typeof crChangeSchema>;
export type CrChangeKind = CrChange['kind'];
