// The "ready for review?" turn (design-review-convergence 8.8): after a run's FIRST accepted
// submit, a completion check asks it once — as the next prompt in the same session — whether it
// is ready to be reviewed on what it delivered, built from what happens next:
//
//   doer      "This goes to review next: <the reviewers the gate names> will check items <the
//             obligations it answered>. Are you ready to be reviewed on this?" — then one
//             concrete question per item: each obligation answer, each claim it states, each
//             symbol it introduces, each weakest point. Never a bare "double-check". An
//             obligation answer is asked about the OBLIGATION — its text and level off the doer's
//             ledger — never only about the citation (in-session-doer-validation 4.1, 4.3). Every
//             `must` is asked, first; the cap and its "…and N more" tail cover only the rest (4.2).
//   reviewer  "This verdict goes to <the doer> next" — then, per finding: does it name the
//             obligation it fails, is it already answered by a decision or a rejected
//             alternative — and, for a reviewer that cannot challenge a claim, is the evidence
//             real and is it in scope.
//
// STRUCTURAL questions only (verified-review-cycle 4.4): whether the work has what the item
// needs, and where — the section that states an answer, the section that relies on what it
// cites, the place a claim is cited, the reason stated, the decision cited. Never whether what
// it cites is TRUE — what a line, a test, a claim or a symbol does — which is answered apart: by
// the claim verifier for a doer that states claims (`statesClaims`), by the gate for what exists
// and which decisions are accepted, and by the independent reviewer, whose part it is
// (`citationSchema`). The obligation judge that once read every other doer's `must` answers is
// retired (verified-review-cycle 11.4). A doer that
// states claims is asked, too, whether existing code an answer cites is stated as a claim.
//
// The one exception is a reviewer that cannot challenge a claim (no `claimChallengesOf`): nothing
// else checks its evidence before the doer is told to fix what failed — no verifier reads a
// verdict, and the doer owes the protocol nothing (`review-protocol/rule.ts`) — so
// its turn keeps asking whether the evidence is real and the finding in scope. A reviewer that
// can (the detailed design's) is asked structurally: a finding resting on existing behaviour
// names its claim, and a claim it holds wrong goes to the verifier as a challenge.
//
// The answer is a resubmission — it replaces the accepted one, for every contract (the draft keeps
// the last accepted payload, `DraftState.recordSubmission`) — carrying `readyCheck`, one
// `{ ref, outcome: confirmed | changed, proof }` per item. It advises; the gate decides, and the
// independent reviewer stays: a miss costs one cycle, as before.
//
// Keyed on the capabilities, never on an activity type: a contract is a doer because it declares
// `answersObligations` or a doer `reviewProtocol`, a reviewer because it declares
// `attestsObligations` or a reviewer `reviewProtocol`. `readyForReview: false` turns it off for
// one contract. Pure, like every completion check: it reads its context and nothing else.
//
// Once per run: it fires only while `followUpsSent` holds no finding of its own. It cannot fire
// beside the base set's `submit-called` nudge — that one is null once a submission is accepted,
// and this one needs one.

import type {
  Claim,
  DocumentConformance,
  DoerProtocolFields,
  Obligation,
  ObligationAnswer,
  ObligationLevel,
  ValidationRecord,
} from '@rogo/api-schemas';
import { OBLIGATION_LEVELS } from '@rogo/api-schemas';
import { andMore, listOf, normalizeRepoPath, oneLine, quoted } from '@rogo/api-schemas/primitives';
import { citableFileOf } from '../../../../governance/core/obligation-ledger/citable.js';
import { doerLedgerOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getLogger } from '../../../../logger.js';
import {
  claimKey,
  isClaimLocator,
  parseLocator,
} from '../../../../shared/core/domain/citation/index.js';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import {
  type AssuranceLevel,
  hoistedAssuranceLevel,
  resolveAssurance,
  toldAssuranceLevel,
} from '../../domain/assurance-level.js';
import { classifyValidator } from '../../domain/false-success-guard.js';
import { CHECK_SCOPE } from '../../domain/reviewer-scope.js';
import { NO_SUBMITS } from '../../domain/submit-evidence.js';
import type { GateCycleStepConfig } from '../../domain/workflow.js';
import type {
  DoerProtocolAdapter,
  ReviewProtocolAdapter,
  ReviewProtocolGateContext,
} from '../../review-protocol/adapter.js';
import { claimsOf } from '../../review-protocol/adapter.js';
import type { ProtocolFinding } from '../../review-protocol/deliveries.js';
import { failedEntryIds } from '../../review-protocol/failed-list.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import { reviseOf } from '../../review-protocol/revise-base.js';
import { gateNaming, gateProducedBy, validatorsFor } from '../../review-protocol/roster.js';
import type { AnswersObligations, AttestsObligations } from '../obligations.js';
import { reviewRevisionOf } from '../review-revision.js';
import { type ClaimChallengingContract, claimChallengeCheckOf } from './claim-challenge-check.js';
import {
  type ClaimVerifierRun,
  claimVerifierCheckOf,
  statesClaims,
} from './claim-verifier-check.js';
import type {
  AsyncCompletionCheck,
  CompletionCheck,
  CompletionContext,
  CompletionFinding,
  CompletionRun,
  IoCheckRun,
  IssuedQuestion,
} from './completion-check.js';
import { onceFollowUpBound } from './completion-check.js';
import { documentScriptCheckOf } from './document-script-check.js';
import { onRevision, onRevisionIo, type RevisingContract } from './revision-checks.js';
import { type SelfReviewCapable, selfReviewCheckOf, workReportedCheckOf } from './self-review.js';
import type { StepReadyQuestion, StepSeat } from './step-questions.js';

export const READY_FOR_REVIEW_CHECK_ID = 'ready-for-review';

// The slice of a contract the turn is keyed on.
export interface ReadyForReviewCapable<TPayload, TGateCtx> {
  answersObligations?: AnswersObligations<TPayload, TGateCtx>;
  attestsObligations?: AttestsObligations<TPayload, TGateCtx>;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
  readyForReview?: false;
  readyQuestionsOf?(payload: TPayload, seat: StepSeat): readonly StepReadyQuestion[];
}

