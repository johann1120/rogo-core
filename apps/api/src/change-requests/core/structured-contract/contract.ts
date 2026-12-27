// The `StructuredContract` mechanism (design-stage machinery §1) — the ONE
// shared module the design-stage activities stand on (req §5b).
//
// It generalises what the interactive intake path already proved out:
// session-hosted tools with zod input schemas, a submit gate, the handler's first lines, that
// turns schema + cross-state violations into corrective denials, a
// crash-proof draft mirrored into ActivityRecord.outputData on every
// mutation, and pure renderers producing the document set
// (`core/intake/assessment/{tools,gate,renderers,state}.ts`). What intake
// lacks is reuse (its composition is hard-wired inside AgentSessionService)
// and a headless host — both are what this module supplies.
//
// `core/` stays infrastructure-free: persistence is reached only through the
// existing `ArtifactPersister` port; hosting only through the runner seam.
//
// A contract runs one of two ways (chunk 4b of
// _plans/initiatives-and-epics/detailed-design-stage2.md): as an activity of a
// change request — every contract the pipeline has, `StructuredContract` — or
// as another feature's run, `FeatureContract`, whose inputs name no change
// request. The two share everything a submission is judged and rendered by
// (`ContractBase`); they differ only in what their tools, gate context and
// renderers are handed.

import type {
  CompletionPart,
  CrFunctionalAreaEntry,
  DroppedFunctionalArea,
  Experiment,
  SavedCompletionView,
  SubmitRejection,
} from '@rogo/api-schemas';
import type { ZodType } from 'zod';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import type { BudgetContinuationOwner } from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type {
  SessionToolResponseLimit,
  SessionToolServer,
} from '../../../agent-execution/core/ports/session-tools.js';
import type { DocumentProfile } from '../../../governance/core/document-driven-governance/profile.js';
import type { FrozenSettings } from '../../../platform/core/domain/settings/frozen.js';
import type { StructuredOutput } from '../domain/activity-output.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import type { RequiredVerificationFact } from '../domain/required-verification-facts.js';
import type { FeatureRunOwner } from '../domain/run-owner.js';
import type { IArtifactPersister } from '../ports/ArtifactPersister.port.js';
import type {
  ReviewProtocolAdapter,
  ReviewProtocolGateContext,
  VerifyingDoer,
} from '../review-protocol/adapter.js';
import type { ReviseBase } from '../review-protocol/revise-base.js';
import type { BudgetContinuationState } from './budget-continuation-state.js';
import type { AsyncCompletionCheck, CompletionCheck } from './completion/completion-check.js';
import type { StepReadyQuestion, StepSeat } from './completion/step-questions.js';
import type { GateFinding } from './gate-findings.js';
import type { AnswersObligations, AttestsObligations } from './obligations.js';
import type { ConsolidateMode, PanelItemRank } from './panel/consolidate-mode.js';
import type { ValidationRecord } from './validation-record.js';
import type { SubmitReader } from './worktree-read.js';

// The persisted shape a structured activity produces. Defined once, in the
// ActivityOutput union (`domain/activity-output.ts`), and re-exported here so
// contract authors import it from the module they already depend on.

// The scenarios a hermetic (Null-host) run can be asked for.
//
// This shares its two words with the design triage's `depth` verdict and is
// NOT that verdict (five-signal-design-triage Phase 3). It names which canned
// payload a contract hands back when no model runs — a test axis, decided by
// the caller, never by a model and never by a routing rule. Reading the two as
// one number is what made `depth` look like it meant something everywhere it
// appeared.
//
// Never 'none': a design always runs, so there is no zero scenario anywhere in
// the pipeline — a hermetic run picks one of these or throws.
//
// `dispute` is a review scenario (obligation-list-review 2.3): a reviewer that
// declares it disputes one owed `must` obligation in its gate's first cycle and
// approves from the second, so the hermetic pipeline exercises a send-back that
// converges. Every contract that does not declare it runs it as `full`
// (`scenarioFor`) — one Null agent carrying it can be put on a whole run.
export type ContractScenario = 'minimal' | 'full' | 'dispute' | 'fix';

export const CONTRACT_SCENARIOS: readonly ContractScenario[] = [
  'minimal',
  'full',
  'dispute',
  'fix',
];

export function isContractScenario(value: unknown): value is ContractScenario {
  return typeof value === 'string' && (CONTRACT_SCENARIOS as readonly string[]).includes(value);
}

// The scenario a contract that does not declare the requested one runs instead: `full` for
// `dispute` and `fix`, none for a depth.
function standInFor(requested: ContractScenario): ContractScenario | null {
  return requested === 'dispute' || requested === 'fix' ? 'full' : null;
}

/**
 * The scenario a contract declaring `declared` runs when `requested` is asked of it: the
 * requested one where declared, else its stand-in where that is declared, else null.
 */
export function scenarioFor(
  requested: ContractScenario,
  declared: readonly ContractScenario[],
): ContractScenario | null {
  if (declared.includes(requested)) return requested;
  const standIn = standInFor(requested);
  return standIn !== null && declared.includes(standIn) ? standIn : null;
}

// What a renderer may know beyond the payload (I — renderers see no ports,
// no activity record, no gate context).
export interface RenderContext {
  // Saved assessment selected by the same output that is persisted; never reassessed by a renderer.
  completion?: SavedCompletionView;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  // True when the run degraded (e.g. validation findings survived the cap) —
  // renderers stamp the documents rather than hiding it.
  degraded: boolean;
  // ISO date, supplied by the host. Renderers that stamp a date — the ADR
  // files a decision-recording activity writes — need one, and a renderer
  // that read the clock itself would stop being a pure function.
  today: string;
  // What the run tried in its experiment workspace so far; absent on a run that has none.
  experiments?: () => readonly Experiment[];
}

