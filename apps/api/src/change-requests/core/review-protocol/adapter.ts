import type { FindingRelevance } from '@rogo/api-schemas';
// The review protocol's one activity-specific part (design-review-convergence 8.2): a contract's
// adapter. The framework — the rules, the brief, the revise — is the same at every gate and
// branches on no activity type; a contract says only how ITS payload carries the protocol's
// messages. A doer says where its decisions and assumptions are, what changed between two of its
// deliveries and how a revise edits it; a reviewer says what its findings are (which blocks, where
// each points) and its attestations. Both name the anchor kinds of their gate.
//
// The generic fields (`decisions`, `questions`, … — `@rogo/api-schemas` `review-protocol.ts`) have
// one name in every payload; the readers below take them as they are. A stored payload's `replies`
// and `closes` — the review threads', retired (obligation-list-review-and-scoped-revision 5.4) —
// still parse and are read by nothing.

import type {
  Claim,
  ClosedRow,
  DoerDecision,
  FindingConfidence,
  ReviewerProtocolFields,
  ReviewQuestion,
  ReviseEdit,
} from '@rogo/api-schemas';

import type { SubmittedBy } from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { NameMatch } from '../../../shared/core/domain/citation/index.js';
import { parseLocator } from '../../../shared/core/domain/citation/index.js';
import type { DeliveredIdentity } from '../doer-reviewer/delivery.js';
import type { RequirementSpecLink } from '../structured-contract/checks/requirement-specs.js';
import type { OwedClosedRow } from './closed-rows.js';
import type { EscapeBasis, SettledUpstreamItem } from './cross-gate-types.js';
import type {
  DeliveryReader,
  DoerDeliveryReader,
  GateDelivery,
  ProtocolAttestation,
  ProtocolFinding,
  ReviewerDeliveryReader,
  ReviewerRef,
} from './deliveries.js';

// What an anchor of this gate looks like — told to the doer and the reviewer in the brief.
export type AnchorKind =
  // A design's section id (`design#approach`).
  | 'section'
  // A plan's phase id (`P2`).
  | 'phase'
  // A plan step's id (`P2.S1`).
  | 'step'
  // `path:line` in the repository.
  | 'path_line'
  // A test's name.
  | 'test'
  // Any of them (the final review).
  | 'any';

// What the protocol's rules judge a submission against (the gate context's `reviewProtocol`),
// built once before the run by the engine from the gate's history.
export interface ReviewProtocolGateContext {
  findingProtocol?: 2;
  findingReviewId?: string;
  settledFindings?: ReadonlyMap<string, { obligationId: string; evidence: readonly string[] }>;
  submittedBy: SubmittedBy;
  // This run.
  run: ReviewerRef;
  // The round this submission belongs to (1-based); 1 for a run outside a gate that cycles.
  round: number;
  // A reviewer's: the doer delivery it reviews — the gate's latest delivery of its producer, read
  // through that delivery's own contract's adapter (verified-review-cycle 5.2): what a blocking
  // finding's target is resolved against (`finding-target.ts`). Absent: a doer's run, a reviewer
  // whose gate holds no delivery of its producer (the final review's first round, a history that
  // could not be read), or a run outside a gate that cycles. An aggregating reviewer's (the final
  // review, 5.5) is the change-request-scope fix it was handed by id, once there is one — on its
  // first round no CR-scope delivery exists yet, and what it judges is the aggregate alone.
  reviewed?: ReviewedDelivery;
  // A reviewer's from round 2 on (verified-review-cycle 5.5, `closed-rows.ts`): the findings of its
  // last verdict that reached the doer, each owing a row of `closedRows`. Absent: none can be owed
  // (round 1, a reviewer that never judged at this gate, a doer's run); `[]`: its last verdict
  // sent nothing back.
  owedRows?: readonly OwedClosedRow[];
  // A reviewer's from round 2 on (verified-review-cycle 5.7, `escape-rule.ts`): the parts of the
  // delivery it reviews that did not change since the delivery its last verdict judged, nor did
  // the code they cite — where a new blocking finding is an escape. Absent: nothing can escape
  // here (round 1, a reviewer new to the gate, deliveries that cannot be compared part by part, a
  // doer that writes the worktree).
  escapeBasis?: EscapeBasis;
  // A reviewer's at a later gate (verified-review-cycle 7.1, `settled-upstream.ts`): the
  // obligations an earlier gate settled — confirmed at its approving round, determinable, nothing
  // they rest on changed since. Not owed here, and not re-judged. Put on by the engine before the
  // run. Absent: none.
  settledUpstream?: readonly SettledUpstreamItem[];
}