// How many questions one turn asks before it says "and N more": the prompt stays one screen. A
// doer's `must` answers are asked beside the cap, never under it — a `must` a reviewer disputes
// sends the work back, so none is left to "ask yourself".
const MAX_QUESTIONS = 30;
// One quoted line of model-authored text, at most.
const QUOTE_MAX = 160;

/** Which side of a review this contract is on, by its capabilities; null when neither. */
export function readyForReviewSide<TPayload, TGateCtx>(
  contract: ReadyForReviewCapable<TPayload, TGateCtx>,
): 'doer' | 'reviewer' | null {
  if (contract.readyForReview === false) return null;
  if (contract.answersObligations !== undefined || contract.reviewProtocol?.side === 'doer') {
    return 'doer';
  }
  if (contract.attestsObligations !== undefined || contract.reviewProtocol?.side === 'reviewer') {
    return 'reviewer';
  }
  return null;
}

/** The turn as a completion check for this contract; null when it takes none. */
export function readyForReviewCheckOf<TPayload, TGateCtx>(
  contract: ReadyForReviewCapable<TPayload, TGateCtx>,
): CompletionCheck<TPayload, TGateCtx> | null {
  const side = readyForReviewSide(contract);
  if (side === 'doer') return new DoerReadyForReviewCheck(contract);
  if (side === 'reviewer') return new ReviewerReadyForReviewCheck(contract);
  return null;
}

/**
 * The ready-for-review turn's questions for `submitted`, as the host would ask them once it is
 * accepted (model-step-tools 3.4): what a dry run returns. Null when the contract takes no turn or
 * it would ask nothing.
 */
export function readyQuestionsFor<TPayload, TGateCtx>(
  contract: ReadyForReviewCapable<TPayload, TGateCtx>,
  turn: {
    activityType: string;
    // The submit tool's wire name.
    submitTool: string;
    submitted: TPayload;
    gateContext: TGateCtx;
    run: CompletionContext['run'];
    limits: NonNullable<CompletionContext['limits']>;
  },
): string | null {
  const check = readyForReviewCheckOf(contract);
  if (check === null) return null;
  const finding = check.check({
    trigger: 'end_turn',
    limits: turn.limits,
    activityType: turn.activityType,
    submitTool: turn.submitTool,
    submitted: turn.submitted,
    gateContext: turn.gateContext,
    rejections: [],
    submits: NO_SUBMITS,
    finalText: '',
    followUpsSent: [],
    run: turn.run,
  });
  return finding?.message ?? null;
}

/**
 * A contract's own completion checks, then the ready-for-review turn its capabilities give it —
 * the activity layer a host hands `CompletionVerifier`. The turn comes after the contract's own
 * checks: a run that is not finished is told that first.
 */
export function activityCompletionChecks<TPayload, TGateCtx>(
  contract: ReadyForReviewCapable<TPayload, TGateCtx> &
    SelfReviewCapable &
    RevisingContract & {
      completionChecks?: readonly CompletionCheck<TPayload, TGateCtx>[];
    },
): CompletionCheck<TPayload, TGateCtx>[] {
  const ready = readyForReviewCheckOf(contract);
  const selfReview = selfReviewCheckOf<TPayload, TGateCtx>(contract);
  const { revises } = contract;
  const revision =
    revises === undefined
      ? []
      : revises.completionChecks.map((check) => onRevision<TPayload, TGateCtx>(check, revises));
  return [
    ...(contract.completionChecks ?? []),
    ...(ready === null ? [] : [ready]),
    ...(selfReview === null ? [] : [selfReview]),
    ...revision,
  ];
}

/**
 * A contract's own I/O completion checks, then what its capabilities give it — its documents'
 * allowlisted scripts where its work is code (in-session-doer-validation 3.2), the claim verifier
 * where it or its findings state claims (verified-review-cycle 3.2, 11.3) — the activity layer's
 * `ioChecks` a host hands `CompletionVerifier`; for a reviewer that may challenge a claim
 * (verified-review-cycle 3.5), the same verifier on its challenges. A run whose repository checks
 * or document checks fail is told that first. `run`: the run's validation record, where the
 * scripts' results and the claim verdicts are kept, and whether the run can ask the person
 * (`ClaimVerifierRun`). The obligation judge is retired (verified-review-cycle 11.4).
 */
export function activityIoCompletionChecks<TPayload, TGateCtx>(
  contract: ReadyForReviewCapable<TPayload, TGateCtx> &
    SelfReviewCapable &
    RevisingContract &
    ClaimChallengingContract<TPayload, TGateCtx> & {
      activityType?: string;
      ioCompletionChecks?: readonly AsyncCompletionCheck<TPayload, TGateCtx>[];
    },
  run: IoCheckRun & ClaimVerifierRun = {},
): AsyncCompletionCheck<TPayload, TGateCtx>[] {
  const scripts = documentScriptCheckOf(contract, run);
  const claims = claimVerifierCheckOf(contract, run);
  const challenges = claimChallengeCheckOf(contract, run);
  const workReported = workReportedCheckOf<TPayload, TGateCtx>(contract);
  const { revises } = contract;
  const revision =
    revises === undefined
      ? []
      : revises
          .ioCompletionChecks(run)
          .map((check) => onRevisionIo<TPayload, TGateCtx>(check, revises));
  return [
    ...(workReported === null ? [] : [workReported]),
    ...(contract.ioCompletionChecks ?? []).map((check) => boundToRun(check, run)),
    ...(scripts === null ? [] : [scripts]),
    ...(claims === null ? [] : [claims]),
    ...(challenges === null ? [] : [challenges]),
    ...revision,
  ];
}

// A contract's own I/O check that records what it did in the run's validation record (the
// developer's repository checks, developer-loop-speed-and-judge-convergence 2.6): the contract
// holds one instance, and each run gets its own, bound to that run's record.
export interface RunBoundCompletionCheck<TPayload = unknown, TGateCtx = unknown>
  extends AsyncCompletionCheck<TPayload, TGateCtx> {
  forRun(run: IoCheckRun): AsyncCompletionCheck<TPayload, TGateCtx>;
}