export interface ContractToolsInput {
  // The worktree the run happens in — what a tool that EXECUTES something
  // needs (the code reviewer's `run_check`). Tools that only record state
  // ignore it.
  worktreePath: string;
  // Absolute path of this CR's `_rogo` docs dir, the pair `worktreePath` is
  // always handed with (`ArtifactWriteTarget`, `EngineRunContext`). A tool
  // that reads or writes a CR document (`report_step` → `plan.yaml`) needs
  // both and must not recompose either from a path literal.
  crDocsDir: string;
  // Crash-proof home of the draft (ArtifactPersister.mergeOutputData).
  activityRecordId: string;
  // The CR this run belongs to. A tool that publishes a `cr.*` event or bumps
  // the CR's revision (the developer's `report_step`) addresses it by this —
  // told, never sniffed out of the worktree path
  // (`plan-phases-and-steps.md` Design §3).
  changeRequestId: string;
  // The implementation_phase ROW this run belongs to, and the id the SAME
  // phase carries in `plan.yaml` (`P1`, `P2`, …). Both null for a CR-level
  // activity, which has no phase at all. Resolved by the host, because the
  // row → file mapping is by position and a pure tool cannot read it.
  phaseId: string | null;
  planPhaseId: string | null;
  // The persister the tools mirror the draft through — handed in by the
  // engine, never reached through a registry getter (Phase 12).
  persister: IArtifactPersister;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  knownAreaIds?: string[];
  // The limits a tool that runs a repository check holds each command to (the reviewer's
  // `run_check`): the run's own, resolved from its frozen settings by the host. Absent: the
  // settings' defaults.
  verificationLimits?: import('../domain/verification-limits.js').VerificationLimits;
  // The ceiling one tool result is held to on this run's harness (model-step-tools 1.2): a tool
  // that can answer more pages within it. Absent: `DEFAULT_TOOL_RESULT_CHARS`.
  responseLimit?: SessionToolResponseLimit;
}

export interface GateContextInput {
  readonly acceptedCompletions?: readonly import('../doer-reviewer/completion-settlements.js').AcceptedCompletion[];
  readonly treeUnderReview?: import('../doer-reviewer/delivery.js').TreeUnderReview;
  readonly completionInput?: import('../domain/completion-input.js').CompletionInput;
  readonly generation?: number;
  readonly completionPolicy?: import('@rogo/api-schemas').CompletionDeclaration;
  worktreePath: string;
  // Absolute path of this CR's `_rogo` docs dir — the pair `worktreePath` is
  // always handed with. A gate that must read a CR document up front (the
  // developer's step list, out of `plan.yaml`) composes its path from this.
  crDocsDir: string;
  activityRecordId: string;
  // The CR this run belongs to. A gate context that must reach a per-CR
  // setting (design triage's operator level pin) resolves it from here,
  // ONCE, before the run — the same "all gate I/O happens here" rule.
  changeRequestId: string;
  // The phase row this run belongs to and the id that phase carries in
  // `plan.yaml`; both null at CR level. Same facts `ContractToolsInput`
  // gets, for the gate side of the same question.
  phaseId: string | null;
  planPhaseId: string | null;
  // For a contract whose gate reads the record (its own persisted draft).
  persister: IArtifactPersister;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  // Workflow-told facts an activity cannot infer (e.g. planning triage's
  // designWasSkipped — req §12). Told, never sniffed.
  stepParameters: Readonly<Record<string, unknown>>;
  knownAreaIds?: string[];
  // The `_rogo` documents delivered to THIS activity (doc-catalog Phase 3) —
  // the same per-activity profile the prompt rendered, so the conformance
  // gate scores the exact bytes the author saw. Absent when the activity
  // declared no `documents` requirement.
  documentProfile?: DocumentProfile;
  // Who delivered the submission this run judges (design-review-convergence 7.5): a PERSON's
  // committed verdict (`reconcile/contract-finalize.ts`) is exempt from the obligation ledger's
  // verdict and blocking-finding rules, which hold an agent. Absent: an agent.
  submittedBy?: 'agent' | 'person';
  // The review protocol's view of this run (design-review-convergence 8.3): who it is and the round
  // of its gate it belongs to, read by the engine from the gate's stored outputs.
  // A contract that declares `reviewProtocol` keeps it on its gate context for the protocol rule.
  // Absent for a contract without the capability.
  reviewProtocol?: ReviewProtocolGateContext;
  // A doer's revise (obligation-list-review-and-scoped-revision 3.2): the previous accepted
  // delivery it fixes on top of and the failed list, built by the engine before the run
  // (`revise-run.ts`). Every doer contract copies it onto its gate context under `revise`
  // (`revise-base.ts`, `reviseOf`), where the merge and the scope rule read it. Absent: not a
  // revise — the run submits whole.
  revise?: ReviseBase;
  // The run's upstream read by id (plan-review-on-the-shared-doer-reviewer-base 3.2): each accepted
  // delivery it was told, by the activity type its record is of. A gate that reads a level's
  // delivery directly (the developer's requirement-spec source) reads it here, never by recency.
  // Absent: a run told none — the gate reads as before.
  upstream?: UpstreamReads;
}

