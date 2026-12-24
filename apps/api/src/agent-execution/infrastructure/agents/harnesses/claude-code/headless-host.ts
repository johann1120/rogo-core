import type { BudgetContinuationStop } from '../../../../core/ports/BudgetContinuations.port.js';
// The headless host (architecture-review Phase 12): obtains a submission by
// running Claude Code once with the contract's tools hosted in-process. It
// has no owner dialogue — a headless run has nobody to ask — so the engine
// never offers `ask_owner` to it.
//
// A run enabled to ask the person (_plans/mvp-rework/05-asking-the-person.md) is offered
// `ask_person` instead (`personAsk: 'end_attempt'`): once it asked, its turn end sends no
// follow-up and the run ends there; the engine is told `asked`, and the step waits for the answer
// in the workflow. A payload accepted in the same run wins: the ask is withdrawn, never shown.
//
// Everything the prose path would have passed to the runner arrives as
// `baseParams`; the host adds the tool hosting and the engine's output-schema
// block on top and changes nothing else.
//
// With a `decisionContext` in `baseParams` the host also asks, shadow, whether
// a turn's final text is a provider or transport error rather than the agent's
// work (jev pilots 6.3, core/decide/agent-loop/provider-error.ts): at a turn
// end without a submit, and once after a run that returned without one. Never
// awaited, and nothing it answers changes a follow-up or the submission.