function boundToRun<TPayload, TGateCtx>(
  check: AsyncCompletionCheck<TPayload, TGateCtx>,
  run: IoCheckRun,
): AsyncCompletionCheck<TPayload, TGateCtx> {
  const bound = check as Partial<RunBoundCompletionCheck<TPayload, TGateCtx>>;
  return typeof bound.forRun === 'function' ? bound.forRun(run) : check;
}

// Whether the turn may be asked at all: a submission is accepted and the turn was not sent yet.
function due(ctx: CompletionContext): boolean {
  return ctx.submitted !== undefined && !ctx.followUpsSent.includes(READY_FOR_REVIEW_CHECK_ID);
}

// ── the doer ─────────────────────────────────────────────────────────────────

// One question the turn asks: the item it is about (`ref`, what `readyCheck` names) and the
// question itself. `level`: the ledger level of the obligation it asks about — for a row answered
// as a whole, the highest of its document's — absent for anything else, and without a ledger.
interface ReadyQuestion {
  ref: string;
  text: string;
  level?: ObligationLevel;
  // The ledger obligation it asks about, when it asks about one (the validation record's key).
  obligationId?: string;
  subject?: string;
}

// What a doer's answers are asked against: its ledger's obligations by id, and whether a locator
// names a file its own submission writes — the documents a design or plan submit renders, the
// developer's changed files (`answersObligations.citablePaths`, and what the gate context already
// counts as written) — rather than one already in the repository.
interface AnswerFrame {
  obligations: ReadonlyMap<string, Obligation>;
  isWork(locator: string): boolean;
}

// The structural ask behind every answer: where the work says it. Whether what it cites holds is
// answered apart (the header), so the turn never asks it.
const QUOTE_THE_SENTENCE = 'Quote the sentence.';

class DoerReadyForReviewCheck<TPayload, TGateCtx> implements CompletionCheck<TPayload, TGateCtx> {
  readonly id = READY_FOR_REVIEW_CHECK_ID;
  readonly followUpBound = onceFollowUpBound;

  constructor(private readonly contract: ReadyForReviewCapable<TPayload, TGateCtx>) {}

  check(ctx: CompletionContext<TPayload, TGateCtx>): CompletionFinding | null {
    const payload = ctx.submitted;
    if (payload === undefined || !due(ctx)) return null;
    const doer =
      this.contract.reviewProtocol?.side === 'doer' ? this.contract.reviewProtocol : null;
    const answering = this.contract.answersObligations;
    const answers = answering?.answersOf(payload) ?? [];
    const frame =
      answering === undefined || answers.length === 0
        ? null
        : answerFrameOf(answering, payload, ctx.gateContext);
    const claiming = statesClaims(this.contract);
    const obligations = answers.flatMap((row) => answerQuestions(row, frame, claiming));
    // A revise (obligation-list-review-and-scoped-revision 3.6) is asked only about what failed
    // and what it changed, and answers with its edits.
    const revise = reviseOf(ctx.gateContext);
    if (revise !== undefined && doer !== null) {
      return reviseReadyFinding(ctx, payload, doer, revise, {
        obligations,
        own:
          this.contract.readyQuestionsOf === undefined
            ? null
            : ownOnRevise(this.contract, revise, payload, seatOf(ctx)),
      });
    }
    // Every `must` first and all of them; the cap and its tail cover the rest.
    const musts = obligations.filter((question) => question.level === 'must');
    const rest = [
      ...obligations.filter((question) => question.level !== 'must'),
      ...namedSymbolsIn(payload)
        .filter((named) => named.proposed)
        .map((named) => proposedSymbolQuestion(named)),
      ...weakestPointQuestions(payload as DoerProtocolFields),
      ...claimsOf(this.contract.reviewProtocol, payload).map((claim) => claimQuestion(claim)),
    ];
    const own = this.contract.readyQuestionsOf?.(payload, seatOf(ctx)) ?? [];
    if (own.length + musts.length + rest.length === 0) return null;
    const next = doerNext(ctx.activityType, ctx.run);
    const items = obligations.map((question) => question.ref);
    return {
      checkId: this.id,
      message: [
        `Your \`${ctx.submitTool}\` was accepted. This goes to review next: ${next} will check ` +
          `${checkedPhrase(items)}. Are you ready to be reviewed on this? ${WHERE_NOT_WHETHER}`,
        '',
        ...(own.length === 0
          ? []
          : [STEP_QUESTIONS_FIRST, ...own.map((question) => questionLine(question)), '']),
        ...musts.map((question) => questionLine(question)),
        ...questionLines(rest),
        '',
        `Then call \`${ctx.submitTool}\` once more with the whole payload — fixed wherever ` +
          `something was missing — and add \`readyCheck\`: ${DOER_READY_CHECK_ENTRY} That ` +
          'submission replaces the accepted one. This is asked once; the reviewers still decide.',
        readinessAlternative(payload),
      ].join('\n'),
      issued: issuedOf([...own, ...musts, ...shownOf(rest)]),
    };
  }
}

// The readiness answer alone (model-step-tools 3.4): when nothing needs fixing, the answers go to
// `answer_ready_check`, bound to the accepted payload by its digest — refused once it or the work
// changed.
function readinessAlternative(accepted: unknown): string {
  return (
    'If nothing needs fixing, call `answer_ready_check` instead, with only `readyCheck` and ' +
    `\`acceptedDigest: "${payloadDigest(accepted)}"\` — taken while your accepted submit and the ` +
    'work are as they were accepted; otherwise send the whole payload as above.'
  );
}

const STEP_QUESTIONS_FIRST = 'Do these first. They ask you to act, not to quote:';
const RESPONSE_REF = 'response-';
const TRY_THE_FIX =
  ' If you changed the design for it, try the change now: what did you try, and what happened? ' +
  'If it cannot be tried here, say why.';