// What a run of a step is, beside its change request's frozen settings
// (obligation-list-review-and-scoped-revision 3.2): `revise` — the run fixes a failed review round
// on top of its previous delivery (its execute input carries a failed list), so a doer whose
// adapter can `apply` edits is built as its revise variant (`revise-merge.ts`). Absent: a run as
// before.
export interface ContractRunFacts {
  findingProtocol?: 2;
  revise?: boolean;
  testSelection?: string;
}

// The revise variant's marker (`reviseVariantOf`): what a whole submit of the same contract is
// shown — the schema section prints it beside the envelope, as the shape of each part's value.
export interface ReviseVariantMarker {
  wholeAdvertisedSchema: ZodType;
  wholeFileSchema: ZodType;
}

// ── A feature's run ──────────────────────────────────────────────────────────

// Where a feature's run happens: the directory the model works in, and the
// directories it may read but never change (change request intake's pinned
// checkouts). A CR's run has its worktree instead.
export interface RunWorkspace {
  cwd: string;
  readOnlyDirs: string[];
}

// The run facts a contract hands its own step tools from its gate context (model-step-tools 9.5):
// what only that step knows, read off what its gate already holds — the design triage's floors.
// Merged into the run's facts (`CrRunFacts` extends this); a fact named here that a contract does
// not hand is absent, and a tool that needs it is refused at bind time.
export interface ContractStepFacts {
  // The depth floors and the level a triage draft would hoist (`triage_floors`, `floors.ts`).
  readonly triageFloors?: (draft: Record<string, unknown>) => unknown;
}

// Merges a patch into the run's persisted draft. Fail-loud. It is what a
// tool persists its crash-proof draft through: a CR's tools call
// `persister.mergeOutputData(activityRecordId, …)`, a feature's call this,
// which writes the run's `DocumentSink`.
export type DraftWriter = (patch: Record<string, unknown>) => Promise<void>;

// The run's persisted draft, null when there is none yet.
export type DraftReader = () => Promise<Record<string, unknown> | null>;

// What a feature contract's renderer may know beyond the payload — the owner
// it renders for, where a CR's renderer knows the CR's number, slug and title.
export interface FeatureRenderContext {
  owner: FeatureRunOwner;
  degraded: boolean;
  // ISO date, supplied by the host, as for a CR.
  today: string;
}

// `ContractToolsInput` for a feature's run: the owner in place of the CR, the
// workspace in place of the worktree, the draft writer in place of the
// persister and the activity record.
export interface FeatureToolsInput {
  owner: FeatureRunOwner;
  workspace: RunWorkspace;
  mergeDraft: DraftWriter;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  // Facts the owner told the run, never inferred — as for a CR's activity.
  stepParameters: Readonly<Record<string, unknown>>;
  knownAreaIds?: string[];
  // As for a CR's run (model-step-tools 1.2).
  responseLimit?: SessionToolResponseLimit;
}

// `GateContextInput` for a feature's run. It can read the draft too, for a
// contract whose gate reads what was asked, decided or submitted before, as
// `request_intake`'s reads it off the activity record.
export interface FeatureGateContextInput extends FeatureToolsInput {
  readDraft: DraftReader;
}

// The slice of a contract's draft state the host needs after the run: what was
// submitted, and what the tool handlers logged along the way. A TOOL-DRIVEN
// host never writes here — its tools own the log — but a host that makes no
// tool calls at all has to be able to leave the evidence a real run would
// leave, or a gate that reads the tool log can never be satisfied hermetically
// (`nullToolCalls`, below). Same reasoning as `recordRejection`: composed once,
// recorded through this seam by whoever is standing in for the tools.
export interface DraftStateView<TPayload = unknown> {
  submitted(): TPayload | undefined;
  toolCalls(): readonly ContractToolCall[];
  recordToolCall(tool: string, input: Record<string, unknown>): void;
  hydrate(outputData: Record<string, unknown> | null): void;
  draftPatch(): Record<string, unknown>;
  // Every denied submit, in order. On the VIEW rather than on `DraftState`
  // alone because the submit gate is composed once for all contracts
  // (`build-config.ts`) and records through this seam — an activity whose
  // state is its own class (intake's) must record it too, or its retries stay
  // the invisible ones.
  recordRejection(rejection: SubmitRejection): void;
  rejections(): readonly SubmitRejection[];
  // A panel consolidator's disposition of its members' items
  // (_plans/review-panels.md 3.5), kept beside the submission it was accepted
  // with, so the engine re-judges the two together — after a restart too.
  // Only the generic `DraftState` keeps one; a contract whose state is its own
  // class cannot be a consolidator, and a session composed for one refuses it.
  recordPanelDisposition?(disposition: unknown): void;
  panelDisposition?(): unknown;
  // The run's validation record (in-session-doer-validation 5.6): the obligation judge's rounds,
  // the doer's replies to them, the ready-for-review turn's questions and the follow-ups a bound
  // dropped — server-owned, kept on the draft so a restart finds it. Only the generic
  // `DraftState` keeps one; a contract whose state is its own class keeps it in memory only.
  recordCompletionPart?(part: import('@rogo/api-schemas').CompletionPart): void;
  completionPart?(): import('@rogo/api-schemas').CompletionPart | undefined;
  recordValidationRecord?(record: ValidationRecord): void;
  validationRecord?(): ValidationRecord | undefined;
  budgetContinuation?(): BudgetContinuationState | undefined;
  configureBudgetContinuation?(
    owner: BudgetContinuationOwner,
    deadlineAt: number,
    openPlannedSteps: (payload: TPayload) => boolean,
  ): void;
  updateBudgetContinuation?(state: BudgetContinuationState): void;
  finalDeliverable?(): TPayload | undefined;
  acceptedSubmissionPersisted?(): boolean;
  submissionPersisted?(): void;
  beginBudgetSegment?(): void;
}