// The doer delivery a reviewer reviews (`ReviewProtocolGateContext.reviewed`): its record, its
// producer, its payload as its contract's stored schema reads it, and that contract's doer adapter.
// `documents`: the repo paths of the documents it rendered (its output's `documents`) — where a
// locator cites the producer's own document, which the re-check carries a verdict over by part
// (verified-review-cycle 5.6). Absent: none known.
// `delivered` (plan-review-on-the-shared-doer-reviewer-base 4.3): what it delivered — its digest,
// a worktree-writing doer's tree and the exclusion set it was taken with — which the verdict's
// `reviewed` names and the gate compares with the delivery under review (`reviewStalenessOf`).
// Absent: a delivery with no output to read it from.
export interface ReviewedDelivery {
  recordId: string;
  activityType: string;
  payload: unknown;
  documents?: readonly string[];
  delivered?: DeliveredIdentity;
  adapter: Pick<
    DoerProtocolAdapter<unknown, unknown>,
    'side' | 'partsAt' | 'partsOf' | 'partValue' | 'claimsOf'
  >;
}

// The ports a contract's adapter is made of (design-levels-adoption 1.1, principle 6 I): the
// framework depends on the small one it needs, never on the whole adapter. `DoerAdapter` and
// `ReviewerAdapter` are each side's minimal port; what a doer adds to be revised by edits, and
// what a reviewer adds to work a cycle or state claims, are ports of their own. The
// `DoerProtocolAdapter` and `ReviewerProtocolAdapter` every contract declares are the sum.

// Every adapter: the anchor kinds of its gate and the protocol context its gate context carries.
export interface ProtocolContextPort<TGateCtx> {
  anchorKinds: readonly AnchorKind[];
  // The protocol context its gate context carries (`GateContextInput.reviewProtocol`); undefined
  // when the run was given none, and then no protocol rule runs.
  contextOf(ctx: TGateCtx): ReviewProtocolGateContext | undefined;
}

// A doer's minimal port: its side (`DoerDeliveryReader` — side, claims), its decisions and what
// changed between two of its deliveries.
export interface DoerAdapter<TPayload, TGateCtx>
  extends ProtocolContextPort<TGateCtx>,
    DoerDeliveryReader<TPayload> {
  decisionsOf(payload: TPayload): readonly DoerDecision[];
  // What changed from one of its deliveries to the next, in its anchor kinds (8.7's brief).
  whatChanged(prev: TPayload, next: TPayload): string[];
}

// What a revise of a doer that fixes by cause is told, in every text that tells it — the failed
// list, the revise brief, the submit tool and a scope refusal. One declaration, so the texts
// cannot disagree.
export interface ReviseDirection {
  // The direction itself.
  readonly direction: string;
  // How a finding it cannot or should not fix is answered.
  readonly answers: string;
  // What the locations a finding cites are to the fix.
  readonly citedLocations: string;
}

// A doer revised by edits: its parts, what an anchor names among them, and how an edit applies.
export interface RevisableDoer<TPayload> {
  // Declared by a doer whose revise resolves causes with its own judgement. Absent: the failed
  // list bounds the fix, and the revise is told to change what it names and nothing else.
  reviseDirection?: ReviseDirection;
  // The parts an anchor or an answer's locator names, in `whatChanged`'s vocabulary
  // (obligation-list-review-and-scoped-revision 3.4): a design section id → the fields and parts
  // it renders, a plan phase or step → itself, a `path:line` → its file. A part ending in `*`
  // names every part that starts with what precedes it (`component *`). `payload`: the delivery
  // the anchor was written against. `[]`: it names none. Absent: no anchor bounds a revise.
  partsAt?(anchor: string, payload: TPayload): string[];
  // The precise report parts a blocked planned step may change, beside its declared files.
  plannedStepParts?(stepId: string, payload: TPayload): string[];
  // Every editable part of a payload, in `whatChanged`'s vocabulary
  // (obligation-list-review-and-scoped-revision 3.2): what a revise envelope's edits may name.
  // With `apply`, it is what makes the doer's revise an envelope of edits (`revise-merge.ts`);
  // absent, the doer revises by resubmitting its whole payload.
  partsOf?(payload: TPayload): string[];
  // The edits applied to a previous payload, in order — PURE. The result is the whole payload the
  // gate then judges; an edit naming no part (or a part it cannot take) is the error the doer is
  // told. The payload it returns is unparsed: the contract's schema parses it next.
  apply?(prev: TPayload, edits: readonly ReviseEdit[]): ReviseApplied;
  // One part's value in a payload, as an edit of it would replace it; undefined when it has no
  // such part. What the revise prompt shows of the parts in bounds (`revise-run.ts`).
  partValue?(payload: TPayload, part: string): unknown;
}

