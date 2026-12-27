// Completion checks (headless-completion-checks Phase 1) — what decides whether
// a headless run is FINISHED when the model ends its turn.
//
// A *gate* judges a payload the model sent; a *completion check* judges whether
// the run is finished. A rule belongs in exactly one of them. The gate reaches
// the model on every submit; a completion check reaches it only when the model
// stops, as the next prompt on the same session — so a run that did the work
// and fumbled the ending costs one more response, not a full rerun (prod
// 2026-09-23: `design_review_l2` made 38 tool calls, wrote "Submitting the L2
// review." and ended its turn without the call).
//
// Checks are pure and synchronous, like `gate()`: every fact they read is
// assembled by the host before they run. A check that needs I/O (the worktree,
// a command) is the separate `AsyncCompletionCheck` below — kept apart so a
// pure check never becomes async by accident.
//
// Three layers, composed by `CompletionVerifier` in this order: base (every
// activity, `base-checks.ts`) → role (every activity of one role,
// `role-checks.ts`) → activity (`StructuredContract.completionChecks`).

import type {
  Claim,
  CompletionAssessment,
  CompletionDeclaration,
  CompletionHandoff,
  ObligationLevel,
  SubmitRejection,
  UpstreamRef,
  ValidationRecord,
} from '@rogo/api-schemas';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import type {
  ClaimVerifierRequest,
  ClaimVerifierResult,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { defaultHeadlessRunCaps } from '../../../../platform/core/domain/settings/headless-limits.js';
import type { BrowserReport } from '../../domain/browser-verification.js';
import type { SubmitEvidence } from '../../domain/submit-evidence.js';
import type { VerificationResult } from '../../ports/VerificationRunner.port.js';
import type { ClaimFacts } from '../claim-facts.js';
import type { ValidationRecordStore } from '../validation-record.js';
import type { WorktreeFileRead, WorktreeReadLimits } from '../worktree-read.js';

// When a check is asked. `end_turn`: the model ended its turn. `deadline`: the
// attempt is close to its timeout while the model is still working — the turn
// is stopped and the finding sent on the same session, because a run killed at
// the timeout delivers nothing (prod CR-1: two `plan_review_l2` runs cancelled
// at 30 minutes, no turn ever ended, so no end-of-turn check ever ran).
// `turn_budget`: the same, when the run has spent most of its tool calls (prod
// CR-1: `solution_architect` hit `maxTurns` before it ever submitted).
export type CompletionTrigger = 'end_turn' | 'deadline' | 'turn_budget';

// Absent `triggers` on a check.
export const DEFAULT_TRIGGERS: readonly CompletionTrigger[] = ['end_turn'];

// What a check may read — assembled by the host, read-only, no I/O handles.
export interface CompletionLimitsContext {
  readonly limits?: HeadlessRunCaps;
}

export interface CompletionContext<TPayload = unknown, TGateCtx = unknown>
  extends CompletionLimitsContext {
  readonly trigger: CompletionTrigger;
  readonly activityType: string;
  // The deliverable call by its WIRE name (`mcp__<server>__<tool>`) — what a
  // check's message tells the model to call, so it names the tool the model's
  // tool list shows.
  readonly submitTool: string;
  // The accepted submission, if any (`session.state.submitted()`).
  readonly submitted: TPayload | undefined;
  // Every denied submit the contract's own gate recorded, in order.
  readonly rejections: readonly SubmitRejection[];
  // What the run's captured tool calls say about its submits — host-layer
  // refusals included, and the last refusal's text when it survived capture.
  readonly submits: SubmitEvidence;
  // The text of the prompt that just ended — never an earlier prompt's.
  readonly finalText: string;
  readonly gateContext: TGateCtx;
  // The checks whose findings this run was already sent as a follow-up, by check id, in order
  // (the host's own record). What lets a check fire once per run — the "ready for review?" turn
  // (design-review-convergence 8.8) — while every check stays stateless.
  readonly followUpsSent: readonly string[];
  // What the run was told beside its prompt: the step's workflow-told parameters (the gate's
  // assurance level, its skipped lenses) and the prior outputs it was handed — what a check that
  // says what comes NEXT reads (who reviews this round).
  readonly run: CompletionRun;
  readonly validation?: ValidationRecord;
}

export interface CompletionRun {
  readonly deliveryDigests?: import('@rogo/api-schemas').CompletionBinding['deliveryDigests'];
  readonly activityRecordId?: string;
  readonly changeRequestId?: string;
  readonly phaseId?: string | null;
  readonly generation?: number;
  readonly completionPolicy?: CompletionDeclaration;
  readonly upstream?: readonly UpstreamRef[];
  readonly reviewed?: UpstreamRef;
  readonly definition?: import('../../domain/definition-snapshot.js').DefinitionSnapshot | null;
  readonly stepKey?: string;
  // Whether a question the run asks the person now would be taken: its seat has `ask_person` and
  // the step's asks are not spent. Absent: it cannot ask.
  readonly canAskPerson?: boolean;
  readonly stepParameters: Readonly<Record<string, unknown>>;
  readonly priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
}

export interface CompletionFinding {
  // Which check found it: `submit-called`, `design-review.blocking-rows`.
  readonly checkId: string;
  // What the model is told, imperative and self-contained: it is the whole of
  // the next prompt.
  readonly message: string;
  // A policy-owned handoff retains the accepted report and stops this attempt.
  readonly assessment?: CompletionAssessment;
  readonly handoff?: CompletionHandoff;
  // Diagnosis may run once; unchanged bound evidence uses the host's existing repeat tracker.
  readonly handoffOnRepeat?: CompletionHandoff;
  // What the host records once the finding is SENT (in-session-doer-validation 5.6) — never part
  // of the prompt. `issued`: the questions a ready-for-review turn asks, by ref.
  readonly issued?: readonly IssuedQuestion[];
  // The claim verifier's round whose verdicts this finding tells the doer (verified-review-cycle
  // 3.4): sent, that round's verdicts are marked told (`withClaimExchange`); dropped at a bound,
  // marked dropped.
  readonly claimRound?: number;
  readonly sent?: (record: ValidationRecord, at: string) => ValidationRecord;
}

// One question a ready-for-review turn asked: the ref `readyCheck` answers it by, and — for a
// question about an obligation — the obligation and its level.
export interface IssuedQuestion {
  readonly ref: string;
  readonly obligationId?: string;
  readonly level?: ObligationLevel;
  readonly subject?: string;
}

// One check = one rule. Checks are independent: none reads another's result,
// and none depends on the order it runs in.
export interface CompletionCheck<TPayload = unknown, TGateCtx = unknown> {
  readonly id: string;
  // Each check owns its allowance. Null is unbounded: no check declares it any more, and the host
  // still honours it.
  readonly followUpBound?: (limits: HeadlessRunCaps) => number | null;
  // When it is asked. Absent = at the end of a turn only.
  readonly triggers?: readonly CompletionTrigger[];
  check(ctx: CompletionContext<TPayload, TGateCtx>): CompletionFinding | null;
}

// What an I/O check may do, and nothing more — the host builds it for the
// run's worktree. Narrow on purpose (I): a check that needs another kind of I/O
// adds a method here, it never receives a shell.
export interface CompletionWorkspace {
  // The target repo's own checks (lint / typecheck / test), exactly as
  // `local_verification` runs them, each command bounded by `timeoutMs`.
  // `signal`: the check's own abort (the verifier's bound), joined with the step's cancellation.
  verification(timeoutMs: number, signal?: AbortSignal): Promise<VerificationResult>;
  // The budget `verification` with this per-command bound would run under: each command's own
  // limit, the install's, a margin (`verificationBudgetMs`) — prepared once, and the same number
  // the start check reads. Null: it cannot be told (no fingerprint inputs). Absent: none.
  verificationBudget?(timeoutMs: number): Promise<number | null>;
  // Whether a quick-check run kept on this very tree covers the repository checks now
  // (developer-loop-speed-and-judge-convergence 2.3, 2.5): `verification` would then run nothing
  // and answer with that run (`VerificationResult.reused`). Runs nothing. Absent: never.
  checksReused?(): Promise<boolean>;
  // The run's worktree files, read as the submit gate reads them (`worktree-read.ts`: contained,
  // capped per file and per call; what fails is `content: null`). What a claim's verification
  // reads, and the work a document script's result is bound to. `limits`: the caps, when not the
  // submit gate's per-submit ones. Absent: nothing is read.
  readFiles?(relPaths: readonly string[], limits?: WorktreeReadLimits): Promise<WorktreeFileRead[]>;
  // The work's files as the run has left it so far (`worktree-read.ts` `listWorkFiles`: the
  // repo's trackable files, `.gitignore` honoured) — where a bare test name is searched
  // (one-citation-reader-and-shared-helpers 4.3). Null: it could not be taken. Absent: nothing is
  // listed, and a bare test name is not checked.
  listWorkFiles?(): Promise<ReadonlySet<string> | null>;
  // One allowlisted script of the repository's `settings.verification.scripts`, by its key
  // (in-session-doer-validation 3.2) — a document's `check: allowlisted_script`. Its command runs
  // in the run's worktree as `local_verification` runs a command (the repository's env file, its
  // install rule), under the write guard a reviewer's `run_check` uses (what the command writes
  // is put back), bounded by the script's own time limit. Throws when it cannot run at all — too
  // little of the attempt left, an install the environment broke. Absent: no script is run.
  runScript?(key: string): Promise<ScriptRun>;
  // The reading claim verifier (verified-review-cycle 3.2): one batch of claims per call, read in
  // the run's worktree (a look-only copy of it where the verifier's harness needs one). The
  // workspace fills in where it reads, the scope and the step's cancellation joined with
  // `request.signal`. Never throws for the verifier's own failures — they are its result. Absent:
  // no verifier is offered here, and `claimVerification` says why.
  verifyClaims?(request: WorkspaceClaimVerifyRequest): Promise<ClaimVerifierResult>;
  // Why a workspace offers no `verifyClaims` on purpose: a panel member's run, whose delivery is
  // not the one the pipeline reads — the consolidator's is verified. Absent with no `verifyClaims`:
  // none is wired, and a claim that needs reading cannot be verified — the check fails the step.
  claimVerification?: 'panel_member';
  // The facts a submission's claims are checked on (verified-review-cycle 2.2, `claim-facts.ts`),
  // resolved in the run's worktree exactly as the submit gate resolves them — for a check whose
  // gate context is the run's base one, which carries none. Absent: the claims are checked on
  // their files alone.
  resolveClaimFacts?(claims: readonly Claim[]): Promise<ClaimFacts>;
  workTree?(): Promise<string | null>;
}

// What became of one allowlisted script (`CompletionWorkspace.runScript`):
//   unknown_script  the key is not in the repository's `settings.verification.scripts`
//   skipped         nothing to run it in (no package.json)
//   not_run         the command never ran: the install before it failed, or the runner refused it
//   ran             the command's own result; `timedOut`: it was killed at its time limit
export type ScriptRun =
  | { status: 'unknown_script' }
  | { status: 'skipped'; reason: string }
  | { status: 'not_run'; command: string; reason: string }
  | {
      status: 'ran';
      command: string;
      exitCode: number;
      ok: boolean;
      timedOut: boolean;
      output: string;
      browserReport?: BrowserReport;
    };

// What one run's I/O checks are built with: where they record what they did — the run's
// validation record on its draft, which the host makes per run. Absent: a record of their own, in
// memory.
export interface IoCheckRun {
  recordAssessment?: (
    assessment: import('@rogo/api-schemas').CompletionAssessment,
  ) => Promise<void>;
  validation?: ValidationRecordStore;
}

// What a check hands the workspace's verifier; the rest of `ClaimVerifierRequest` is the run's.
export type WorkspaceClaimVerifyRequest = Pick<ClaimVerifierRequest, 'items' | 'budget' | 'signal'>;

// A check that reads the worktree or runs a command. Asked at the end of a turn
// only, and only once every pure check has passed — there is no point linting
// a run that has not submitted. Bounded by `timeoutMs`; a check that times out
// or throws reports NOTHING to the model (a slow box is not the model's to
// fix) and the host logs it as unavailable. `signal` is aborted when the
// check's time is up: the verifier stops waiting then, and a check that holds
// a call open (a model, a command) passes it on so the call is cancelled too
// rather than left to finish unread.
export interface AsyncCompletionCheck<TPayload = unknown, TGateCtx = unknown> {
  readonly id: string;
  readonly available?: (workspace: CompletionWorkspace) => boolean;
  readonly followUpBound?: (limits: HeadlessRunCaps) => number | null;
  // Asked at the runner's ceiling too (`onFollowUpBoundReached`), where nothing more is sent, so
  // what it finds is recorded: the claim verifier, which verifies every accepted submit, the last
  // one included. Absent: not asked there — a check that runs a command never starts one only to
  // record a drop.
  readonly askedAtBound?: true;
  // Absent = `DEFAULT_IO_CHECK_TIMEOUT_MS`. Null = none: the step's own timeout and cancellation
  // are its bound (the claim verifier, whose per-claim budget is its own).
  readonly timeoutMs?:
    | number
    | null
    | ((
        ctx: CompletionLimitsContext,
        workspace?: CompletionWorkspace,
      ) => number | null | Promise<number | null>);
  check(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    signal?: AbortSignal,
  ): Promise<CompletionFinding | null>;
}

// The same per-command default `local_verification` uses (`VerifyOptions`).
export const DEFAULT_IO_CHECK_TIMEOUT_MS = defaultHeadlessRunCaps().completionIoTimeoutMs;

export const fixUpFollowUpBound = (limits: HeadlessRunCaps): number => limits.maxFollowUps;
export const onceFollowUpBound = (limits: HeadlessRunCaps): number =>
  limits.maxFollowUps === 0 ? 0 : 1;

export function completionLimits(ctx: CompletionLimitsContext): Required<HeadlessRunCaps> {
  return { ...defaultHeadlessRunCaps(), ...ctx.limits };
}

// A check that cannot settle and must not be passed over: thrown, it is never reported as
// unavailable — it ends the run, and the step fails with its message (the claim verifier that
// could not verify, verified-review-cycle 3.2).
export class CompletionCheckBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompletionCheckBlockedError';
  }
}

// One layer's checks: the pure ones, then the I/O ones.
export interface CompletionCheckSet<TPayload = unknown, TGateCtx = unknown> {
  readonly checks?: readonly CompletionCheck<TPayload, TGateCtx>[];
  readonly ioChecks?: readonly AsyncCompletionCheck<TPayload, TGateCtx>[];
}