export interface ContractToolCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface ContractSessionConfig<TPayload = unknown> {
  sessionTools: SessionToolServer;
  state: DraftStateView<TPayload>;
}

// What every contract has, whichever run it takes. TPayload is the submit
// tool's zod-inferred type; TGateCtx is the activity's OWN narrow gate
// context (I — no shared god-context: each activity declares exactly the
// fields its rules read). The last three say what the run hands the contract:
// a CR's facts (`StructuredContract`) or a feature's (`FeatureContract`).
export interface ContractBase<TPayload, TGateCtx, TToolsInput, TGateInput, TRenderContext> {
  // Stable, versioned id stored in `Activity.structuredContract`. A breaking
  // schema change registers a NEW id rather than mutating one.
  id: string; // 'design_triage@1'
  activityType: string; // 'design_triage'
  serverName: string; // 'rogo_design_triage'
  submitTool: string; // 'submit_design_triage'
  schema: ZodType<TPayload>;
  // The schema a STORED payload is read with — a committed `result.json` at
  // finalize, a draft recorded before a deploy changed the shape. It upgrades
  // an old shape (a field that was a string before it became a list) and then
  // holds the payload to `schema`. Absent, `schema` reads both. The submit
  // tool never uses it: a model is never let off writing the new shape.
  storedSchema?: ZodType<TPayload>;
  // Session tools + the draft state that backs them.
  buildTools(input: TToolsInput): ContractSessionConfig<TPayload>;
  // The run tools this step mounts (model-step-tools 1.1): names in the run tool table
  // (`agent-execution/core/run-tools/RunTools.port.ts`), bound per run by the engine with the
  // facts each needs (`CrRunFacts`) and served on this contract's server. Declared on every
  // registered contract, `[]` for none; a name the table does not hold, or a fact the run lacks,
  // refuses the run before it starts.
  stepTools?: readonly string[];
  // The facts this step's own run tools read off its gate context (`ContractStepFacts`), handed
  // to the run tool table beside the engine's. Pure; absent: none.
  stepFacts?(gateContext: TGateCtx): ContractStepFacts;
  // The gate's I/O happens here, ONCE, before the run — everything but what
  // depends on the submitted payload, which `prepareGate` reads. Either way
  // the gate itself stays pure and synchronous.
  buildGateContext(input: TGateInput): Promise<TGateCtx>;
  // The one async step between the schema parse and `gate`, for a fact the
  // gate needs that depends on the PAYLOAD and so cannot be read before the
  // run: the solution design's cited files (design-review-convergence 5.3).
  // Given the parsed payload and the run's gate context, it returns the
  // context to judge THIS payload with — the same one, extended with what it
  // read. It reads and never judges: whatever it cannot read it leaves "not
  // checked" for the gate to skip, never "passed" and never a denial.
  // Awaited before `gate` (and `gateFindings`) wherever a payload is judged:
  // the submit tool's gate (`gateSubmit`) and the engine's judgement of every
  // submission (`judgeSubmission` — a live submit's re-judgement, file mode,
  // finalize, a recorded draft), so the two never judge on different facts.
  // A hook that throws is logged and the payload judged with the context
  // unextended. Absent = `gate` judges `buildGateContext`'s context as it is.
  // `reader`: this submit's worktree reader, when the judgement has a worktree
  // — the hook reads through it, so its files and the capability-level
  // evidence reads (in-session-doer-validation 1.1) share ONE file cap per
  // submit; it is handed in after the `must` answers' evidence was read.
  // Absent: the hook reads on its own, or not at all.
  prepareGate?(payload: TPayload, ctx: TGateCtx, reader?: SubmitReader): Promise<TGateCtx>;
  // The contract's own lossless repairs to a submitted payload, applied before
  // `schema` parses it (pipeline-efficiency #1): a value the model wrote in a
  // form that converts to the right one without guessing — an anchor spelled
  // with its file's `.md` — or a field Rogo already knows and fills itself.
  // The generic shape repairs every contract gets (`shape-repair.ts`: JSON in
  // a string, a null optional, one string for a list of one) run first, so
  // this sees parsed values. What it returns is what the gate judges and the
  // draft records, so a repair is never only cosmetic. PURE and SYNC like
  // `gate`; a value it cannot repair it leaves alone, for the schema to refuse
  // with the reason the model needs.
  normalise?(raw: Record<string, unknown>, ctx: TGateCtx): Record<string, unknown>;
  // The payload the MODEL is asked for: `schema` minus the fields `normalise`
  // fills — an acceptance criterion's positional id, a registry derived from
  // the recorded decisions. The two are a pair: whatever `normalise` fills is
  // absent here, so the model is never asked to type what Rogo already holds.
  // It is what the prompt's output-schema section shows (tool mode) and what
  // the submit tool advertises. Stored payloads keep `schema`, and so does a
  // hand-written `result.json`, which never passes through `normalise`.
  // Absent = `schema`.
  advertisedSchema?: ZodType;
  // The payload a PERSON writing the deliverable file is shown (file mode: an
  // `instructions.md` asks for a `result.json`). A file is read without
  // `normalise`, so file mode cannot show `advertisedSchema`; this is `schema`
  // with fields the stored schema keeps optional — so payloads recorded before
  // they existed still parse — shown as required, because the gate demands
  // them of every new submission (the solution design's high-level design,
  // _plans/high-level-design/plan.md 6.1). It only changes what is SHOWN: the
  // file is still read with `storedSchema ?? schema` and judged by `gate`.
  // Absent = `schema`.
  fileSchema?: ZodType;
  // The ids a submit must quote, told to the model up front: a section of the
  // user message, rendered from the same prior outputs `buildGateContext`
  // derives them from, so the prompt lists exactly the values the gate checks
  // against (pipeline-efficiency #1). A valid set the model cannot see is one
  // it learns a refused submit at a time — the design reviewer's anchors and
  // must-answer ids were. PURE; null or absent = no section.
  //
  // `run` is what the run was told beside its prior outputs — the activity type it runs as and
  // the step's workflow-told parameters (`AgentContext.stepParameters`: the assurance level,
  // the concern lenses a round left out) — so a brief can say who else reviews this round
  // (design-review-convergence 6.1). The activity type labels the run; it never decides
  // whether a section renders.
  promptBrief?(
    priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
    run: PromptBriefRun,
  ): string | null;
  // PURE, SYNC submit gate — the beyond-zod coherence rules. Returns the
  // corrective-deny reason, or null to allow. Gates never persist (S), and
  // never read: what they judge is in `ctx`, from `buildGateContext` and,
  // when the contract has one, `prepareGate`.
  gate(payload: TPayload, ctx: TGateCtx): string | null;
  // The same judgement as `gate`, typed: one `{ code, reason }` per finding,
  // `code` the rule's stable name (design-review-convergence 1.1). `gate`'s
  // prose stays the corrective message; these are what a refusal's record and
  // its `submit.rejected` event count by. Asked only once `gate` has refused,
  // so it must refuse on exactly the payloads `gate` does — build both from
  // one findings function (`gate-findings.ts`). Absent = the refusal is
  // recorded under the generic `GATE_REFUSED_CODE`.
  gateFindings?(payload: TPayload, ctx: TGateCtx): readonly GateFinding[];
  // A contract whose gate rules read the DRAFT (what was asked, decided,
  // previously submitted) binds the live draft into its gate context here;
  // the composer calls it once, right after buildTools, before the first
  // gate runs (architecture-review Phase 12 — the request intake).
  bindDraft?(ctx: TGateCtx, state: DraftStateView<TPayload>): void;
  // Called once, after the draft is hydrated, before the host is asked for a
  // submission. The ONE seam that can tell a NEW run from a Temporal RETRY of
  // the same one — a retry's draft already carries its tool calls, a new
  // run's is empty. The developer uses it to put its phase's steps back to
  // `pending` (`plan-phases-and-steps.md` invariant 7); nothing else needs
  // it, so it is optional and the engine ignores its absence.
  onRunStart?(input: TToolsInput, state: DraftStateView<TPayload>): Promise<void>;
  onAccepted?(input: TToolsInput, payload: TPayload): Promise<void>;
  // What decides a headless run is FINISHED beyond the base set every activity
  // gets (`completion/base-checks.ts`), run when the model ends its turn. A
  // finding goes back to the SAME session as the next prompt. Absent = the base
  // set only. A gate judges a payload; a completion check judges whether the
  // run is done — a rule belongs in exactly one of them.
  completionChecks?: readonly CompletionCheck<TPayload, TGateCtx>[];
  // The activity's I/O completion checks (the worktree, a command), asked at
  // the end of a turn once every pure check has passed. Absent = none.
  ioCompletionChecks?: readonly AsyncCompletionCheck<TPayload, TGateCtx>[];
  // PURE renderers — payload → document set (S: renderers never validate).
  //
  // They receive the activity's OWN gate context alongside the presentation
  // context, because some documents legitimately report something the payload
  // cannot contain: planning triage's coverage section needs the requirement
  // universe, which lives upstream. This is not a god object — TGateCtx is the
  // narrow, activity-declared shape from `buildGateContext`, already assembled
  // before the run, and the renderer still performs no I/O and no validation.
  render(payload: TPayload, ctx: TRenderContext, gateCtx: TGateCtx): AgentArtifact[];
  // The depth scenarios this contract participates in (req §15). The
  // conformance suite iterates exactly these.
  scenarios: ContractScenario[];
  // Canned payloads for the hermetic path, one per declared scenario. MUST
  // pass gate() — enforced by the shared conformance test (L). The gate
  // context the payload will be judged against is handed in, so a canned
  // answer can agree with the world it lands in (a canned plan covers the
  // requirements the intake actually recorded) instead of assuming one.
  nullPayload(scenario: ContractScenario, ctx: TGateCtx): TPayload;
  // The tool calls the canned run "made", recorded into the draft before the
  // payload is judged. Only a contract whose gate READS the tool log needs it —
  // `developer@1`, whose `steps_unreported` rule refuses a submission until
  // every planned step is settled, and counts a `report_step` call as settling
  // one (the submission's own `steps` are the other way).
  //
  // Without this a canned payload cannot pass a gate that asks about tool
  // calls, however correct the payload is: the Null host makes none, so the
  // hermetic pipeline blocks at the first phase with a planned step and every
  // e2e spec waiting for `completed` times out. It is declared HERE, beside
  // `nullPayload`, for the same reason that is: the contract owns what a canned
  // run of itself looks like, and the engine never learns what `report_step`
  // means.
  nullToolCalls?(scenario: ContractScenario, ctx: TGateCtx): ContractToolCall[];
  // Payload + gate context → the persisted output, routing fields hoisted.
  toOutput(payload: TPayload, ctx: TGateCtx): StructuredOutput;
  // Pure presentation of the same prepared assessments toOutput retains.
  preparedCompletion?(ctx: TGateCtx): CompletionPart | undefined;
  // Only for activities that accumulate state across turns: the crash-proof
  // draft schema hydrated from outputData.
  draftSchema?: ZodType;
  // Tool allow/deny lists for the hosting run. Wire names included.
  allowedTools: string[];
  disallowedTools: string[];
  // Whether this contract's run is allowed to CHANGE the worktree (a
  // feature's run: its workspace).
  //
  // Absent (the default) is read-only: the activity judges code and code
  // renders the documents, so the contract denies Write/Edit/Bash through
  // `READ_ONLY_DISALLOWED_TOOLS` and the conformance suite holds it to that.
  // `true` says the deliverable IS the worktree — the developer — and the
  // suite checks the opposite property instead: that the write tools really
  // are on the surface, and that nothing quietly took them away.
  //
  // It is DECLARED rather than sniffed from the tool lists, because "this
  // activity may write to the repository" is a decision that should be
  // reviewable as one line in a diff, not inferred from an array.
  writesWorktree?: boolean;
  // What makes the activity panel-capable (_plans/review-panels.md): the items a member's
  // payload raises, each member's payload as the consolidator is shown it, and who
  // revises. Declared, never sniffed — a panel on an activity whose contract has none is
  // refused. No contract declares it today: a review runs one reviewer
  // (obligation-list-review-and-scoped-revision 5.2), and the machinery stays dormant for a
  // producer panel (`_plans/design-panel.md`). Absent = a single agent only.
  consolidate?: ConsolidateMode;
}