function ownOnRevise<TPayload, TGateCtx>(
  contract: Pick<ReadyForReviewCapable<TPayload, TGateCtx>, 'readyQuestionsOf'>,
  revise: ReviseBase,
  payload: TPayload,
  seat: StepSeat,
): readonly StepReadyQuestion[] {
  const before = new Set(
    contract
      .readyQuestionsOf?.(revise.basePayload as TPayload, seat)
      .map(({ ref, subject }) => `${ref}\n${subject}`),
  );
  return (contract.readyQuestionsOf?.(payload, seat) ?? []).filter(
    ({ ref, subject }) => !before.has(`${ref}\n${subject}`),
  );
}

function seatOf(ctx: Pick<CompletionContext, 'run'>): StepSeat {
  return { canAsk: ctx.run.canAskPerson === true };
}

export function stepQuestionsOpen<TPayload, TGateCtx>(
  contract: Pick<ReadyForReviewCapable<TPayload, TGateCtx>, 'readyQuestionsOf'>,
  submitted: TPayload | undefined,
  issued: ValidationRecord['readyCheck'],
): boolean {
  if (submitted === undefined || contract.readyQuestionsOf === undefined) return false;
  if ((submitted as { readyCheck?: unknown }).readyCheck !== undefined) return false;
  const refs = new Set(
    contract.readyQuestionsOf(submitted, { canAsk: true }).map((question) => question.ref),
  );
  return issued.some((turn) =>
    turn.questions.some(({ ref }) => refs.has(ref) || ref.startsWith(RESPONSE_REF)),
  );
}

// What a doer's turn asks, and what it leaves to the checks that answer it.
const WHERE_NOT_WHETHER =
  'For each item, show where your work answers it — quote the sentence that states it — or fix ' +
  'it now. This asks where your work says it, not whether the code does: that is checked apart.';

// One `readyCheck` entry, as a doer's turn asks for it.
const DOER_READY_CHECK_ENTRY =
  'one entry per item above, `{ ref, outcome, proof }`, `ref` exactly as shown before the ' +
  'colon, `outcome` `confirmed` (your work has it as asked) or `changed` (you added or fixed ' +
  'it), `proof` the quoted sentence with the section it is in, or what you changed.';

// ── the doer's revise ────────────────────────────────────────────────────────

// What a revise changes that is no part of its work: the protocol's own fields, the answers
// (asked about by obligation instead) and what Rogo fills.
const NOT_WORK_PARTS = new Set([
  'replies',
  'weakestPoints',
  'answers',
  'readyCheck',
  'fixes',
  'responses',
  'responseBase',
  'documentConformance',
  'derivedRequirements',
  'mustCoverEcho',
  'steps',
]);

// The ready turn on a revise (3.6): one question per failed obligation it answers — every one,
// never capped — and one per part it edited against its base, nothing else; and the answer is
// its envelope again — the same base, every edit — not the whole payload, where its adapter
// takes edits. Null when it failed on no obligation and edited nothing.
function reviseReadyFinding<TPayload, TGateCtx>(
  ctx: CompletionContext<TPayload, TGateCtx>,
  payload: TPayload,
  doer: DoerProtocolAdapter<TPayload, TGateCtx>,
  revise: ReviseBase,
  questions: {
    obligations: readonly ReadyQuestion[];
    own: readonly StepReadyQuestion[] | null;
  },
): CompletionFinding | null {
  const { obligations } = questions;
  const own = questions.own ?? [];
  const tryFix = questions.own === null ? '' : TRY_THE_FIX;
  const failed = new Set(
    revise.failedList.flatMap((entry) => (entry.source === 'reviewer' ? [entry.obligationId] : [])),
  );
  const responseQuestions = revise.failedList.flatMap((entry, index): ReadyQuestion[] =>
    entry.source === 'reviewer' && entry.origin?.protocol === 2
      ? [
          {
            ref: `${RESPONSE_REF}${String(index + 1)}`,
            text: `${entry.origin.id}: What proof supports your fix, counterevidence or missing dependency? Keep the response on this finding in your resubmission.${tryFix}`,
          },
        ]
      : [],
  );
  const failedQuestions = [
    ...obligations.filter((question) => failed.has(question.ref)),
    ...responseQuestions,
  ];
  const edited = doer
    .whatChanged(revise.basePayload as TPayload, payload)
    .filter((part) => !NOT_WORK_PARTS.has(part));
  const ids = failedEntryIds(revise.failedList);
  const partQuestions: ReadyQuestion[] = edited.map((part) => ({
    ref: part,
    text: `you edited this part. Which failed entry does the edit fix (${cappedListOf(ids)})? Quote the sentence you changed.`,
  }));
  if (own.length + failedQuestions.length + partQuestions.length === 0) return null;
  const next = doerNext(ctx.activityType, ctx.run);
  const envelope = doer.apply !== undefined && doer.partsOf !== undefined;
  const subject = [
    ...(failedQuestions.length === 0
      ? []
      : [
          `the failed obligations ${cappedListOf(failedQuestions.map((question) => question.ref))}`,
        ]),
    ...(edited.length === 0 ? [] : [`the parts you edited ${cappedListOf(edited)}`]),
  ].join(' and ');
  const answer = envelope
    ? `Then call \`${ctx.submitTool}\` once more with your revise — the same \`base\` ` +
      `(\`${revise.baseRecordId}\`, \`${revise.baseDigest}\`), EVERY edit again (each submit merges ` +
      'onto that base, not onto your last submit), fixed wherever something was missing, the ' +
      '`fixes` rows and only the answer rows you change — not the whole payload — and add ' +
      '`readyCheck`'
    : `Then call \`${ctx.submitTool}\` once more with the whole payload — fixed wherever ` +
      'something was missing — and add `readyCheck`';
  return {
    checkId: READY_FOR_REVIEW_CHECK_ID,
    message: [
      `Your \`${ctx.submitTool}\` was accepted. This revise goes back to review next: ${next} ` +
        `will check ${subject}. Are you ready to be reviewed on this? ${WHERE_NOT_WHETHER} ` +
        'What your previous work said elsewhere stands; do not change it here.',
      '',
      ...(own.length === 0
        ? []
        : [STEP_QUESTIONS_FIRST, ...own.map((question) => questionLine(question)), '']),
      ...[...failedQuestions, ...partQuestions].map((question) => questionLine(question)),
      ...(responseQuestions.length === 0
        ? []
        : [
            'Include all `responses` again. A disputed or blocked finding does not require an edit.',
          ]),
      '',
      `${answer}: ${DOER_READY_CHECK_ENTRY} That submission replaces the accepted one. This is ` +
        'asked once; the reviewers still decide.',
      readinessAlternative(payload),
    ].join('\n'),
    issued: issuedOf([...own, ...failedQuestions, ...partQuestions]),
  };
}