import type { CompletionHandoff } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import {
  type ProviderErrorCheck,
  providerErrorCheckFor,
} from '../../../../../change-requests/core/decide/agent-loop/provider-error.js';
import {
  ActivityCancelledError,
  LeaseLostInterruptedError,
  WorkerInterruptedError,
} from '../../../../../change-requests/core/domain/cancellation.js';
import { submitEvidenceOf } from '../../../../../change-requests/core/domain/submit-evidence.js';
import { getArtifactPersister } from '../../../../../change-requests/core/ports/ArtifactPersister.port.js';
import {
  BudgetContinuationStateError,
  isBudgetNudge,
} from '../../../../../change-requests/core/structured-contract/budget-continuation-state.js';
import { completionAssessmentRecorder } from '../../../../../change-requests/core/structured-contract/completion/assessment-recorder.js';
import { completionContextOf } from '../../../../../change-requests/core/structured-contract/completion/completion-context.js';
import { completeAcceptedSubmission } from '../../../../../change-requests/core/structured-contract/completion/revalidate-submission.js';
import { recordedGateDefect } from '../../../../../change-requests/core/structured-contract/gate-defect.js';
import {
  type ActivityHost,
  type AsyncCompletionCheck,
  activityCompletionChecks,
  activityIoCompletionChecks,
  CompletionCheckBlockedError,
  type CompletionContext,
  type CompletionFinding,
  CompletionVerifier,
  type CompletionWorkspace,
  createValidationRecordStore,
  type FollowUpBoundKind,
  type ObtainInput,
  type Submission,
  VALIDATION_RECORD_KEY,
  type ValidationRecordStore,
  withClaimExchange,
  withCompletionUnavailable,
  withDroppedFollowUp,
  withReadyQuestions,
} from '../../../../../change-requests/core/structured-contract/index.js';
import { defaultHeadlessRunCaps } from '../../../../../platform/core/domain/settings/headless-limits.js';
import { canonicalJson, sha256 } from '../../../../../shared/core/domain/content-digest.js';
import { failureEvidence } from '../../../../../shared/core/domain/failure-evidence.js';
import type { CapturedTurn, HeadlessRunCaps } from '../../../../core/domain/agent.js';
import {
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  type TurnEndSnapshot,
  withHostStop,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { runPartialOf, withRunPartial } from '../../../../core/ports/run-partial.js';
import { SessionLeaseLostError } from '../../../../core/ports/SessionLease.port.js';
import { type BudgetHostOptions, budgetController } from './budget-continuation.js';
import { aggregateContinuationRuns } from './continuation-accounting.js';

export type HeadlessBaseParams = Omit<
  RunParams,
  | 'sessionTools'
  | 'tools'
  | 'allowedTools'
  | 'disallowedTools'
  | 'onTurnEnd'
  | 'onFollowUpBoundReached'
  | 'maxRejectedSubmits'
  | 'maxFollowUps'
  | 'softMaxTurns'
>;

// The bounds the host sets on every run it makes (step-execution-limits 3.3):
// the change request's frozen `harnesses.headless.*` values, which the caller
// hands in. Not in `HeadlessBaseParams` on purpose — the host owns them.
export type HeadlessHostCaps = Partial<HeadlessRunCaps> &
  Pick<HeadlessRunCaps, 'maxRejectedSubmits' | 'maxFollowUps'>;

// Where a follow-up is reported. `captureContent` is CAPTURE_AGENT_CONTENT:
// the message text is what the model is told, so it is content, not metadata.
export interface HeadlessHostObserver {
  readonly logger: Logger;
  readonly captureContent: boolean;
}

export interface HeadlessHost extends ActivityHost {
  // The authoring run, once it happened — its usage and transcript describe
  // the work. `noRun()` when the engine never asked (already submitted).
  lastRun(): RunResult;
  // Bytes of the output-schema block this host appended to the system prompt,
  // separator included, so `PromptBytes.systemPrompt` plus this is the system
  // prompt the runner was handed. Undefined when the engine never asked.
  outputSchemaBytes(): number | undefined;
}

// `workspace` is what the I/O completion checks read — the run's worktree.
// Absent = the I/O checks are not asked (a pure-check-only run). `caps` are
// the change request's refused-submit and follow-up bounds; absent = the
// registry defaults.
export function createHeadlessHost(
  runner: IHeadlessAgentRunner,
  baseParams: HeadlessBaseParams,
  hostObserver?: HeadlessHostObserver,
  workspace?: CompletionWorkspace,
  caps: HeadlessHostCaps = defaultHeadlessRunCaps(),
  budgetOptions?: BudgetHostOptions,
): HeadlessHost {
  const observer = withAttempt(hostObserver, baseParams.attempt);
  const limits = { ...defaultHeadlessRunCaps(), ...caps };
  let last: RunResult = noRun();
  let schemaBytes: number | undefined;
  const budgets = new WeakMap<object, ReturnType<typeof budgetController>>();
  async function prepareBudget(
    input: ObtainInput,
  ): Promise<ReturnType<typeof budgetController> | undefined> {
    const { spec, session } = input;
    const persisted = session.state.budgetContinuation?.();
    if (persisted === undefined && session.state.submitted() !== undefined) return undefined;
    const existing = budgets.get(session.state);
    if (existing !== undefined) return existing;
    const capability =
      'budgetContinuation' in spec.contract ? spec.contract.budgetContinuation : undefined;
    if (persisted !== undefined && (budgetOptions === undefined || capability === undefined))
      throw new BudgetContinuationStateError(
        'Persisted continuation requires its eligible headless owner and delegate',
      );
    const budget =
      capability === undefined || budgetOptions === undefined
        ? undefined
        : budgetController(
            budgetOptions,
            session.state,
            spec.contract.id,
            (patch) =>
              getArtifactPersister().mergeOutputData(
                budgetOptions.context.owner.activityRecordId,
                patch,
              ),
            limits.softDeadlineMarginMs,
            observer?.captureContent ?? false,
          );
    if (budget !== undefined && budgetOptions !== undefined && capability !== undefined) {
      session.state.configureBudgetContinuation?.(
        budgetOptions.context.owner,
        budgetOptions.deadlineAt,
        (payload) => capability.openPlannedSteps(payload, input.gateContext),
      );
      await budget.initialize();
    }
    if (budget !== undefined) budgets.set(session.state, budget);
    return budget;
  }
  async function prepareDrive(
    input: ObtainInput,
    budget: ReturnType<typeof budgetController> | undefined,
    systemPromptAppend: string,
    onSent: (id: string) => void,
  ) {
    const { spec, session } = input;

    // The run's validation record (in-session-doer-validation 5.6), on its draft: the judge
    // records its rounds there, and this host what it sent and what a bound dropped.
    const validation = validationStoreOf(input);
    // The claim verifier offers the person's ask on a standing refutation only where the run has
    // `ask_person` (verified-review-cycle 3.4).
    const recordId = 'activityRecordId' in input.context ? input.context.activityRecordId : null;
    const ioChecks = activityIoCompletionChecks(spec.contract, {
      recordAssessment: completionAssessmentRecorder({
        state: input.session.state,
        ...(recordId === null
          ? {}
          : {
              persist: (patch: Record<string, unknown>) =>
                getArtifactPersister().mergeOutputData(recordId, patch),
            }),
      }),
      validation,
      canAskPerson: session.personAsk !== undefined,
    });
    const checks = activityCompletionChecks(spec.contract);
    const verifier = new CompletionVerifier({
      role: spec.activityRole,
      activity: { checks, ioChecks },
    });
    const bounds = verifier.followUpBounds(limits, workspace);
    const turnEnds = followUpFor(
      input,
      baseParams.correlationId,
      observer,
      workspace,
      onSent,
      providerErrorCheckFor(baseParams.decisionContext, {
        ...(baseParams.correlationId !== undefined && {
          correlationId: baseParams.correlationId,
        }),
      }),
      { limits, bounds },
      { ioChecks, validation },
      budget,
    );
    const subscription = await subscriptionForDrive(
      input,
      budget,
      budgetOptions,
      baseParams.subscription,
    );
    const intervention = submitAwareIntervention(baseParams.intervention, input);
    // The run's ask of the person, once it asked and delivered nothing (05).
    const latch = session.personAsk;
    // An ask made while a claim dispute held the accepted submission ends the run as an ask too
    // (verified-review-cycle 3.4): the submission is not the run's delivery while it is disputed.
    const askedOnly = (): boolean =>
      latch?.asked() != null &&
      (finalPayload(input) === undefined || latch.overSubmission?.() === true);
    const remaining = budget === undefined ? undefined : budget.deadlineAt() - Date.now();
    const deadlineSignal =
      remaining === undefined ? undefined : AbortSignal.timeout(Math.ceil(remaining));
    const driveSignal = combinedDeadlineSignal(baseParams.signal, deadlineSignal);
    const continuationBrief = budget?.brief();
    const params: RunParams = {
      ...baseParams,
      ...(driveSignal === undefined ? {} : { signal: driveSignal }),
      ...(budget === undefined
        ? {}
        : {
            ...(continuationBrief === undefined ? {} : { continuationBrief }),
            sessionEndReason: () =>
              Promise.resolve(budget.pending() ? ('budget_continuation' as const) : null),
            onFollowUpDisposition: turnEnds.onDisposition,
            softDeadlineAt: budget.deadlineAt() - limits.softDeadlineMarginMs,
          }),
      ...(subscription !== undefined && { subscription }),
      ...(intervention !== undefined && { intervention }),
      systemPromptAppend,
      sessionTools: session.sessionTools,
      submitTool: spec.contract.submitTool,
      maxRejectedSubmits: limits.maxRejectedSubmits,
      tools: session.tools,
      allowedTools: session.allowedTools,
      disallowedTools: session.disallowedTools,
      // A run that asked the person ends at its turn end: nothing follows the ask (05).
      onTurnEnd: (snapshot) =>
        askedOnly() || recordedGateDefect(session.state, spec.contract.submitTool) !== null
          ? Promise.resolve(null)
          : turnEnds.onTurnEnd(snapshot),
      // A run its turn end stopped for making no progress ends `no_progress`, not `end_turn` (1.4):
      // on the runner's end line, the session driver's end and the session row.
      hostStop: () => {
        if (recordedGateDefect(session.state, spec.contract.submitTool) !== null)
          return 'gate_defect';
        return turnEnds.noProgress() === null ? null : 'no_progress';
      },
      // What a spent runner bound drops is recorded where there is something to record it
      // for: a run with I/O checks to ask, or a turn of its own (the ready turn).
      ...((workspace !== undefined ||
        checks.some((check) => check.followUpBound !== undefined)) && {
        onFollowUpBoundReached: (snapshot: TurnEndSnapshot) =>
          askedOnly() ? Promise.resolve() : turnEnds.onBoundReached(snapshot),
      }),
      // The session is kept for the answer (01's anchor end `asked`).
      ...(latch !== undefined && { asked: askedOnly }),
      maxFollowUps: followUpBound([...bounds.values()]),
      ...(baseParams.maxTurns !== undefined && {
        softMaxTurns: Math.floor(baseParams.maxTurns * limits.softTurnCapShare),
      }),
    };
    return { params, turnEnds, deadlineSignal, askedOnly };
  }
  return {
    beforeSubmission: async (input) => {
      await prepareBudget(input);
    },
    completeAcceptedSubmission: (input, accepted) =>
      completeAcceptedSubmission(input, accepted, workspace, {
        persistValidation: (recordId, patch) =>
          getArtifactPersister().mergeOutputData(recordId, patch),
      }),
    async obtainSubmission(input): Promise<Submission> {
      try {
        const { outputSchema } = input;
        const systemPromptAppend =
          baseParams.systemPromptAppend === undefined
            ? outputSchema
            : `${baseParams.systemPromptAppend}\n\n${outputSchema}`;
        // Measured on the string sent, as the difference, so the separator is
        // counted once and in one place.
        schemaBytes =
          Buffer.byteLength(systemPromptAppend, 'utf8') -
          Buffer.byteLength(baseParams.systemPromptAppend ?? '', 'utf8');
        const budget = await prepareBudget(input);
        const runs: RunResult[] = [];
        const recordRun = async (run: RunResult): Promise<RunResult> => {
          const priced =
            budgetOptions !== undefined && budget !== undefined
              ? await budgetOptions.priceSegment(run)
              : run;
          runs.push(priced);
          last = budget === undefined ? priced : (aggregateContinuationRuns(runs) ?? noRun());
          return priced;
        };
        const initialStop = await budget?.continue(null, baseParams.signal);
        if (initialStop != null) return stoppedSubmission(initialStop);
        for (;;) {
          baseParams.signal?.throwIfAborted();
          if (budget !== undefined && budget.deadlineAt() <= Date.now())
            return { payload: undefined, degraded: false, reason: 'budget' };
          const followUpChecks: string[] = [];
          const { params, turnEnds, deadlineSignal, askedOnly } = await prepareDrive(
            input,
            budget,
            systemPromptAppend,
            (id) => followUpChecks.push(id),
          );
          let driveReport: RunResult | null = null;
          const run = await runner.run(params).catch(async (error: unknown) => {
            // What the run did before it died — its turns, usage and model
            // requests — is kept either way, so the record of a failed run is
            // not empty.
            const partial = runPartialOf(error);
            if (partial !== null) driveReport = await recordRun(partial);
            // A check that must not be passed over stopped the run: the step fails, whatever was
            // submitted (obligation-judge-fail-closed 3.4) — with what the run spent on it.
            const blocked = turnEnds.blocked();
            if (blocked !== null) throw withRunPartial(blocked, last);
            // The run was stopped for making no progress (one-citation-reader 1.4): that is how it
            // ends, whatever failed after the stop — the recovery below would deliver the payload
            // the stop discards. `finishDrive` returns it, with what the run spent kept.
            if (turnEnds.noProgress() !== null) return null;
            if (recordedGateDefect(input.session.state, input.spec.contract.submitTool) !== null)
              return null;
            // The run died AFTER the gate accepted its payload — the provider,
            // the transport or the harness failed on a call past the one that
            // mattered. The deliverable exists and passed the gate; the error
            // is the run's, not the result's.
            if (deadlineEndedWithoutSubmit(error, deadlineSignal, baseParams.signal, budget))
              return null;
            if (mustPropagateFailure(error, input, deadlineSignal, baseParams.signal, budget))
              throw withRunPartial(error, last);
            observer?.logger.warn(
              {
                correlationId: baseParams.correlationId,
                ...runOf(input.context),
                // Also on the runner's own `harness.run.error` line, under the same correlation.
                err: error,
              },
              'headless.run.failed_after_submit',
            );
            return null;
          });
          if (run !== null) {
            const stopped = hostStopped(run, params);
            driveReport = await recordRun(
              followUpChecks.length === 0 ? stopped : { ...stopped, followUpChecks },
            );
          }
          const settled = await settleDrive(
            input,
            last,
            run,
            driveReport,
            turnEnds,
            budget,
            deadlineSignal,
            baseParams.signal,
            askedOnly(),
          );
          if (settled !== null) return settled;
        }
      } catch (error) {
        throw withRunPartial(error, last);
      }
    },
    lastRun: () => last,
    outputSchemaBytes: () => schemaBytes,
    // A run enabled to ask ends its attempt on the ask (05).
    personAsk: 'end_attempt',
  };
}

// The runner and host derive their ceilings from the same declared allowances.
export function followUpBound(bounds: readonly (number | null)[]): number {
  if (bounds.includes(null)) return Number.MAX_SAFE_INTEGER;
  return bounds.reduce<number>((sum, bound) => sum + (bound ?? 0), 0);
}

interface HostFollowUpBounds {
  readonly limits: HeadlessRunCaps;
  readonly bounds: ReadonlyMap<string, number | null>;
}

interface RunFollowUps {
  // The run's `onTurnEnd`.
  readonly onTurnEnd: (snapshot: TurnEndSnapshot) => Promise<string | null>;
  // The run's `onFollowUpBoundReached`: what would have been said is recorded as dropped.
  readonly onBoundReached: (snapshot: TurnEndSnapshot) => Promise<void>;
  readonly onDisposition: (
    snapshot: TurnEndSnapshot,
    disposition: 'sent' | 'dropped',
  ) => Promise<void>;
  readonly providerErrors: ProviderErrorCheck | null;
  // The check that stopped the run because it must not be passed over — the claim verifier that
  // could not verify — or null. The host fails the step on it.
  readonly blocked: () => CompletionCheckBlockedError | null;
  // The finding the run stopped on because its accepted payload kept drawing it (no progress), or
  // null. The host returns `no_progress` on it, the accepted payload discarded.
  readonly noProgress: () => NoProgressStop | null;
  readonly handoff: () => CompletionHandoff | null;
}

// The no-progress stop (_plans/one-citation-reader-and-shared-helpers.md 1.4). A turn end is a
// repeat when its accepted payload, the check that found something and what it said are all the
// last one's: the doer resubmitted what it had and was told the same. The second in a row is sent
// with this note in front of the finding; the third stops the run. Only an accepted payload is
// fingerprinted — a refused one is not in the session — so a run that never gets a submit
// accepted keeps the no-submit nudges' way to `no_submit`.
export const IDENTICAL_RESUBMIT_NOTE =
  'This is the same payload, and it gets the same answer — change what the finding names.';
const NO_PROGRESS_NOTE_AT = 2;
const NO_PROGRESS_STOP_AT = 3;

interface NoProgressStop {
  readonly checkId: string;
  // The repeated finding, bounded and scrubbed (`failureEvidence`): what the step failed on.
  readonly evidence: string;
}

// What makes two turn ends the same: the accepted payload's digest, the check id and the
// finding's digest. Undefined for a turn end with no accepted payload.
function fingerprintOf(submitted: unknown, finding: CompletionFinding): string | undefined {
  if (submitted === undefined) return undefined;
  const handoff = finding.handoff ?? finding.handoffOnRepeat;
  return [
    sha256(canonicalJson(submitted)),
    finding.checkId,
    sha256(finding.message),
    ...(handoff === undefined ? [] : [handoff.assessment.inputDigest]),
  ].join(':');
}

// The run's `onTurnEnd`: the completion checks — base → role → activity —
// judged on what the run has captured so far plus the draft's own record, and
// the first finding's message as the next prompt. The runner never sees a
// check; the checks never see the runner.
//
// Each check counts its own sent findings. A finding past that check's declared allowance is
// logged and recorded as dropped. The runner's aggregate ceiling sums the same allowances;
// unbounded declarations keep their existing deadline-only bound. At the runner ceiling only
// pure, unbounded and `askedAtBound` checks run, so recording a drop cannot start another
// repository command.
function followUpFor(
  input: ObtainInput,
  correlationId: string | undefined,
  observer: HeadlessHostObserver | undefined,
  workspace: CompletionWorkspace | undefined,
  onSent: (checkId: string) => void,
  providerErrors: ProviderErrorCheck | null,
  bounds: HostFollowUpBounds,
  run: { ioChecks: readonly AsyncCompletionCheck[]; validation: ValidationRecordStore },
  budget?: ReturnType<typeof budgetController>,
): RunFollowUps {
  const { spec, context, session } = input;
  const { contract } = spec;
  const checks = activityCompletionChecks(contract);
  const layers = (ioChecks: readonly AsyncCompletionCheck[]) => ({
    role: spec.activityRole,
    activity: {
      ...(checks.length > 0 && { checks }),
      ...(ioChecks.length > 0 && { ioChecks }),
    },
  });
  const verifier = new CompletionVerifier(layers(run.ioChecks));
  // At the runner's ceiling: the unbounded I/O checks, and those that ask to be asked there (the
  // claim verifier still verifies the last accepted submit — no silent skip).
  const atBound = new CompletionVerifier(
    layers(
      run.ioChecks.filter(
        (check) => check.askedAtBound === true || check.followUpBound?.(bounds.limits) === null,
      ),
    ),
  );
  const { validation } = run;
  const pendingNudges = new Map<string, { id: string; segment: number }>();

  let sent = 0;
  // Every check id this run was sent, in order — what a once-per-run check reads.
  const sentIds: string[] = [];
  // Independent per-check end-of-turn counts.
  const sentByCheck = new Map<string, number>();
  let blocked: CompletionCheckBlockedError | null = null;
  // The finding the run was stopped on for making no progress (1.4), once it was.
  let noProgress: NoProgressStop | null = null;
  let handoff: CompletionHandoff | null = null;
  let pendingHandoff: CompletionFinding | null = null;
  // The last finding sent on an accepted payload, and how many turn ends in a row drew it.
  let streak: { readonly fingerprint: string; readonly count: number } | null = null;
  // How many turn ends in a row, this one included, drew this finding on this accepted payload;
  // 0 when nothing is accepted, which breaks the row.
  const repeatOf = (finding: CompletionFinding): number => {
    const fingerprint = fingerprintOf(session.state.submitted(), finding);
    if (fingerprint === undefined) {
      streak = null;
      return 0;
    }
    const count = streak?.fingerprint === fingerprint ? streak.count + 1 : 1;
    streak = { fingerprint, count };
    return count;
  };
  const stopOn = (
    finding: CompletionFinding,
    trigger: TurnEndSnapshot['trigger'],
  ): NoProgressStop => {
    const evidence = failureEvidence(finding.message) ?? finding.message;
    observer?.logger.warn(
      {
        correlationId,
        ...runOf(context),
        checkId: finding.checkId,
        trigger,
        repeats: NO_PROGRESS_STOP_AT,
        // Failure evidence is kept whatever content capture says (run-logging's contract).
        evidence,
      },
      'completion.follow_up.no_progress',
    );
    return { checkId: finding.checkId, evidence };
  };
  // The verifier's finding, or null with `blocked` set when a check must not be passed over.
  const findingOf = async (
    asked: CompletionVerifier,
    snapshot: TurnEndSnapshot,
  ): Promise<CompletionFinding | null> => {
    try {
      return await asked.finding(contextOf(snapshot), workspace, onUnavailable);
    } catch (error) {
      if (!(error instanceof CompletionCheckBlockedError)) throw error;
      blocked = error;
      observer?.logger.error(
        { correlationId, ...runOf(context), err: error },
        'completion.check.blocked',
      );
      return null;
    }
  };
  const contextOf = (snapshot: TurnEndSnapshot): CompletionContext =>
    completionContextFor(input, bounds.limits, snapshot, sentIds);
  const onUnavailable = async ({
    checkId,
    reason,
  }: {
    checkId: string;
    reason: string;
  }): Promise<void> => {
    await validation.update((record) =>
      withCompletionUnavailable(record, {
        checkId,
        reason,
        disposition: 'execution_unavailable',
        trigger: 'end_turn',
        at: new Date().toISOString(),
      }),
    );
    observer?.logger.warn(
      { correlationId, ...runOf(context), checkId, reason },
      'completion.check.unavailable',
    );
  };
  const dropped = async (
    finding: CompletionFinding,
    trigger: TurnEndSnapshot['trigger'],
    bound: FollowUpBoundKind,
  ): Promise<void> => {
    observer?.logger.warn(
      {
        correlationId,
        ...runOf(context),
        checkId: finding.checkId,
        trigger,
        bound,
        ...(observer.captureContent && { message: finding.message }),
      },
      'completion.follow_up.dropped',
    );
    const at = new Date().toISOString();
    await validation.update((record) => {
      const next = withDroppedFollowUp(record, { checkId: finding.checkId, bound, trigger, at });
      // The claim verifier's refutations it carried were never told (verified-review-cycle 3.4).
      return finding.claimRound === undefined
        ? next
        : withClaimExchange(next, finding.claimRound, 'dropped');
    });
  };
  const recordSent = async (finding: CompletionFinding): Promise<void> => {
    const { issued, claimRound, sent: onSentRecord } = finding;
    if (issued === undefined && claimRound === undefined && onSentRecord === undefined) return;
    const at = new Date().toISOString();
    await validation.update((record) => {
      const asked = issued === undefined ? record : withReadyQuestions(record, issued, at);
      const told = claimRound === undefined ? asked : withClaimExchange(asked, claimRound, 'sent');
      return onSentRecord === undefined ? told : onSentRecord(told, at);
    });
  };
  const allowanceReached = (checkId: string): boolean => {
    const bound = bounds.bounds.get(checkId) ?? null;
    return bound !== null && (sentByCheck.get(checkId) ?? 0) >= bound;
  };
  const retainHandoff = (
    finding: CompletionFinding,
    repeat: number,
    exhausted: boolean,
  ): boolean => {
    const owned =
      finding.handoff ??
      (exhausted || repeat >= NO_PROGRESS_NOTE_AT ? finding.handoffOnRepeat : undefined);
    if (owned === undefined || session.state.submitted() === undefined) return false;
    handoff = owned;
    observer?.logger.info(
      {
        correlationId,
        ...runOf(context),
        checkId: finding.checkId,
        reasonIds: owned.assessment.unresolved.map((action) => action.reasonId),
      },
      'completion.handoff',
    );
    return true;
  };
  // True when the finding is past its check's end-of-turn allowance: it is recorded dropped.
  const droppedAtBound = async (
    finding: CompletionFinding,
    trigger: TurnEndSnapshot['trigger'],
  ): Promise<boolean> => {
    if (trigger !== 'end_turn') return false;
    if (!allowanceReached(finding.checkId)) return false;
    await dropped(finding, trigger, 'host');
    return true;
  };
  // The finding as the next prompt: counted against its check and the run, recorded and logged.
  // The second identical one in a row is told it is a repeat, once, before the finding itself
  // (1.4). Null when a budget nudge has no segment to go in.
  const sendFollowUp = async (
    finding: CompletionFinding,
    snapshot: TurnEndSnapshot,
    identicalResubmit: boolean,
  ): Promise<string | null> => {
    if (snapshot.trigger === 'end_turn') {
      sentByCheck.set(finding.checkId, (sentByCheck.get(finding.checkId) ?? 0) + 1);
    }
    sent += 1;
    if (budget !== undefined && isBudgetNudge(finding.checkId)) {
      const segment = await budget.nudge(finding.checkId);
      if (segment === null) return null;
      pendingNudges.set(nudgeKey(snapshot), { id: finding.checkId, segment });
    } else {
      sentIds.push(finding.checkId);
      onSent(finding.checkId);
    }
    await recordSent(finding);
    const message = identicalResubmit
      ? `${IDENTICAL_RESUBMIT_NOTE}\n\n${finding.message}`
      : finding.message;
    observer?.logger.info(
      {
        correlationId,
        ...runOf(context),
        checkId: finding.checkId,
        trigger: snapshot.trigger,
        followUp: sent,
        ...(identicalResubmit && { identicalResubmit }),
        ...(observer.captureContent && { message }),
      },
      'completion.follow_up',
    );
    return message;
  };
  return {
    providerErrors,
    onDisposition: async (snapshot, disposition) => {
      const nudge = pendingNudges.get(nudgeKey(snapshot));
      if (nudge === undefined || budget === undefined || !isBudgetNudge(nudge.id)) return;
      const { id, segment } = nudge;
      await budget.disposition(segment, id, disposition);
      pendingNudges.delete(nudgeKey(snapshot));
      if (disposition === 'sent') {
        sentIds.push(id);
        onSent(id);
      }
    },
    onTurnEnd: async (snapshot) => {
      if (budget?.pending() === true) return null;
      // Shadow, never awaited: is this turn's text a provider error? The
      // checks below run as they did, whatever it answers.
      if (
        providerErrors !== null &&
        snapshot.trigger === 'end_turn' &&
        session.state.submitted() === undefined
      ) {
        providerErrors.turnEnded(endedTurnOf(snapshot.turns, snapshot.finalText));
      }
      if (blocked !== null || noProgress !== null || handoff !== null) return null;
      const finding = await findingOf(verifier, snapshot);
      if (finding === null) {
        streak = null;
        pendingHandoff = null;
        return null;
      }
      const repeat = repeatOf(finding);
      pendingHandoff = finding.handoffOnRepeat === undefined ? null : finding;
      if (retainHandoff(finding, repeat, allowanceReached(finding.checkId))) return null;
      if (await droppedAtBound(finding, snapshot.trigger)) return null;
      // The same accepted payload drew the same finding a third time in a row: the run is
      // stopped, ahead of delivering that payload (1.4). Only a finding that would be sent counts.
      if (repeat >= NO_PROGRESS_STOP_AT) {
        noProgress = stopOn(finding, snapshot.trigger);
        return null;
      }
      return await sendFollowUp(finding, snapshot, repeat === NO_PROGRESS_NOTE_AT);
    },
    onBoundReached: async (snapshot) => {
      if (blocked !== null || noProgress !== null || handoff !== null || budget?.pending() === true)
        return;
      if (pendingHandoff !== null && retainHandoff(pendingHandoff, 0, true)) return;
      const finding = await findingOf(atBound, snapshot);
      if (finding !== null && retainHandoff(finding, 0, true)) return;
      if (finding !== null) await dropped(finding, snapshot.trigger, 'runner');
    },
    blocked: () => blocked,
    noProgress: () => noProgress,
    handoff: () => handoff,
  };
}

// The run's validation record, kept on its draft: in the session's state, and written onto the
// activity record's draft as it changes. A feature's run has no activity record: in memory only.
function validationStoreOf(input: ObtainInput): ValidationRecordStore {
  const recordId = 'activityRecordId' in input.context ? input.context.activityRecordId : null;
  return createValidationRecordStore({
    activityRecordId: recordId,
    state: input.session.state,
    ...(recordId !== null && {
      persist: (patch: Record<string, unknown>) =>
        getArtifactPersister().mergeOutputData(recordId, patch),
    }),
    // A failed persist is logged once, by the store itself (`validation_record.persist_failed`,
    // run-logging 6.4): the host adds no line of its own.
  });
}

// A turn end as the provider-error check reads it: the prompt's number (one
// captured turn per prompt), its final text and its tool calls.
function endedTurnOf(
  turns: readonly CapturedTurn[],
  finalText: string,
): { turn: number; finalText: string; toolCalls: number } {
  return { turn: turns.length, finalText, toolCalls: turns.at(-1)?.toolCalls.length ?? 0 };
}

// A writing run that fails over to another subscription link starts again
// from the worktree AND the draft the attempt found (subscription-fallback D6,
// Q10): the executor puts the files back; this puts back the draft — persisted
// and in the session the next link's tools read — so the two agree. The draft
// as hydrated when the attempt began is the one kept.
function withDraftRestore(
  subscription: HeadlessBaseParams['subscription'],
  input: ObtainInput,
): HeadlessBaseParams['subscription'] {
  const restoreFiles = subscription?.restoreWorkspace;
  // A feature's run has no activity record and is never restored.
  const recordId = 'activityRecordId' in input.context ? input.context.activityRecordId : null;
  if (subscription === undefined || restoreFiles === undefined || recordId === null) {
    return subscription;
  }
  const draftAtStart = input.session.state.draftPatch();
  return {
    ...subscription,
    restoreWorkspace: async () => {
      await restoreFiles();
      // The validation record is not rolled back with it (in-session-doer-validation 5.6): the
      // judge rounds the failed attempt paid for stay on the record, as they happened. Their work
      // digests name the attempt's answers, so none is trusted for the next link's unless it
      // gives the very same answer.
      const kept = input.session.state.validationRecord?.();
      const restored =
        kept === undefined ? draftAtStart : { ...draftAtStart, [VALIDATION_RECORD_KEY]: kept };
      await getArtifactPersister().mergeOutputData(recordId, restored);
      input.session.state.hydrate(restored);
    },
  };
}

// A person stepping in (04-join-any-session, "Stopping a running run"): the runner is handed the
// step-in wrapped so that `shouldStop()` is the raw step-in AND no submit accepted yet — asked at
// the boundary, in this process, not when the step-in fires. A submit is accepted inside its tool
// call, before its result, so a run that delivered is never stopped: the ready turn and the judge
// run, and the step delivers (its step-in is `too_late`). Nothing is ever delivered unjudged, and
// the engine never re-runs a submitted step.
function submitAwareIntervention(
  raw: RunParams['intervention'],
  input: ObtainInput,
): RunParams['intervention'] {
  if (raw === undefined) return undefined;
  return {
    shouldStop: () => raw.shouldStop() && finalPayload(input) === undefined,
    onStepIn: (listener) => {
      raw.onStepIn(listener);
    },
    takeNote: () => raw.takeNote(),
    onNote: (listener) => {
      raw.onNote(listener);
    },
  };
}

// The run as the host records it: a runner that does not read `hostStop` (a replayed cassette, a
// fake) still has the host's own stop on its result, so the session row says `no_progress` too.
// The same object when nothing changes.
function hostStopped(run: RunResult, params: RunParams): RunResult {
  const stopReason = withHostStop(run.stopReason, params);
  return stopReason === run.stopReason ? run : { ...run, stopReason };
}

// Which ceiling the engine is told about — or that a person stepped in. Anything else means the
// model simply stopped without delivering. Typed as the engine's reasons a runner can report;
// `no_progress` among them is never read here: `finishDrive` returns it from the host's own latch,
// ahead of any payload. `asked` comes from the run's ask.
function stopReasonOf(
  stopReason: RunResult['stopReason'],
): Extract<NonNullable<Submission['reason']>, RunResult['stopReason'] | 'no_submit'> {
  if (
    stopReason === 'max_turns' ||
    stopReason === 'budget' ||
    stopReason === 'rejected_submits' ||
    stopReason === 'gate_defect' ||
    stopReason === 'stepped_in'
  ) {
    return stopReason;
  }
  return 'no_submit';
}

// The run result of a run that did not happen: nothing was spent and nothing
// was said. `sessionInfo` reads usage from it — zero, honestly.
export function noRun(): RunResult {
  return {
    finalText: '',
    sessionId: '',
    model: '',
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    totalCostUsd: 0,
    numTurns: 0,
    durationMs: 0,
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
  };
}

function completionContextFor(
  input: ObtainInput,
  limits: HeadlessRunCaps,
  snapshot: TurnEndSnapshot,
  sentIds: readonly string[],
): CompletionContext {
  return completionContextOf(input, {
    trigger: snapshot.trigger,
    limits,
    submits: submitEvidenceOf(snapshot.turns, input.spec.contract.submitTool),
    finalText: snapshot.finalText,
    followUpsSent: sentIds,
  });
}

function finalPayload(input: ObtainInput): unknown {
  const state = input.session.state;
  return state.budgetContinuation?.() === undefined
    ? state.submitted()
    : state.finalDeliverable?.();
}

async function finishDrive(
  input: ObtainInput,
  last: RunResult,
  run: RunResult | null,
  turnEnds: RunFollowUps,
  budgetUsed: boolean,
  deadlineSignal: AbortSignal | undefined,
): Promise<Submission> {
  const defect = recordedGateDefect(input.session.state, input.spec.contract.submitTool);
  if (defect !== null)
    return {
      payload: undefined,
      degraded: false,
      reason: 'gate_defect',
      diagnostics: `${defect.code} repeatedly refused unchanged carried ${defect.field} item ${defect.id}`,
      submits: submitEvidenceOf(last.turns, input.spec.contract.submitTool),
      followUps: last.followUps ?? 0,
    };
  // The run made no progress (1.4): checked before every payload branch — the delivery below and
  // the post-submit recovery (`run === null`) — so the accepted payload is discarded, not delivered.
  const handoff = turnEnds.handoff();
  const stalled = turnEnds.noProgress();
  if (stalled !== null) return await noProgressSubmission(input, last, stalled);
  if (run === null)
    return {
      payload: finalPayload(input),
      degraded: false,
      ...(deadlineSignal?.aborted === true ? { reason: 'budget' as const } : {}),
      followUps: budgetUsed ? (last.followUps ?? 0) : 0,
      ...(handoff !== null && { completionHandoff: handoff }),
    };
  // A check that must not be passed over could not settle (the claim verifier that could not
  // verify): nothing is delivered unverified, an accepted submit included. The run finished, so what it spent goes with the failure (01-session-resume, Decision 4).
  const blocked = turnEnds.blocked();
  if (blocked !== null) throw withRunPartial(blocked, last);
  // What the submits DID, derived from the run's own captured tool calls.
  // The engine cannot see them, and without this its failure message says
  // "before calling <submitTool>" for a run that called it and was refused
  // every time — the sentence that cost an hour on 2026-09-21.
  const submits = submitEvidenceOf(last.turns, input.spec.contract.submitTool);
  const payload = finalPayload(input);
  const followUps = last.followUps ?? 0;
  // An ask made while a claim dispute held the submission (verified-review-cycle 3.4) is the run's
  // end, not a withdrawn ask: the submission waits in the draft for the person's answer.
  const heldAsk = input.session.personAsk?.overSubmission?.() === true;
  if (payload !== undefined && !heldAsk) {
    // Delivered after all: the ask is never shown (05).
    if (input.session.personAsk?.asked() != null) await input.session.personAsk.withdraw();
    return {
      payload,
      degraded: false,
      submits,
      followUps,
      ...(handoff !== null && { completionHandoff: handoff }),
    };
  }
  const askId = input.session.personAsk?.asked() ?? null;
  if (askId !== null) {
    return {
      payload: undefined,
      degraded: false,
      reason: 'asked',
      asked: { askId },
      diagnostics: last.finalText,
      submits,
      followUps,
    };
  }
  // Shadow: the run's last turn, unless a turn end asked about it already.
  turnEnds.providerErrors?.runEnded(endedTurnOf(last.turns, last.finalText), last.stopReason);
  return {
    payload: undefined,
    degraded: false,
    reason: stopReasonOf(last.stopReason),
    diagnostics: last.finalText,
    submits,
    followUps,
  };
}

// A run stopped for making no progress delivers nothing, an accepted payload included: the step
// fails on `no_progress` through the engine's ceiling path, with the repeated finding as its
// evidence. An ask the run opened is never shown.
async function noProgressSubmission(
  input: ObtainInput,
  last: RunResult,
  stalled: NoProgressStop,
): Promise<Submission> {
  if (input.session.personAsk?.asked() != null) await input.session.personAsk.withdraw();
  return {
    payload: undefined,
    degraded: false,
    reason: 'no_progress',
    diagnostics: stalled.evidence,
    submits: submitEvidenceOf(last.turns, input.spec.contract.submitTool),
    followUps: last.followUps ?? 0,
  };
}

async function subscriptionForDrive(
  input: ObtainInput,
  budget: ReturnType<typeof budgetController> | undefined,
  options: BudgetHostOptions | undefined,
  subscription: HeadlessBaseParams['subscription'],
): Promise<HeadlessBaseParams['subscription']> {
  if (budget === undefined) return withDraftRestore(subscription, input);
  const baseline = await budget.baseline();
  const rehydrate = async (): Promise<void> => {
    if (options === undefined)
      throw new BudgetContinuationStateError('Continuation host options are unavailable');
    const restored = await getArtifactPersister().readOutputData(
      options.context.owner.activityRecordId,
    );
    if (restored === null)
      throw new BudgetContinuationStateError('Continuation restored draft is unavailable');
    input.session.state.hydrate(restored);
  };
  if (baseline !== undefined) await rehydrate();
  if (subscription === undefined) return undefined;
  return {
    ...subscription,
    deadlineAt: budget.deadlineAt(),
    acceptedSubmission: () => budget.accepted(),
    ...(baseline === undefined
      ? {}
      : {
          restoreWorkspace: async () => {
            if (budget.accepted())
              throw new BudgetContinuationStateError(
                'An accepted submission cannot be rolled back by fallback',
              );
            await baseline.restoreWorkspace();
            await rehydrate();
          },
        }),
  };
}
function combinedDeadlineSignal(
  signal: AbortSignal | undefined,
  deadline: AbortSignal | undefined,
): AbortSignal | undefined {
  if (deadline === undefined) return signal;
  return signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
}
function interruptedFailure(error: unknown): boolean {
  return (
    error instanceof LeaseLostInterruptedError ||
    error instanceof SessionLeaseLostError ||
    error instanceof WorkerInterruptedError
  );
}
function deadlineEndedWithoutSubmit(
  error: unknown,
  deadline: AbortSignal | undefined,
  signal: AbortSignal | undefined,
  budget: ReturnType<typeof budgetController> | undefined,
): boolean {
  return (
    deadline?.aborted === true &&
    signal?.aborted !== true &&
    budget !== undefined &&
    !budget.accepted() &&
    !interruptedFailure(error)
  );
}
function mustPropagateFailure(
  error: unknown,
  input: ObtainInput,
  deadline: AbortSignal | undefined,
  signal: AbortSignal | undefined,
  budget: ReturnType<typeof budgetController> | undefined,
): boolean {
  if (signal?.aborted === true || interruptedFailure(error)) return true;
  if (error instanceof ActivityCancelledError && deadline?.aborted !== true) return true;
  return budget === undefined ? input.session.state.submitted() === undefined : !budget.accepted();
}

function nudgeKey(snapshot: TurnEndSnapshot): string {
  return `${snapshot.trigger}:${String(snapshot.turns.length)}`;
}

function continuationForRun(
  budget: ReturnType<typeof budgetController> | undefined,
  asked: boolean,
  run: RunResult | null,
): ReturnType<typeof budgetController> | undefined {
  return budget?.pending() === true && !asked && run?.stopReason !== 'stepped_in'
    ? budget
    : undefined;
}

// Every line the host logs names the activity's Temporal attempt, when the run serves one (4.3).
function withAttempt(
  observer: HeadlessHostObserver | undefined,
  attempt: number | undefined,
): HeadlessHostObserver | undefined {
  if (observer === undefined || attempt === undefined) return observer;
  return { ...observer, logger: observer.logger.child({ attempt }) };
}

// What the host's lines say about the run they are about (failure-logging-and-diagnosis 4.3): its
// activity, and the activity record and change request a CR's run works. The attempt is bound
// on the observer's logger (`withAttempt`).
function runOf(context: ObtainInput['context']): Record<string, unknown> {
  return {
    activityType: context.activityType,
    ...('activityRecordId' in context && { activityRecordId: context.activityRecordId }),
    ...('changeRequestId' in context && { changeRequestId: context.changeRequestId }),
  };
}

function stoppedSubmission(stop: BudgetContinuationStop): Submission {
  return {
    payload: undefined,
    degraded: false,
    reason: 'budget',
    budgetContinuationStop: stop,
    diagnostics: `Continuation ${stop.kind}: the accepted partial is retained and was not delivered.`,
  };
}
async function settleDrive(
  input: ObtainInput,
  last: RunResult,
  run: RunResult | null,
  report: RunResult | null,
  turnEnds: RunFollowUps,
  budget: ReturnType<typeof budgetController> | undefined,
  deadline: AbortSignal | undefined,
  signal: AbortSignal | undefined,
  asked: boolean,
): Promise<Submission | null> {
  // A run stopped for making no progress is finished: no continuation follows it.
  const continuing =
    turnEnds.noProgress() === null ? continuationForRun(budget, asked, run) : undefined;
  if (continuing === undefined)
    return await finishDrive(input, last, run, turnEnds, budget !== undefined, deadline);
  const stop = await continuing.continue(report, signal);
  return stop === null ? null : stoppedSubmission(stop);
}