// The contract every structured activity of a change request registers.
export interface StructuredContract<TPayload = unknown, TGateCtx = unknown>
  extends ContractBase<TPayload, TGateCtx, ContractToolsInput, GateContextInput, RenderContext> {
  // Which run it takes. Absent is an activity of a change request — every
  // contract the pipeline has; the engine refuses to run it for a feature.
  recordedCompletion?: import('../doer-reviewer/recorded-check-completion.js').RecordedCompletionCapability<TPayload>;
  runs?: 'activity';
  // Only this declared CR authoring capability may reserve another headless segment.
  // The accepted, normalized whole payload is judged, including a revise envelope's merge.
  budgetContinuation?: { openPlannedSteps(payload: TPayload, gateContext: TGateCtx): boolean };
  // Other activity types this same contract backs (review-levels Phase 5).
  // A review LEVEL is a different reviewer and a different evidence bar, not
  // a different deliverable, so `design_review_l2` and the concern reviewers
  // all submit `design_review@1`. Listed here because the conformance suite
  // checks a PROMPT per activity type — each level has its own — and one
  // `activityType` field could only name the first.
  alsoServes?: string[];
  // The obligation ledger's two capabilities (design-review-convergence 7.2–7.6). Declared,
  // never sniffed from a schema or an activity type: they are what the submit gate appends the
  // ledger rule by (`obligations.ts`), what tells an activity's prompt it owes answers or
  // attestations (`contractAnswersObligations` / `contractAttestsObligations`), and what stamps
  // the list on a doer's output.
  //
  // A doer answers every `must` / `explain` obligation on the list built from its delivered
  // documents. An activity without it (the triages) is told only to work within the documents
  // (pipeline-efficiency #12c).
  answersObligations?: AnswersObligations<TPayload, TGateCtx>;
  // A reviewer attests every `must` / `explain` obligation on its producers' stamped lists, and
  // is held to a verdict that agrees with what it disputed.
  attestsObligations?: AttestsObligations<TPayload, TGateCtx>;
  // Set on a reviewer built for a change request that froze `review-and-ship.recheckScope` at
  // `failed` (obligation-list-review-and-scoped-revision 4.3, `withRecheckScope` in `for-run.ts`):
  // the engine hands an agent's run the confirms it carries from earlier rounds of its gate run
  // (`review-protocol/recheck.ts`), and only `missingRule` owes less by them. Absent: `all` — the
  // registered contract, a person's committed verdict, every reader of stored data.
  recheckScope?: 'failed';
  // Set beside `recheckScope: 'failed'` on a reviewer built for a change request that froze
  // `review-and-ship.tickLapse` at `obligation` (design-levels-adoption 2.4): each confirm row is
  // stamped with its obligation's own digest (`obligationDigest`), and the tick carries while that
  // obligation is unchanged — an added obligation unticks only itself. Absent: the list digest
  // binds every tick of a producer (a change request frozen before 2.4).
  tickLapse?: 'obligation';
  // A reviewer at a later gate that reads the upstream gates' verdict record (verified-review-
  // cycle 7.1, `review-protocol/settled-upstream.ts`): an item an earlier gate settled — a `must`
  // confirmed at its approving round, on determinable evidence, nothing it rests on changed — is
  // shown settled, owed no row, and a dispute of it is refused. Since plan-review-on-the-shared-
  // doer-reviewer-base 3.5 a run told its upstream by id reads it by its level's declaration
  // (`readsSettledUpstream`: every reviewer whose level builds on another), whatever this says; this
  // is the answer for a run told none (a legacy input): absent, every item is judged here.
  readsUpstreamVerdicts?: true;
  // The review protocol (design-review-convergence 8.1–8.3): how this payload carries the
  // messages between a doer and its reviewers — a doer's decisions and the parts a revise edits,
  // a reviewer's findings and attestations. Declared like the ledger's capabilities: it is what the
  // submit gate appends the protocol rule by (`obligations.ts` `judgeGate`), what the engine reads
  // a gate's history and files follow-ups with, and what the cycle brief is rendered for. Absent:
  // the contract takes no part in a gate's protocol.
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
  verification?: VerifyingDoer;
  // Enrich a doer's exact revise base before any run resets mutable progress. Shared by the
  // prompt and the completion gate; absent on contracts with no additional failed entries.
  prepareRevise?(
    input: Pick<
      GateContextInput,
      | 'changeRequestId'
      | 'worktreePath'
      | 'crDocsDir'
      | 'phaseId'
      | 'planPhaseId'
      | 'upstream'
      | 'completionPolicy'
    > & {
      revise: ReviseBase;
    },
  ): Promise<ReviseBase>;
  // The "ready for review?" turn (design-review-convergence 8.8): a doer (`answersObligations`, a
  // doer `reviewProtocol`) or a reviewer (`attestsObligations`, a reviewer `reviewProtocol`) is
  // asked once, after its first accepted submit, whether it is ready to be reviewed on it
  // (`completion/ready-for-review.ts`). `false` turns it off for this contract — when the run
  // audit (`review.ready_check@2`) shows it rarely catches what the reviewer would. Absent: on
  // wherever the capabilities are.
  readyForReview?: false;
  readyQuestionsOf?(payload: TPayload, seat: StepSeat): readonly StepReadyQuestion[];
  selfReview?: import('./completion/self-review.js').SelfReview;
  revises?: import('./completion/revision-checks.js').RevisesWork;
  // True on a contract whose step may ask the Run Analysis Service about earlier runs
  // (`ask_about_runs`, run-analysis-service 8.2). Declared like `attestsObligations`; the engine adds
  // the tool only when it was handed `RunQuestions` (`RUN_ASK_TOOL=on`).
  asksAboutRuns?: true;
  // True on a contract whose read tools also reach the other repositories its intake read, each
  // under `_repositories/<name>/`.
  readsSiblings?: true;
  // The payload a PERSON's one-click verdict amounts to, for a contract whose
  // deliverable is fully determined by `{outcome, comments}`.
  //
  // A structured step assigned to a human is otherwise delivered by writing
  // `result.json` by hand (the editor path) or through a bespoke structured
  // route (the design review's). That is right for a verdict with anchors,
  // conditions and answered questions. It is absurd for the merge gate, whose
  // whole deliverable is approve-or-reject plus what must change — the same
  // two things the ticket surface already asks for. Declaring this is what
  // lets one activity be a real contract for an agent and a button for a
  // person, and still leave the SAME record either way (machinery §5.2).
  //
  // Absent means the contract has no faithful one-click form, and the human
  // path asks for the file instead. Never called for `abandoned`, which is a
  // marker rather than a result.
  humanPayload?(verdict: { outcome: 'approved' | 'rejected'; comments: string | null }): TPayload;
  // How a stored payload of this contract reads in a gate's round-by-round
  // history (`core/gate-history`, _plans/gate-cycle-history.md) — facts only,
  // a few lines. Absent = the generic digest (`summary` / `decision` /
  // `comments`, first sentence each).
  historyDigest?(payload: TPayload, ctx: HistoryDigestContext): HistoryDigest;
  // What a REJECTION in this contract asks its producer to change, one entry per ask — a
  // finding, a must-fix, a question — for the gate comment ledger (`core/decide/gate-ledger`,
  // _plans/jev/jev-pilots-implementation.md 5.1). A finding the L3 refuter killed is no ask.
  // Absent = the ledger reads the payload's `comments` / `summary` as prose.
  reviewAsks?(payload: TPayload, ctx: ReviewAskContext): ReviewAsk[];
  // The same contract built for one change request's frozen settings
  // (_plans/settings-registry/settings-registry.md, 5.1 / 5.2a): `schema`, `advertisedSchema` and
  // `buildTools` rebuilt from the values that drive what is submitted — the submit schema, the
  // advertised tool schema and so the prompt's schema section. Everything that reads STORED data
  // (`storedSchema`, `render`, `toOutput`, `consolidate`) stays as registered: stored readers
  // keep a fixed ceiling (decision 5). PURE: returns `this` when the values equal the defaults,
  // and never mutates this object or the registry. Absent = the contract takes no setting; it is
  // reached through `contractForRun`, never called directly by a run.
  //
  // `run`: what this run is (`ContractRunFacts`) — a doer's revise is built as its revise variant
  // (obligation-list-review-and-scoped-revision 3.2): the advertised tool schema, the file schema
  // and the submit tool take the revise envelope. A contract without a doer adapter that can
  // `apply` ignores it.
  forSettings?(
    frozen: FrozenSettings | null,
    run?: ContractRunFacts,
  ): StructuredContract<TPayload, TGateCtx>;
  // Set on a doer's revise variant only (`reviseVariantOf`): its submit is the revise envelope,
  // merged onto the gate context's base (`mergeRevise`). Absent on every other contract.
  revise?: ReviseVariantMarker;
  // The hermetic revise (the Null host, obligation-list-review-and-scoped-revision 3.2): what a
  // canned doer submits on a revise — an envelope that edits only the part a failed entry names.
  // Absent: the canned run resubmits `nullPayload` whole.
  nullRevise?(scenario: ContractScenario, ctx: TGateCtx): Record<string, unknown> | null;
  // The CR functional area list an accepted submit leaves (_plans/mvp-rework/15-functional-domain-
  // gates.md): the engine writes it as the CR's next revision, `revisedBy` this activity type, on a
  // CR with a list (gated), and re-renders `assessment/areas.md`. Null: this submit revises
  // nothing (a design stored before the list). Absent: the contract never revises the list.
  functionalAreaListOf?(
    payload: TPayload,
    ctx: TGateCtx,
  ): { entries: CrFunctionalAreaEntry[]; dropped: DroppedFunctionalArea[] } | null;
  // What a canned (Null) run does in the worktree before its payload is built (15): the Null
  // developer writes the functional areas its phase creates with `write_functional_area`'s
  // writer, so the hermetic pipeline proves the coder's tool. Run by the Null host only, before
  // `nullPayload`. Absent: a canned run writes nothing.
  nullPrepare?(scenario: ContractScenario, ctx: TGateCtx, run: NullPrepareRun): Promise<void>;
  nullRevision?(
    scenario: ContractScenario,
    ctx: TGateCtx,
    run: NullRevisionRun,
  ): Promise<Record<string, unknown> | null>;
}