// The doer's ledger and its own written files, read off the gate context the run was built with;
// null when it was delivered no list — every answer is then asked about its citation, as before
// the ledger. Reading them runs the contract's own adapters (`citablePaths` renders the payload):
// one that throws costs the turn its obligation wording, never the run its ending.
function answerFrameOf<TPayload, TGateCtx>(
  answering: AnswersObligations<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
): AnswerFrame | null {
  try {
    return readAnswerFrame(answering, payload, gateContext);
  } catch (error) {
    // The ready check then asks about each answer's citation without the obligation wording.
    getLogger().warn({ err: error }, 'ready_check.answer_frame_failed');
    return null;
  }
}

function readAnswerFrame<TPayload, TGateCtx>(
  answering: AnswersObligations<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
): AnswerFrame | null {
  const context = answering.contextOf(gateContext).answers;
  const ledger = doerLedgerOf(context);
  if (ledger === null || ledger.obligations.length === 0) return null;
  const written = new Set(
    [...(context.written ?? []), ...(answering.citablePaths?.(payload, gateContext) ?? [])].map(
      (citable) => {
        const { path } = citableFileOf(citable);
        return normalizeRepoPath(path) ?? path;
      },
    ),
  );
  return {
    obligations: new Map(ledger.obligations.map((obligation) => [obligation.id, obligation])),
    // The path the one locator grammar reads (`parseLocator`), so `src/a.ts — the handler` names
    // `src/a.ts` here as at the gate (D5). A claim (verified-review-cycle 1.4) is the work when it
    // is this delivery's own: cited bare (`claim:k3`), or held as its own by the gate's catalogue.
    isWork: (locator) => {
      const cited = parseLocator(locator);
      if (isClaimLocator(cited)) {
        return (
          cited.claim.producer === undefined ||
          context.claims?.get(claimKey(cited.claim))?.own === true
        );
      }
      return cited.path !== null && written.has(cited.path);
    },
  };
}

// `claiming`: the contract states claims — what existing code shows is a claim the verifier
// settles, so an answer citing that code directly is asked whether it is stated as one.
function answerQuestions(
  row: DocumentConformance,
  frame: AnswerFrame | null,
  claiming: boolean,
): ReadyQuestion[] {
  const items = row.items ?? [];
  if (items.length === 0) return [rowQuestion(row, frame)];
  return items.map((item) => {
    const ref = `${row.documentId}#${String(item.n)}`;
    const obligation = frame?.obligations.get(ref);
    if (frame === null || obligation === undefined) return { ref, text: citationQuestion(item) };
    return {
      ref,
      level: obligation.level,
      obligationId: obligation.id,
      text: `${obligationPhrase(obligation)} — ${obligationQuestion(item, obligation, frame, claiming)}`,
    };
  });
}

// The obligation as the question names it: its level and its text.
function obligationPhrase(obligation: Obligation): string {
  return `\`${obligation.level}\` obligation ${quotedOrNone(obligation.text)}`;
}

// An answer asked about the obligation it answers: where the work states it, or relies on what
// it cites — never what the cited line, test or claim shows.
function obligationQuestion(
  item: ObligationAnswer,
  obligation: Obligation,
  frame: AnswerFrame,
  claiming: boolean,
): string {
  if (item.status === 'holds') {
    if (item.locator === undefined) {
      return 'you answered holds without a locator. Which section of your work states this obligation, or which line or test meets it? Name it and quote the sentence.';
    }
    const locator = oneLine(item.locator, QUOTE_MAX);
    if (obligation.evidence === 'name_test') {
      return `you answered holds, naming the test \`${locator}\`. Where does your work name that test for this obligation — the section, or the spec file it changes? Quote it.`;
    }
    if (frame.isWork(item.locator)) {
      return `you answered holds, citing \`${locator}\` in your work. Which section of your work states this obligation? ${QUOTE_THE_SENTENCE}`;
    }
    const asClaim =
      claiming && !isClaimLocator(parseLocator(item.locator))
        ? ' Is what it shows about existing code stated as a claim, and cited here (`claim:<id>`)?'
        : '';
    return `you answered holds, citing \`${locator}\`, which is already in the repository, not your work. Which section of your work relies on it for this obligation? ${QUOTE_THE_SENTENCE}${asClaim}`;
  }
  if (item.status === 'not_applicable') {
    return `you answered not_applicable (${quotedOrNone(item.reason)}). What in this change makes this obligation not apply? Point at it.`;
  }
  return notFollowedQuestion(item);
}

// An answer asked about its citation alone — no ledger, or an item the ledger does not list.
function citationQuestion(item: ObligationAnswer): string {
  if (item.status === 'holds') {
    return item.locator === undefined
      ? `you answered holds without a locator. Name the line or the test that shows it is met.`
      : `you answered holds, citing \`${oneLine(item.locator, QUOTE_MAX)}\`. Which section of your work relies on it? ${QUOTE_THE_SENTENCE}`;
  }
  if (item.status === 'not_applicable') {
    return `you answered not_applicable (${quotedOrNone(item.reason)}). What in this change makes it not apply? Point at it.`;
  }
  return notFollowedQuestion(item);
}

// A `not_followed` answer: where its reason is stated — never whether a reviewer will accept it.
function notFollowedQuestion(item: ObligationAnswer): string {
  return `you did not follow it (${quotedOrNone(item.reason)}). Which section of your work states that reason? ${QUOTE_THE_SENTENCE}`;
}

