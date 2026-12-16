// The agent interface's policy (_plans/change-request-agent-interface.md, 3.1): for each act tool,
// whether the operations System may act alone or must ask a person first. Pure — the act tools
// (`act-tools.ts`) gather the facts and hand them in, and the same facts give the same decision.
// The policy lives here and nowhere else: never in a prompt, so a model cannot widen it, and an
// approval is a person-only route, so a model cannot approve its own request (Notes, "Policy in
// code").
//
// A tool acts alone only under its condition; every other case — missing facts included — is
// `approval`:
//
//   reconcile_cr       the change request is in flight and has a pending ticket whose committed
//                      deliverable a reconcile pass would deliver now.
//   retry_step         the cause is `step_failed`; the call is bound to the failed attempt the
//                      cause names; redoing it redoes that step alone (an activity step — not a
//                      gate cycle, whose redo rewinds the producer and its reviewers, nor the
//                      build); no automatic repeat was filed for this attempt yet; and the failed
//                      record is the step's latest, failed, classified `infrastructure`, under
//                      `AUTO_RETRY_CAP` automatic repeats (`retryableFailure`).
//   resume_cr          the Dispatcher's check: it owns the pause (a person's pause never is) and
//                      every condition is clear, its switch on included.
//   start_ready_draft  the Dispatcher's check admits it and its switch is on.
//   skip_step          always: a plan step dropped is recorded and audited, redoes nothing and
//                      changes nothing delivered (_plans/agent-cr-wait-note-and-step-handoff.md).
//   act                the next-actions act (_docs/features/next-actions.md): decided by the
//                      `(subject, kind)` table, `ACT_POLICY` — a pair it names decides as the old
//                      tool it replaces did, on the same facts; every other pair is `approval`.
//
// Every Phase 4 tool (`GATED_TOOL_NAMES`) is `approval`, always.
//
// The tools with a `mode` (`READ_OR_ACT_TOOL_NAMES`, _plans/dispatcher-keeps-work-moving.md 4.3):
//
//   next_to_run        read: alone — it answers what it would do and sends nothing. act: approval,
//   unblock_cr         always, like `redo_from_step` (and `retry_step` off its condition): a
//                      model never moves held work or unsticks a run alone through the tool.
//                      The Dispatcher's own call (`system:dispatcher`) never goes through the
//                      tool: its pass calls the services directly, under its acting lock, and
//                      each service's own table says what it may do alone.
//
// What an approval overrides. A person's approval is the authority for the policy's conditions,
// never for the safety checks the services make right next to their mutation:
//   - overridden (policy): who paused it (a person's pause is resumed on approval), what it still
//     waits for (an overlap), a redo waited for (`needsRedo`), "no new work may start", the
//     Dispatcher's switch; the failure class, the automatic-repeat cap, the gate a retry rewinds;
//     a reconcile with nothing seen committed.
//   - never overridden (safety): a non-environment park, a closed run,
//     not at its pause gate, or cannot replay; a definition the running workflow does not carry;
//     a change request no longer open; and the stored facts — a different run, record, step,
//     target or cause than the request was made on is STALE and nothing is done.
//   An approved `resume_cr` may release only its exact unpaused environment park when that
//   park allows resume. Generation, park, step and cycle remain bound to the approval across
//   Continue-As-New; automatic resume cannot release any park.
//   Other approved `resume_cr` calls whose Dispatcher refuses resume through the control
//   route's live checks (`ControlDispatcherControl.resume`); a Dispatcher pause record it leaves
//   open closes itself on the Dispatcher's next pass once nothing holds it (the control then finds
//   the run not paused).

import type { CrFacts } from '@rogo/api-schemas';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';

import { type RetryCandidate, retryableFailure } from '../../core/domain/failure-class.js';

export type PolicyDecision = 'alone' | 'approval';

export interface PolicyVerdict {
  decision: PolicyDecision;
  // Why, in a sentence a model passes on.
  reason: string;
}

// The tools the policy may let act alone (3.4).
export const ACT_ALONE_TOOL_NAMES = [
  'reconcile_cr',
  'retry_step',
  'resume_cr',
  'start_ready_draft',
  'act',
  // _plans/agent-cr-wait-note-and-step-handoff.md 4.2: one plan step dropped, recorded and audited.
  'skip_step',
] as const;
export type ActAloneToolName = (typeof ACT_ALONE_TOOL_NAMES)[number];