// What `nullPrepare` is told of the run it prepares.
export interface NullPrepareRun {
  worktreePath: string;
  changeRequestId: string;
  crNumber: number;
  activityRecordId: string;
}

export interface NullRevisionRun extends NullPrepareRun {
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
}

// What a run was told beside its prior outputs, as `promptBrief` reads it.
export interface PromptBriefRun {
  reviewAndDoProducer?: string;
  definition?: import('../domain/definition-snapshot.js').DefinitionSnapshot | null;
  stepKey?: string;
  // The activity type this run executes as — one the contract serves.
  activityType: string;
  // The step's workflow-told parameters; `{}` when the step seeded none.
  stepParameters: Readonly<Record<string, unknown>>;
  // The implementation_phase row the run belongs to; null at change-request scope. Absent: not
  // told (a caller from before final-review-sends-fixes-to-developer 2.1).
  phaseId?: string | null;
  // Whether the run is a revise (it was handed a failed list). Absent: not told.
  revise?: boolean;
  // The panel seat this run holds, as its agent context tells it; absent for a
  // single agent's run (design-review-convergence 8.6 — the reviewer roster).
  panel?: PromptBriefPanelSeat;
  // The repository's required verification scripts (`AgentContext.requiredVerification`): the
  // planner's brief names them as run outside the developer (developer-loop-speed-and-judge-
  // convergence 5.2). Absent when the repository requires none.
  requiredVerification?: readonly RequiredVerificationFact[];
}