// A doer whose delivery names the requirement → spec links a level below it is held to — the
// verification source of the central requirement-spec check (`code.requirement-specs`,
// plan-review-on-the-shared-doer-reviewer-base 5.1): the detailed design's `verification`, the plan
// steps' `verifies`. The check takes it from the nearest ancestor of the delivery it judges that
// declares it and ran (`activities/requirement-specs-facts.ts`), never by an activity name, and
// names the source by that ancestor's level.
export interface VerifyingDoer {
  // The links its delivery names, read loosely off a stored payload of any age (an entry without a
  // requirement id names nothing); `told`: the parameters the run was told (its
  // `forWorkflow.toldParameters`), unknown as stored. `[]`: it names none.
  verificationOf(payload: unknown, told: unknown): readonly RequirementSpecLink[];
  // How a refusal names where the links come from (code review's C11: "… and <this> specs the
  // worktree does not have").
  readonly verificationNames: string;
  // Its links stand only where no other declaring ancestor ran — a plan's steps' `verifies`, written
  // where no detailed design preceded the plan — and then they are the only requirement → spec link,
  // so a requirement they link to no spec is flagged (`requirement_spec_unnamed`). Absent: they stand
  // wherever it ran, and a requirement it names without a spec is shown by other means (an
  // analysis, an inspection).
  readonly verificationFallback?: true;
}

// A doer's whole adapter: its minimal port, its revise port and — where its delivery is a
// verification source — that ability. `claimsOf` — the claims its delivery states — is the doer
// delivery reader's (`DoerDeliveryReader`, `deliveries.ts`), read through `claimsOf` below.
export interface DoerProtocolAdapter<TPayload, TGateCtx>
  extends DoerAdapter<TPayload, TGateCtx>,
    RevisableDoer<TPayload>,
    Partial<VerifyingDoer> {}

/** A doer adapter's verification-source ability; null when it declares none (5.1). */
export function verifyingDoerOf(adapter: Partial<VerifyingDoer> | undefined): VerifyingDoer | null {
  const verificationOf = adapter?.verificationOf;
  const names = adapter?.verificationNames;
  if (verificationOf === undefined || names === undefined) return null;
  return {
    verificationOf,
    verificationNames: names,
    ...(adapter?.verificationFallback === true && { verificationFallback: true as const }),
  };
}

// A delivery's claims, for any delivery: the framework reads them through here and never through
// a payload field (verified-review-cycle 1.2) — a gate delivery's as
// `claimsOf(delivery.contract.reviewProtocol, delivery.payload)`. A doer that has not adopted
// claims states none, and a reviewer's delivery states none.
export function claimsOf<TPayload>(
  reader: DeliveryReader<TPayload> | undefined,
  payload: TPayload,
): readonly Claim[] {
  return reader?.side === 'doer' ? (reader.claimsOf?.(payload) ?? []) : [];
}

// One reviewer finding's claim about the code (verified-review-cycle 11.3): the finding, whether it
// blocks, the claim it states (null: none), and whether it owes one.
export interface FindingClaimRef {
  findingId: string;
  blocking: boolean;
  claim: Claim | null;
  owed: boolean;
}

/**
 * The claims a submission states for the one verifier to check (verified-review-cycle 11.3): a
 * doer's own claims about what exists (`claimsOf`), or a reviewer's findings' claims about the code
 * (`findingClaimsOf`). None for anything else.
 */
export function statedClaimsOf<TPayload>(
  adapter: ReviewProtocolAdapter<TPayload, unknown> | DeliveryReader<TPayload> | undefined,
  payload: TPayload,
): readonly Claim[] {
  if (adapter === undefined) return [];
  if (adapter.side === 'doer') return claimsOf(adapter, payload);
  const findingClaimsOf = (adapter as Partial<ReviewerProtocolAdapter<TPayload, unknown>>)
    .findingClaimsOf;
  if (findingClaimsOf === undefined) return [];
  return findingClaimsOf(payload).flatMap((ref) => (ref.claim === null ? [] : [ref.claim]));
}