// A row answered as a whole: a document waived or not applicable, or a record from before the
// ledger, with no per-obligation answers. With a ledger it covers its document's obligations, and
// says how many of each level — a row that covers a `must` is asked as one.
function rowQuestion(row: DocumentConformance, frame: AnswerFrame | null): ReadyQuestion {
  const covered = [...(frame?.obligations.values() ?? [])].filter(
    (obligation) => obligation.documentId === row.documentId,
  );
  const level = OBLIGATION_LEVEL_ORDER.find((candidate) =>
    covered.some((obligation) => obligation.level === candidate),
  );
  const text = rowText(row);
  if (level === undefined) return { ref: row.documentId, text };
  return { ref: row.documentId, level, text: `${coveredPhrase(covered)} — ${text}` };
}

// Highest first: what a row covering obligations of several levels is asked as.
const OBLIGATION_LEVEL_ORDER: readonly ObligationLevel[] = OBLIGATION_LEVELS;

function coveredPhrase(covered: readonly Obligation[]): string {
  const counts = OBLIGATION_LEVEL_ORDER.flatMap((level) => {
    const count = covered.filter((obligation) => obligation.level === level).length;
    return count === 0 ? [] : [`${String(count)} \`${level}\``];
  });
  return `its obligations: ${counts.join(', ')}`;
}

// Whether a waiver's decision is accepted is the gate's (`doc_waiver_uncited`); the turn asks
// where the work cites it.
function rowText(row: DocumentConformance): string {
  if (row.status === 'waived') {
    return `you waived it under \`${row.decisionId ?? 'no decision'}\`. Which section of your work cites that decision? ${QUOTE_THE_SENTENCE}`;
  }
  if (row.status === 'not_applicable') {
    return `you answered not_applicable (${quotedOrNone(row.reason)}). What in this change makes it not apply? Point at it.`;
  }
  return row.locator === undefined
    ? 'you answered holds without a locator. Name the line or the test that shows it holds.'
    : `you answered holds, citing \`${oneLine(row.locator, QUOTE_MAX)}\`. Which section of your work relies on it? ${QUOTE_THE_SENTENCE}`;
}

// A citation that names a symbol, wherever the payload carries one: an object with a `path` and
// a `symbol` (the solution design's citations — components, failure behaviours, sources).
interface NamedSymbol {
  path: string;
  line: number | null;
  symbol: string;
  proposed: boolean;
}

/** Every `{ path, symbol }` citation in a payload, once per symbol and path, in payload order. */
export function namedSymbolsIn(payload: unknown): NamedSymbol[] {
  const found = new Map<string, NamedSymbol>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 12 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    const fields = new Map<string, unknown>(Object.entries(value as Record<string, unknown>));
    const path = fields.get('path');
    const symbol = fields.get('symbol');
    if (typeof path === 'string' && typeof symbol === 'string') {
      const line = fields.get('line');
      const key = `${symbol}@${path}`;
      if (!found.has(key)) {
        found.set(key, {
          path,
          line: typeof line === 'number' ? line : null,
          symbol,
          proposed: fields.get('proposed') === true,
        });
      }
    }
    for (const child of fields.values()) visit(child, depth + 1);
  };
  visit(payload, 0);
  return [...found.values()];
}

// A symbol the work introduces: where the work creates it. A symbol it cites as existing is
// asked nothing — that it occurs at its path is the gate's, what it does the reviewer's
// (`citationSchema`), and for a doer that states claims the claim's.
function proposedSymbolQuestion(named: NamedSymbol): ReadyQuestion {
  const at = named.line === null ? named.path : `${named.path}:${String(named.line)}`;
  return {
    ref: named.symbol,
    text: `you introduce it in \`${at}\`. Does the work say where it is created?`,
  };
}

// A weakest point: where the work answers it. What was checked so it holds is the reviewer's,
// which answers every one (`cycle-brief.ts`).
function weakestPointQuestions(payload: DoerProtocolFields): ReadyQuestion[] {
  return (payload.weakestPoints ?? []).map((point, index) => ({
    ref: `weakest-${String(index + 1)}`,
    text: `your weakest point ${quotedOrNone(point.text)}. Which section of your work answers it? Quote the sentence, or fix it now.`,
  }));
}

// A claim the work states (verified-review-cycle 1.3): where the work cites it. Whether it holds
// is the claim verifier's; the turn asks only that the work relies on it where it cites it.
function claimQuestion(claim: Claim): ReadyQuestion {
  const cite = `claim:${claim.id}`;
  return {
    ref: cite,
    text: `you state ${quotedOrNone(claim.statement)}. Which section of your work cites it (\`${cite}\`) where it relies on it? Quote the sentence — or remove the claim if nothing relies on it.`,
  };
}

function checkedPhrase(items: readonly string[]): string {
  return items.length === 0 ? 'what you submitted' : `items ${cappedListOf(items)}`;
}

// Who reads a doer's delivery next: the reviewers its gate names at the level it was told, or
// the level the prior outputs hoisted; the gate by name when neither says.
function doerNext(activityType: string, run: CompletionRun): string {
  const gate = gateProducedBy(activityType, run.definition, run.stepKey);
  if (gate === null) return 'its reviewers';
  const level = doerLevel(run);
  if (level === null && gate.validatorsByLevel !== undefined) {
    return `the reviewers of the ${gateName(gate)} gate at this change's assurance level`;
  }
  const named = validatorsFor(gate, level);
  const checks = named.filter((validator) => isCheck(validator));
  const reviewers = named.filter((validator) => !isCheck(validator));
  const who = reviewers.length === 0 ? `the ${gateName(gate)} gate` : codeList(reviewers);
  if (checks.length === 0) return who;
  const names = checks.map((check) => CHECK_SCOPE.get(check)?.name ?? check);
  return `${who} (after ${codeList(checks)} — ${names.join(', ')} — runs first)`;
}

function isCheck(activityType: string): boolean {
  return CHECK_SCOPE.has(activityType) || classifyValidator(activityType) === 'verifier';
}

function gateName(gate: GateCycleStepConfig): string {
  return gate.label ?? gate.producerActivityType;
}

function doerLevel(run: CompletionRun): AssuranceLevel | null {
  const told = toldAssuranceLevel(run.stepParameters);
  if (told !== null) return told;
  const outputs = Object.values(run.priorOutputs);
  if (!outputs.some((output) => hoistedAssuranceLevel(output) !== null)) return null;
  return resolveAssurance(outputs).level;
}