// A panel run's seat: a member knows its own key only (the workflow tells it no
// more); the consolidator knows every member's.
export type PromptBriefPanelSeat =
  | { role: 'member'; key: string }
  | { role: 'consolidator'; memberKeys: readonly string[] };

export interface ReviewAskContext {
  // As in `HistoryDigestContext`: the finding ids the refuter killed in the same round.
  refutedIds: ReadonlySet<string>;
}

// One thing a rejecting review asks for, facts only (`reviewAsks`).
export interface ReviewAsk {
  // Where it points, as the reviewer wrote it (`src/retry.ts:14`, `design#approach`, `P2`); null
  // when nowhere in particular.
  at: string | null;
  // The part of `at` a revision does not move — a file, not its line — which keys the ask with its
  // text, so the same ask raised again at a shifted line is the same ask.
  anchor: string | null;
  // The repository file the ask cites, when it cites one: its diff is the evidence.
  file: string | null;
  // The reviewer's weight on it (`must_fix`, `question`, `blocking`, …); null when it has none.
  weight: string | null;
  // The id the reviewer's payload gives it (a comment's, a finding's, an issue's) — unique within
  // that one payload. Null for an ask read out of prose.
  id: string | null;
  // `weight` on the one scale every review shares, the `severity.md` scale (`must_fix` →
  // blocker, `question` → major, `nit` → note). Null for an ask read out of prose.
  rank: PanelItemRank | null;
  // What it asks, one fact per entry.
  facts: string[];
  // What the reviewer pointed at: the quoted code, its evidence, the condition it names.
  evidence: string[];
}