// The tools that always need a person's approval (Phase 4). Phase 4 registers each against this
// list; a name here never acts alone, whatever its facts.
export const GATED_TOOL_NAMES = [
  // 4.2 tickets and gates
  'approve',
  'reject',
  'answer_ticket',
  'answer_ask',
  'redo_from_step',
  'cancel_session',
  'design_review_verdict',
  // 4.3 control
  'pause_cr',
  'cancel_cr',
  'restart_cr',
  // 4.4 workflow recovery
  'recover_cr',
  // 4.5 merge conflicts
  'resolve_conflict',
  // 4.6 drafts
  'edit_draft',
  'set_areas',
  'delete_draft',
  'start_cr',
  // 4.7 dispatch
  'allow_together',
  'revoke_permission',
  'dismiss',
  // 4.8 intake
  'intake_create',
  'intake_answer',
  'intake_comment',
  'intake_message',
  'intake_skip',
  'intake_approve',
  'intake_continue_as_epic',
  'intake_close',
  'intake_cancel',
  'intake_resume',
  // _plans/intake-reruns-and-ask-about-intake.md, Phase 5
  'intake_rerun',
  'intake_decide_shape',
  'intake_restart',
  'draft_from_attachment',
  // Independent Ask hotfix work: each operation requires approval under confined access.
  'cr_hotfix',
  // 4.9 preview leases
  'release_preview_lease',
  // _plans/agent-cr-wait-note-and-step-handoff.md 2.5: a note steers the running step.
  'note_to_run',
  // _plans/plan-amend-step.md: one step of the accepted plan changed, from the diff it shows.
  'plan_amend',
] as const;
export type GatedToolName = (typeof GATED_TOOL_NAMES)[number];

// The tools with a `mode`: the read alone, the act on a person's approval (4.3).
export const READ_OR_ACT_TOOL_NAMES = ['next_to_run', 'unblock_cr'] as const;
export type ReadOrActToolName = (typeof READ_OR_ACT_TOOL_NAMES)[number];

export type PolicyToolName = ActAloneToolName | GatedToolName | ReadOrActToolName;

// ── the facts each tool's decision reads ────────────────────────────────────

// `reconcile_cr`: the change request's pending tickets, and how many of them a reconcile pass
// would deliver now from what is committed (`committedDeliverables`).
export interface ReconcilePolicyFacts {
  pending: number;
  deliverable: number;
}

// Where a redo of the failed step lands (`findRedoStepIndex` on the frozen definition):
// `step` — that activity step alone; `gate` — the gate cycle hosting it, producer and reviewers;
// `build` — the whole implementation; `none` — no step of the definition.
export type RetryTarget = 'step' | 'gate' | 'build' | 'none';

// `retry_step`.
export interface RetryPolicyFacts {
  // The failed record the cause names; null when it names none.
  failedRecordId: string | null;
  // The record the call is bound to (`args.failedRecordId`); null when the call names none.
  boundRecordId: string | null;
  // The failed record as the classification reads it; null when it is not found.
  candidate: RetryCandidate | null;
  // The latest record of the failed step (same activity type and phase).
  latestRecordIdOfStep: string | null;
  // Automatic repeats already made of the step since its last attempt that was not one.
  automaticRepeats: number;
  cap?: number;
  // An automatic repeat was already filed for this very failed record.
  alreadyRetried: boolean;
  target: RetryTarget;
}

// `resume_cr`: the Dispatcher's `resumeCheck`.
export interface ResumePolicyFacts {
  owned: boolean;
  clear: boolean;
  reasons: string[];
}

// `start_ready_draft`: the Dispatcher's `startCheck`.
export interface StartPolicyFacts {
  admitted: boolean;
  actsOn: boolean;
  reasons: string[];
}

// `act`: what is acted on, by subject type and kind; the facts the pair's old tool decided on
// ride beside it (`retry`, `resume`, …).
export interface ActPolicyFacts {
  subjectType: string;
  kind: string;
}

export interface PolicyFacts {
  // Trusted context from the hosted Ask boundary, never part of a tool's model input.
  access?: AskAccess;
  // The change request's facts (`factsOf`); null when it is not in flight.
  cr: CrFacts | null;
  // A tool with a `mode` (`READ_OR_ACT_TOOL_NAMES`): the call's.
  mode?: 'read' | 'act';
  reconcile?: ReconcilePolicyFacts;
  retry?: RetryPolicyFacts;
  resume?: ResumePolicyFacts;
  start?: StartPolicyFacts;
  act?: ActPolicyFacts;
}

// ── the decision ────────────────────────────────────────────────────────────

const alone = (reason: string): PolicyVerdict => ({ decision: 'alone', reason });
const approval = (reason: string): PolicyVerdict => ({ decision: 'approval', reason });

const ALONE = new Set<string>(ACT_ALONE_TOOL_NAMES);

export function isActAloneTool(tool: string): tool is ActAloneToolName {
  return ALONE.has(tool);
}

const READ_OR_ACT = new Set<string>(READ_OR_ACT_TOOL_NAMES);