// ── the reviewer ─────────────────────────────────────────────────────────────

class ReviewerReadyForReviewCheck<TPayload, TGateCtx>
  implements CompletionCheck<TPayload, TGateCtx>
{
  readonly id = READY_FOR_REVIEW_CHECK_ID;
  readonly followUpBound = onceFollowUpBound;

  constructor(private readonly contract: ReadyForReviewCapable<TPayload, TGateCtx>) {}

  check(ctx: CompletionContext<TPayload, TGateCtx>): CompletionFinding | null {
    const payload = ctx.submitted;
    if (payload === undefined || !due(ctx)) return null;
    if (reviewRevisionOf(payload) !== undefined) return null;
    const reviewer =
      this.contract.reviewProtocol?.side === 'reviewer' ? this.contract.reviewProtocol : null;
    const protocol = reviewer?.contextOf(ctx.gateContext);
    const findings: readonly ProtocolFinding[] =
      reviewer?.findingsOf(payload) ??
      (this.contract.attestsObligations?.findingsOf(payload) ?? []).map((finding) => ({
        id: finding.id,
        anchor: null,
        text: '',
        blocking: finding.blocking,
        ...(finding.obligationId !== undefined && { obligationId: finding.obligationId }),
      }));
    const versioned = protocol?.findingProtocol === 2 && reviewer?.findingTargets === true;
    const decisions = versioned ? (protocol.owedRows ?? []) : [];
    if (findings.length === 0 && decisions.length === 0) return null;
    // A reviewer that can challenge a claim leaves what exists to the verifier (the header).
    const challenging = this.contract.attestsObligations?.claimChallengesOf !== undefined;
    const defects =
      protocol?.findingProtocol === 2 &&
      this.contract.attestsObligations?.verdictPolicy.defects !== undefined;
    const asks = findingAsks(challenging, defects);
    const questions = findings.map((finding, index) => {
      const question = challenging
        ? structuralFindingQuestion(finding, defects)
        : findingQuestion(finding, defects);
      if (!versioned) return question;
      const relevance = finding.blocking
        ? ' Does relevance name the supported path, failure, impact, source and evidence? For a regression compare the phase base; distinguish a repair regression from a missed original defect.'
        : '';
      return {
        ref: `finding-${String(index + 1)}`,
        text: `${finding.id}: ${question.text}${relevance}`,
      };
    });
    for (const [index, row] of decisions.entries()) {
      questions.push({
        ref: `decision-${String(index + 1)}`,
        text: `For ${row.id}, does closedRows give evidence of closure, a reason to accept counterevidence or the unmet condition and one continuing blocker linked by predecessor?`,
      });
    }
    return {
      checkId: this.id,
      message: [
        `Your \`${ctx.submitTool}\` was accepted. ${reviewerNext(ctx.activityType, protocol, ctx.run)} ` +
          `Are you ready to be reviewed on it? ${asks.ask}`,
        '',
        ...(versioned
          ? questions.map((question) => questionLine(question))
          : questionLines(questions)),
        '',
        `Then call \`${ctx.submitTool}\` once more with the whole verdict — ` +
          `${asks.fixes} — and add \`readyCheck\`: ` +
          (versioned
            ? 'one entry per item above, `ref` as shown, `outcome` `confirmed` (it stands as '
            : 'one entry per finding above, `ref` its id, `outcome` `confirmed` (it stands as ') +
          'written) or `changed` (you changed or dropped it), `proof` ' +
          `${challenging ? 'the quoted sentence of the work, or the claim it names' : 'the quoted line (`path:line — text`) or the test name'}. ` +
          'That submission replaces the accepted one, and its verdict must still follow what it ' +
          'disputes. This is asked once.',
        readinessAlternative(ctx.submitted),
      ].join('\n'),
      issued: issuedOf(versioned ? questions : shownOf(questions)),
    };
  }
}

// What a reviewer that cannot challenge a claim is asked of its findings, and told to fix.
const FINDING_ASK =
  'For each finding: is the evidence real, is it on the list, in scope, already answered by a ' +
  'decision or a rejected alternative?';
const FINDING_FIXES =
  'a finding whose evidence does not hold dropped, an off-list one dropped or the obligation it ' +
  'fails disputed, an out-of-scope one marked out of scope';

const DEFECT_FINDING_ASK =
  'For each finding: is the evidence real, does it fail an obligation on the list or show a ' +
  'defect in this change, is it in scope, already answered by a decision or a rejected alternative?';
const DEFECT_FINDING_FIXES =
  'a finding whose evidence does not hold dropped, one that neither fails an obligation nor ' +
  'shows a defect in this change dropped, an out-of-scope one marked out of scope';
const STRUCTURAL_DEFECT_ASK =
  'For each finding: does it name the obligation it fails or state its own basis as a defect in ' +
  'this change, does it name the claim it rests on where it rests on how existing code behaves, ' +
  'and is it already answered by a decision or a rejected alternative? Whether a claim holds is ' +
  'not asked here: one you hold wrong is a claim challenge, which the verifier answers.';
const STRUCTURAL_DEFECT_FIXES =
  'a blocking one with neither an obligation nor its own basis dropped, one resting on existing ' +
  'code naming its claim, a claim you hold wrong filed as a claim challenge with the places ' +
  'that show it';

function findingAsks(challenging: boolean, defects: boolean): { ask: string; fixes: string } {
  if (challenging)
    return defects
      ? { ask: STRUCTURAL_DEFECT_ASK, fixes: STRUCTURAL_DEFECT_FIXES }
      : { ask: STRUCTURAL_FINDING_ASK, fixes: STRUCTURAL_FINDING_FIXES };
  return defects
    ? { ask: DEFECT_FINDING_ASK, fixes: DEFECT_FINDING_FIXES }
    : { ask: FINDING_ASK, fixes: FINDING_FIXES };
}

// What a reviewer that can challenge a claim is asked (structural only): whether what exists
// holds is the verifier's, through a challenge, never re-judged here.
const STRUCTURAL_FINDING_ASK =
  'For each finding: does it name the obligation it fails, does it name the claim it rests on ' +
  'where it rests on how existing code behaves, and is it already answered by a decision or a ' +
  'rejected alternative? Whether a claim holds is not asked here: one you hold wrong is a claim ' +
  'challenge, which the verifier answers.';