// The contract a feature registers to run a model under its own record
// (chunk 4b; change request intake's `cr_intake@1` is the first). Its tools,
// gate context and renderers are handed the owner and the workspace, never a
// change request; what it delivers is written through the run's
// `DocumentSink`. The gate, the repair, the submit handling and the audit
// facts are the ones a CR's contract gets.
export interface FeatureContract<TPayload = unknown, TGateCtx = unknown>
  extends ContractBase<
    TPayload,
    TGateCtx,
    FeatureToolsInput,
    FeatureGateContextInput,
    FeatureRenderContext
  > {
  runs: 'feature';
  // As a change request's contract states it.
  asksAboutRuns?: true;
}

// `digest`: the lines a reader needs to know what happened. `full`: every
// comment as the reviewer wrote it — the newest round, which is the ask.
export type HistoryDetail = 'digest' | 'full';

export interface HistoryDigestContext {
  detail: HistoryDetail;
  // Finding ids the L3 refuter killed in the same round. A killed finding is
  // shown as refuted and is not an ask.
  refutedIds: ReadonlySet<string>;
}

export interface HistoryDigest {
  // After `<activityType>: ` on the entry's first line — the verdict, or what
  // was delivered.
  headline: string;
  // The whole entry on one line, for a round the size bound collapsed
  // (`REVISE (2 findings)`, `reported 3 files`).
  oneLine: string;
  // Indented under the headline. May be empty.
  lines: string[];
}

// `mcp__<serverName>__<toolName>` — the wire name a hosted tool answers to.
export function toolWireName(serverName: string, toolName: string): string {
  return `mcp__${serverName}__${toolName}`;
}

export type { StructuredOutput } from '../domain/activity-output.js';