export function isReadOrActTool(tool: string): tool is ReadOrActToolName {
  return READ_OR_ACT.has(tool);
}

export function policyOf(tool: string, facts: PolicyFacts): PolicyVerdict {
  if (isReadOrActTool(tool)) return readOrActPolicy(tool, facts);
  if (!isActAloneTool(tool)) {
    return approval(`${tool} always needs a person's approval.`);
  }
  switch (tool) {
    case 'reconcile_cr': {
      return reconcilePolicy(facts);
    }
    case 'retry_step': {
      return retryPolicy(facts);
    }
    case 'resume_cr': {
      return resumePolicy(facts);
    }
    case 'start_ready_draft': {
      return startPolicy(facts);
    }
    case 'act': {
      return actPolicy(facts);
    }
    case 'skip_step': {
      return alone(
        'Skipping one plan step is recorded and audited; it redoes nothing and changes nothing delivered.',
      );
    }
  }
}

// The `(subject, kind)` pairs `act` may do alone, each decided as the old tool it replaces
// (_plans/next-actions.md 3.2): its facts are that tool's. A subject's phase adds its rows; a pair
// not named here always asks a person.
type ActPolicyTool = Exclude<ActAloneToolName, 'act'>;
const ACT_POLICY_ROWS: readonly (readonly [pair: string, tool: ActPolicyTool])[] = [];
const ACT_POLICY: ReadonlyMap<string, ActPolicyTool> = new Map(ACT_POLICY_ROWS);

function actPolicy(facts: PolicyFacts): PolicyVerdict {
  if (facts.access === 'full')
    return alone('This Ask has full access: immediate audited acts are authorized.');
  const { act } = facts;
  if (act === undefined) return approval('What it acts on could not be read.');
  const tool = ACT_POLICY.get(`${act.subjectType}:${act.kind}`);
  if (tool === undefined) {
    return approval(
      `${act.kind} on a ${act.subjectType.replaceAll('_', ' ')} always needs a person's approval.`,
    );
  }
  return policyOf(tool, facts);
}

function readOrActPolicy(tool: ReadOrActToolName, { mode }: PolicyFacts): PolicyVerdict {
  if (mode === 'read') {
    return alone(`A read of ${tool} changes nothing: it says what it would do and sends nothing.`);
  }
  return approval(
    `${tool}'s act always needs a person's approval; the Dispatcher's own call does not go through this tool.`,
  );
}

function reconcilePolicy({ cr, reconcile }: PolicyFacts): PolicyVerdict {
  if (cr === null) return approval('The change request is not in flight.');
  if (reconcile === undefined) return approval('Its tickets could not be read.');
  if (reconcile.pending === 0) return approval('It has no pending ticket.');
  if (reconcile.deliverable === 0) {
    return approval(
      'None of its pending tickets has a delivered result that a reconcile would deliver.',
    );
  }
  return alone(
    `${String(reconcile.deliverable)} of its ${String(reconcile.pending)} pending tickets ${reconcile.deliverable === 1 ? 'has a delivered result' : 'have delivered results'} the workflow has not been given.`,
  );
}

const RETRY_REFUSALS = {
  not_failed: 'The record it names did not fail.',
  superseded: 'A later attempt of the step superseded the failed record.',
  not_infrastructure: 'The failure is not classified as infrastructure.',
  unclassified: 'The failure is not classified.',
  cap_reached: 'The step was already repeated automatically as often as the cap allows.',
} as const;

const RETRY_TARGETS: Record<Exclude<RetryTarget, 'step'>, string> = {
  gate: 'Redoing it rewinds the gate that hosts it, producer and reviewers, not the step alone.',
  build: 'Redoing it redoes the whole implementation, not the step alone.',
  none: 'The failed step is not a step its definition can redo.',
};

function retryPolicy({ cr, retry }: PolicyFacts): PolicyVerdict {
  if (cr === null) return approval('The change request is not in flight.');
  if (cr.cause?.kind !== 'step_failed') {
    return approval(
      cr.cause === null
        ? 'Nothing failed: no step waits to be retried.'
        : `It waits on ${cr.cause.kind}, not on a failed step.`,
    );
  }
  const noRecord = 'The failure names no record to retry.';
  if (retry === undefined) return approval(noRecord);
  if (retry.failedRecordId === null || retry.candidate === null) return approval(noRecord);
  if (retry.boundRecordId !== null && retry.boundRecordId !== retry.failedRecordId) {
    return approval(
      `The call names record ${retry.boundRecordId}; the failed attempt now is ${retry.failedRecordId}.`,
    );
  }
  if (retry.target !== 'step') return approval(RETRY_TARGETS[retry.target]);
  if (retry.alreadyRetried) {
    return approval('This failed attempt was already repeated automatically once.');
  }
  const verdict = retryableFailure(retry.candidate, {
    latestRecordIdOfStep: retry.latestRecordIdOfStep ?? '',
    automaticRepeats: retry.automaticRepeats,
    ...(retry.cap !== undefined && { cap: retry.cap }),
  });
  if (!verdict.retryable) return approval(RETRY_REFUSALS[verdict.reason]);
  const failure = retry.candidate.failureClass;
  return alone(
    `The step failed on infrastructure (${failure?.source ?? 'unknown'}: ${failure?.detail ?? '-'}); automatic repeat ${String(retry.automaticRepeats + 1)} of this step.`,
  );
}