/** Whether a contract's submissions state claims for the verifier: a claiming doer or reviewer. */
export function statesClaimsFor(
  adapter: ReviewProtocolAdapter<unknown, unknown> | undefined,
): boolean {
  if (adapter === undefined) return false;
  if (adapter.side === 'doer') return typeof adapter.claimsOf === 'function';
  return typeof adapter.findingClaimsOf === 'function';
}

// What `apply` returns: the merged payload, or why an edit could not be applied.
export type ReviseApplied = { payload: Record<string, unknown> } | { error: string };

// A reviewer's minimal port: its findings and attestations (`ReviewerDeliveryReader`), and its
// questions.
export interface ReviewerAdapter<TPayload, TGateCtx>
  extends ProtocolContextPort<TGateCtx>,
    ReviewerDeliveryReader<TPayload> {
  questionsOf(payload: TPayload): readonly ReviewQuestion[];
}

// A reviewer that works a cycle on its doer's parts: targets, closed rows and escapes.
export interface CyclingReviewer<TPayload> {
  // Its blocking findings each target one part of the delivery it reviews
  // (verified-review-cycle 5.2): its findings carry `target` (`findingTargetShape`), and the rule
  // refuses a blocking finding that resolves to no part, or to several, of the reviewed delivery
  // (`finding-target.ts`). Absent: no target is asked — the final review, whose issues are on the
  // whole change request's diff, not on the parts of the gate's last fix delivery.
  findingTargets?: true;
  // Its answers to the findings of its last verdict (verified-review-cycle 5.5): the payload's
  // `closedRows` (`closedRowsIn`). Declared by a reviewer whose doer has parts — the design,
  // detailed design, plan and code reviews; absent: no row is ever owed (the final review).
  closedRowsOf?(payload: TPayload): readonly ClosedRow[];
  // Its gate's escapes are recorded and routed (verified-review-cycle 5.7, 7.2): its findings carry
  // `escaped` (`findingEscapeShape`), and from round 2 a new blocking finding on an unchanged part
  // is refused as blocking and kept as an escape (`escape-rule.ts`). Declared by the design reviews
  // alone — their escapes go to a design correction. Absent: nothing escapes at its gate — the plan
  // and code reviews (verified-review-cycle 11.2), whose escapes no correction would take; a new
  // finding there keeps its blocking force.
  recordsEscapes?: true;
}

// A reviewer whose findings state claims about the code.
export interface ClaimingReviewer<TPayload> {
  // Its findings' claims about the code (verified-review-cycle 11.3): each finding with the claim it
  // states, whether it blocks and whether it owes one. The one verifier checks every stated claim
  // before the delivery reaches the doer (`claim-verifier-check.ts`), and the finding-claim rule
  // refuses a blocking finding owing none or resting on a refuted one (`finding-claim-rule.ts`).
  // Declared by the code review. Absent: its findings state no claims.
  findingClaimsOf?(payload: TPayload): readonly FindingClaimRef[];
}

// A reviewer that judges a level's deliveries as one aggregate (plan-review-on-the-shared-doer-
// reviewer-base 5.5, `aggregate-review.ts`): the final review, over every phase's developer delivery
// — no one doer delivery, and no reviewer of the level (`developerLevel.reviewers` names none of
// it). It is handed each phase's delivery by its exact id and, from its second round, the change-
// request-scope fix, all at the level it names; the fix, once there is one, is the delivery under
// review (contract rule 1 holds per delivery it attests).
export interface AggregatingReviewer {
  // The level whose deliveries it aggregates (a `LevelDefinition.id`). Absent: it judges one
  // delivery, its gate's producer's.
  readonly aggregates?: string;
}

// A reviewer's whole adapter: its minimal port and the ports it adds.
export interface ReviewerProtocolAdapter<TPayload, TGateCtx>
  extends ReviewerAdapter<TPayload, TGateCtx>,
    CyclingReviewer<TPayload>,
    ClaimingReviewer<TPayload>,
    AggregatingReviewer {}

export type ReviewProtocolAdapter<TPayload, TGateCtx> =
  | DoerProtocolAdapter<TPayload, TGateCtx>
  | ReviewerProtocolAdapter<TPayload, TGateCtx>;

// A gate delivery (`deliveries.ts`) read through its contract's whole adapter: what a reader of
// the doer's decisions or of what changed between two deliveries needs (the cycle brief).
export type AdaptedDelivery = GateDelivery<ReviewProtocolAdapter<unknown, unknown>>;