const STRUCTURAL_FINDING_FIXES =
  'a blocking one that names no obligation dropped or the obligation it fails disputed, one ' +
  'resting on existing code naming its claim, a claim you hold wrong filed as a claim challenge ' +
  'with the places that show it';

// Where a reviewer's verdict goes: to the doer of its gate (the final review's is `developer`);
// through the consolidator first for a panel member; and nowhere but the merge decision for a
// final review frozen before it sent fixes to the developer, whose producer is itself.
function reviewerNext(
  activityType: string,
  protocol: ReviewProtocolGateContext | undefined,
  run: CompletionRun,
): string {
  const gate = gateNaming(activityType, run.definition, run.stepKey);
  const doer = gate?.producerActivityType;
  if (doer === undefined) return 'This verdict goes to the work’s author next.';
  if (doer === activityType) {
    return 'This verdict decides whether the change merges; a rejection goes to a person.';
  }
  if (protocol !== undefined && protocol.run.memberKey !== null) {
    return `This verdict goes to the panel's consolidator, who merges it with the other members', and then to \`${doer}\`, who must answer every finding.`;
  }
  if (protocol?.findingProtocol === 2)
    return `Open findings go to \`${doer}\` for a fix, counterevidence or a specific blocker. Only the reviewer decides closure.`;
  return `This verdict goes to \`${doer}\` next: every obligation you dispute is on its failed list, and it fixes what failed.`;
}

// A finding of a reviewer that cannot challenge a claim: its evidence and scope are asked too —
// nothing else checks them before the doer is told to fix what failed (the header).
function findingQuestion(finding: ProtocolFinding, defects: boolean): ReadyQuestion {
  const onList = onListQuestion(finding, defects);
  const scope =
    finding.outOfScope === true
      ? 'You marked it out of scope — is it, and so never blocking?'
      : 'Is it inside this change, not a follow-up?';
  return {
    ref: finding.id,
    text: [
      `${findingPhrase(finding)}. Is the evidence real — quote the line or name the test?`,
      onList,
      scope,
      ALREADY_ANSWERED,
    ].join(' '),
  };
}

// A finding of a reviewer that can challenge a claim: structural only — the obligation it names,
// the claim it rests on, whether the doer's work already answers it. Whether its obligation is
// on the list is the attestation rule's; whether a claim holds is the verifier's.
function structuralFindingQuestion(finding: ProtocolFinding, defects: boolean): ReadyQuestion {
  return {
    ref: finding.id,
    text: [
      `${findingPhrase(finding)}.`,
      ...(finding.obligationId === undefined ? [onListQuestion(finding, defects)] : []),
      'Where it rests on how existing code behaves, does it name the claim it rests on?',
      ALREADY_ANSWERED,
    ].join(' '),
  };
}

const ALREADY_ANSWERED =
  'Did a decision of the doer, or an alternative it rejected, already answer it?';

// The finding as a question names it: its weight, its place and its text.
function findingPhrase(finding: ProtocolFinding): string {
  const where = finding.anchor === null ? '' : ` at \`${oneLine(finding.anchor, QUOTE_MAX)}\``;
  const weight = finding.blocking ? 'blocking' : 'not blocking';
  const what = finding.text === '' ? '' : ` ${quotedOrNone(finding.text)}`;
  return `${weight}${where}${what}`;
}

// Whether the finding is on the list: the obligation it names, or — naming none — whether it may
// block at all.
function onListQuestion(finding: ProtocolFinding, defects: boolean): string {
  if (finding.obligationId !== undefined) {
    return `Is \`${finding.obligationId}\` the obligation it breaks?`;
  }
  if (finding.blocking && defects) {
    return 'It names no obligation, so it blocks as a defect in this change on its own evidence — does its relevance state the requirement it fails or the regression against the phase base, and does `verification` say whether you reproduced the failure or read it in the code?';
  }
  if (finding.blocking) {
    return 'It names no obligation — which one on the list does it break? Dispute the obligation it fails, or drop it.';
  }
  return 'It names no obligation, so it never blocks — is that what you mean?';
}

// ── text ─────────────────────────────────────────────────────────────────────

// The questions a capped list shows; the rest go under its "…and N more" tail.
function shownOf(questions: readonly ReadyQuestion[]): readonly ReadyQuestion[] {
  return questions.slice(0, MAX_QUESTIONS);
}

// The questions as the validation record keeps them (in-session-doer-validation 5.6): ref,
// obligation and level — never the wording.
function issuedOf(questions: readonly ReadyQuestion[]): IssuedQuestion[] {
  return questions.map((question) => ({
    ref: question.ref,
    ...(question.obligationId !== undefined && { obligationId: question.obligationId }),
    ...(question.level !== undefined && { level: question.level }),
    ...(question.subject !== undefined && { subject: question.subject }),
  }));
}

function questionLines(questions: readonly ReadyQuestion[]): string[] {
  // The `… and N more` line tells the doer what to do with the rest.
  return andMore(
    questions.map((question) => questionLine(question)),
    MAX_QUESTIONS,
  ).map((line, at) =>
    at < MAX_QUESTIONS ? line : `${line} of the same kinds: ask yourself each the same way.`,
  );
}

function questionLine(question: ReadyQuestion): string {
  return `- \`${question.ref}\`: ${question.text}`;
}

function quotedOrNone(text: string | undefined): string {
  return text === undefined || text.trim() === '' ? 'no reason given' : quoted(text, QUOTE_MAX);
}

// How many ids the opening sentence names before "and N more" — the questions list every one.
const OPENING_IDS_MAX = 12;

function cappedListOf(ids: readonly string[]): string {
  if (ids.length <= OPENING_IDS_MAX) return codeList(ids);
  return andMore(
    ids.map((id) => `\`${id}\``),
    OPENING_IDS_MAX,
  ).join(', ');
}

// Names as code spans in prose: `a`, `b` and `c`.
function codeList(names: readonly string[]): string {
  return listOf(names.map((name) => `\`${name}\``));
}