function resumePolicy({ resume }: PolicyFacts): PolicyVerdict {
  if (resume === undefined) return approval('The Dispatcher could not be asked.');
  if (!resume.owned) {
    return approval("The Dispatcher did not pause it: a person's pause is a person's to resume.");
  }
  if (!resume.clear) return approval(`It cannot resume alone: ${resume.reasons.join('; ')}.`);
  return alone('The Dispatcher paused it, and nothing keeps it paused now.');
}

function startPolicy({ start }: PolicyFacts): PolicyVerdict {
  if (start === undefined) return approval('The Dispatcher could not be asked.');
  if (!start.admitted) {
    return approval(`The Dispatcher would not start it now: ${start.reasons.join('; ')}.`);
  }
  if (!start.actsOn) {
    return approval('The Dispatcher is switched off for the customer.');
  }
  return alone('The Dispatcher admits it now: its turn has come.');
}

// ── automatic repeats (3.2) ─────────────────────────────────────────────────
//
// How `retry_step` counts what it already did, durably: an act alone files its redo under the
// execution id `retry_step:<failed record id>` (`redo_requests.execution_id`), and nothing else
// files one with that prefix — an approved retry runs under its claim's uuid, a person's redo under
// none. So the redo rows say which failed record was repeated automatically, and when; and two
// racing acts alone on one failed record file one redo (`createOnce`).
//
// A record of the step is an automatic repeat when the newest redo filed before it was one of this
// step's automatic repeats. The count is the automatic repeats filed since the step's last record
// that was not one — a person's or an approved redo starts it again from 0. A resume that re-ran
// the step without a redo does not start it again: the count only errs toward asking.

export const AUTO_RETRY_EXECUTION_PREFIX = 'retry_step:';

export function autoRetryExecutionId(failedRecordId: string): string {
  return `${AUTO_RETRY_EXECUTION_PREFIX}${failedRecordId}`;
}

// The failed record an automatic repeat was filed for; null for any other redo.
export function autoRetryRecordOf(executionId: string | null): string | null {
  if (executionId?.startsWith(AUTO_RETRY_EXECUTION_PREFIX) !== true) return null;
  const id = executionId.slice(AUTO_RETRY_EXECUTION_PREFIX.length);
  return id === '' ? null : id;
}

export interface RepeatsInput {
  // The step's records (same activity type and phase), any order.
  stepRecords: readonly { id: string; createdAt: Date }[];
  // The failed record the retry would repeat.
  currentRecordId: string;
  // Every redo request of the change request.
  redos: readonly { executionId: string | null; requestedAt: Date }[];
}

export function automaticRepeatsOf(input: RepeatsInput): {
  automaticRepeats: number;
  alreadyRetried: boolean;
} {
  const stepIds = new Set(input.stepRecords.map((r) => r.id));
  const redos = input.redos.toSorted((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime());
  const autoOf = (redo: (typeof redos)[number]): string | null => {
    const id = autoRetryRecordOf(redo.executionId);
    return id !== null && stepIds.has(id) ? id : null;
  };
  const autos = redos.filter((redo) => autoOf(redo) !== null);
  const alreadyRetried = autos.some((redo) => autoOf(redo) === input.currentRecordId);
  const current = input.stepRecords.find((r) => r.id === input.currentRecordId);
  const upTo = current?.createdAt.getTime() ?? Number.POSITIVE_INFINITY;
  const records = input.stepRecords
    .filter((r) => r.createdAt.getTime() <= upTo)
    .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const automatic = (record: { createdAt: Date }): boolean => {
    const before = redos.filter((redo) => redo.requestedAt.getTime() <= record.createdAt.getTime());
    const newest = before.at(-1);
    return newest !== undefined && autoOf(newest) !== null;
  };
  const boundary = records.findLast((r) => !automatic(r));
  const since = boundary?.createdAt.getTime() ?? Number.NEGATIVE_INFINITY;
  const automaticRepeats = autos.filter((redo) => redo.requestedAt.getTime() > since).length;
  return { automaticRepeats, alreadyRetried };
}