// ── generic readers of the shared fields ─────────────────────────────────────

export function decisionsIn(payload: {
  decisions?: readonly DoerDecision[] | undefined;
}): DoerDecision[] {
  return [...(payload.decisions ?? [])];
}

export function questionsIn(payload: ReviewerProtocolFields): ReviewQuestion[] {
  return [...(payload.questions ?? [])];
}

/** A reviewer's attestation rows that name an obligation, as the conflict check reads them. */
export function attestationsIn(
  rows: readonly {
    activityType: string;
    obligationId?: string | undefined;
    assessment: 'confirmed' | 'disputed';
  }[],
): ProtocolAttestation[] {
  return rows.flatMap((row) =>
    row.obligationId === undefined
      ? []
      : [
          {
            activityType: row.activityType,
            obligationId: row.obligationId,
            assessment: row.assessment,
          },
        ],
  );
}

/**
 * The key an attestation is counted under: its producer and its obligation. The ONE place the
 * cycle brief takes it from, so it never reads one producer's `#9` as another's.
 */
export function attestationKey(
  row: Pick<ProtocolAttestation, 'activityType' | 'obligationId'>,
): string {
  return `${row.activityType}\u0000${row.obligationId}`;
}

/** The protocol fields of one finding, copied where they are set. */
export function findingProtocolOf(finding: {
  relevance?: FindingRelevance;
  reopens?: string;
  predecessor?: string | undefined;
  files?: readonly string[] | undefined;
  obligationId?: string | undefined;
  activityType?: string | undefined;
  toHold?: string | undefined;
  confidence?: FindingConfidence | undefined;
  outOfScope?: boolean | undefined;
  target?: string | undefined;
  escaped?: true | undefined;
}): Pick<
  ProtocolFinding,
  | 'obligationId'
  | 'activityType'
  | 'toHold'
  | 'confidence'
  | 'outOfScope'
  | 'target'
  | 'escaped'
  | 'relevance'
  | 'reopens'
  | 'predecessor'
  | 'files'
> {
  return {
    ...(finding.reopens !== undefined && { reopens: finding.reopens }),
    ...(finding.relevance !== undefined && { relevance: finding.relevance }),
    ...(finding.files !== undefined && { files: finding.files }),
    ...(finding.predecessor !== undefined && { predecessor: finding.predecessor }),
    ...(finding.escaped === true && { escaped: true as const }),
    ...(finding.obligationId !== undefined && { obligationId: finding.obligationId }),
    ...(finding.activityType !== undefined && { activityType: finding.activityType }),
    ...(finding.toHold !== undefined && { toHold: finding.toHold }),
    ...(finding.target !== undefined && { target: finding.target }),
    ...(finding.confidence !== undefined && { confidence: finding.confidence }),
    ...(finding.outOfScope !== undefined && { outOfScope: finding.outOfScope }),
  };
}

/** The keys whose JSON differs between two records keyed by id, in `next`'s order then removed. */
export function changedKeys<T>(
  prev: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string,
): string[] {
  const before = new Map(prev.map((item) => [keyOf(item), JSON.stringify(item)]));
  const after = new Map(next.map((item) => [keyOf(item), JSON.stringify(item)]));
  const changed = [...after].filter(([key, json]) => before.get(key) !== json).map(([key]) => key);
  const removed = [...before.keys()].filter((key) => !after.has(key));
  return [...changed, ...removed];
}

/**
 * The repo-relative file an anchor or a locator names (`src/a.ts:14`, `src/a.ts — the test`,
 * `./docs/x.md#Heading`): the citation reader's path (`parseLocator`), normalised. Null when it
 * names none — empty, the root, a bare test name, or a path outside the repository (`/x`, `../x`).
 */
export function fileOfAnchor(anchor: string): string | null {
  const { path } = parseLocator(anchor);
  return path === null || path === '' ? null : path;
}

/**
 * What a `matchName` answer names for `partsAt`: its one name, or every name of an ambiguous one —
 * an anchor two parts could be bounds a revise to either, where the reader's lookup refuses it.
 */
export function namedBy(match: NameMatch): readonly string[] {
  if ('name' in match) return [match.name];
  return 'ambiguous' in match ? match.ambiguous : [];
}

/** Whether a part matches one of the patterns `partsAt` returns (a trailing `*`: a prefix). */
export function partMatches(part: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith('*') ? part.startsWith(pattern.slice(0, -1)) : part === pattern,
  );
}
