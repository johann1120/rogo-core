import type {
  ISubmissionWaivers,
  SubmissionWaiverOptions,
} from '../ports/SubmissionWaivers.port.js';
import { serializeBudgetDraft } from './budget-draft-mutation.js';
// Shared assembly (machinery §1.2/§1.5): contract + gate context → the exact
// `{ sessionTools, hooks, allowedTools, disallowedTools, state }` a host hands
// to the runner seam.
//
// Why the gate hook is composed HERE and not inside a contract's own
// `buildTools`: gate context is assembled asynchronously from ports before the
// run (§1.3), while `buildTools` is sync and knows nothing about I/O. What
// depends on the payload itself is read by the contract's `prepareGate`,
// awaited here before the gate, so the gate stays pure and sync. Keeping
// the wiring in one place means every activity's submit gate behaves
// identically — zod violations and coherence violations both reach the model
// as ONE corrective deny, byte-for-byte the intake pattern
// (`core/intake/assessment/tools.ts:271-286`).

import { type SubmitRejection, schemaIssuePath, schemaIssuesOf } from '@rogo/api-schemas';
import type { ZodType } from 'zod';
import type { $ZodIssue as ZodIssue } from 'zod/v4/core';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import {
  CarriedItemRefusalError,
  GateDefectError,
  type SessionToolContext,
  type SessionToolDefinition,
  type SessionToolResponseLimit,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { compileAreaIndex } from '../../../governance/core/code-map-driven-governance/area-map.js';
import type { EvidenceReads } from '../../../governance/core/obligation-ledger/evidence-reads.js';
import { getLogger } from '../../../logger.js';
import type {
  CitationSources,
  KnownFactText,
  Listing,
  LookupRequest,
  SourceEntry,
} from '../../../shared/core/domain/citation/index.js';
import { pathsToRead, sourceEntryOf } from '../../../shared/core/domain/citation/index.js';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { FeatureRunOwner } from '../domain/run-owner.js';
import type { PersonAskLatch } from '../human-loop/asks/tool.js';
import type { IArtifactPersister } from '../ports/ArtifactPersister.port.js';
import type { ReviseScopeContract } from '../review-protocol/revise-scope-rule.js';
import { withReviseWork } from '../review-protocol/revise-scope-rule.js';
import { advertisedSubmitShape } from './advertised-shape.js';
import { BUDGET_CONTINUATION_KEY } from './budget-continuation-state.js';
import { withClaimChallengeVerdicts } from './claim-challenges.js';
import {
  claimFactsOf,
  knownFactTextsOn,
  resolveClaimFacts,
  withClaimFacts,
} from './claim-facts.js';
import { type CheckedClaim, checkClaims, claimsToCheckOf } from './claim-rule.js';
import {
  documentScriptResultsAt,
  WORK_REVISION_MAX_FILES,
} from './completion/document-script-check.js';
import type {
  ContractSessionConfig,
  ContractToolsInput,
  DraftStateView,
  DraftWriter,
  FeatureContract,
  FeatureRenderContext,
  FeatureToolsInput,
  RenderContext,
  RunWorkspace,
  StructuredContract,
} from './contract.js';
import type { DraftState } from './draft-state.js';
import { withFindingClaimVerdicts } from './finding-claim-rule.js';
import { acceptedSubmitCount, carriedRefusalItems, recordedGateDefect } from './gate-defect.js';
import { uniqueCodes } from './gate-findings.js';
import type { GateRefusal, SubmittedWork } from './obligations.js';
import {
  evidenceReadsOf,
  outputOf,
  refusalOf,
  withEvidenceContents,
  workListingWanted,
} from './obligations.js';
import {
  type Consolidation,
  DISPOSITION_FIELD,
  type Disposition,
  dispositionCallSchema,
  dispositionFindings,
  dispositionRefusalOf,
  parseDisposition,
  splitDisposition,
  withDispositionHint,
} from './panel/disposition.js';
import { shapeHint } from './rejection-hint.js';
import {
  judgeSubmission,
  normalizeCandidate,
  type SubmissionCandidate,
  type SubmitGateContract,
  submissionCandidate,
} from './submission-judgement.js';
import type { DocumentCheckEntry, ValidationRecord } from './validation-record.js';
import type { SubmitReader, WorktreeFileRead } from './worktree-read.js';
import {
  createSubmitReader,
  listWorkFiles,
  MAX_CITED_FILES,
  MAX_CLAIM_FILES,
  readWorktreeFiles,
} from './worktree-read.js';
import { snapshotWorktree } from './worktree-snapshot.js';

export interface ComposeContractSessionInput<TPayload, TGateCtx> {
  submissionWaivers?: ISubmissionWaivers;
  // The run's harness's tool-result ceiling (model-step-tools 1.2), handed to `buildTools`.
  responseLimit?: SessionToolResponseLimit;
  contract: StructuredContract<TPayload, TGateCtx>;
  activityRecordId: string;
  worktreePath: string;
  // Passed straight through to `buildTools` — see `ContractToolsInput`.
  crDocsDir: string;
  changeRequestId: string;
  phaseId: string | null;
  planPhaseId: string | null;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  gateContext: TGateCtx;
  // The one persister every tool and the submit projection write through.
  persister: IArtifactPersister;
  knownAreaIds?: string[];
  // Handed on to `buildTools` — see `ContractToolsInput.verificationLimits`.
  verificationLimits?: ContractToolsInput['verificationLimits'];
  // What the contract's renderers need to name the CR. Supplied by the host
  // (both have it) so the submit seam can project the deliverable the moment
  // it is submitted — see `projectDeliverable`.
  renderContext: RenderContext;
  // Called once per REFUSED submit, after the rejection is recorded on the
  // draft and before the denial reaches the model. It exists so the engine can
  // emit `submit.rejected` from the one place both hosts share: a live session
  // never runs `runActivity`, so an emission hung off the engine's own return
  // path would record a headless run's rejections and silently miss every
  // interactive one. `attempt` is 1-based within the activity record.
  onRejection?: RejectionObserver;
  // A panel consolidator's run (_plans/review-panels.md 3.5): its members'
  // items, bound once. The submit tool then advertises a `disposition` beside
  // the payload, and the gate holds it to the disposition rule. Absent for
  // every other run, whose session is exactly what it was.
  consolidation?: Consolidation;
  // Called with every submission's checked claims, as the gate judged them, accepted or refused
  // (verified-review-cycle 10.1: a claim a document refuted is proposed as a known fact). Never
  // decides anything; awaited, and it must not throw. Absent: nothing is told.
  onClaimsChecked?: ClaimsObserver;
}

/** One judged submission's checked claims. */
export type ClaimsObserver = (checked: readonly CheckedClaim[]) => Promise<void>;

type RejectionObserver = (rejection: SubmitRejection, attempt: number, reason: string) => void;

// `ComposeContractSessionInput` for a feature's run (chunk 4b): the owner and
// its workspace in place of the CR and its worktree, and the draft written
// through `mergeDraft` (the run's `DocumentSink`) in place of the persister
// and the activity record.
export interface ComposeFeatureSessionInput<TPayload, TGateCtx> {
  contract: FeatureContract<TPayload, TGateCtx>;
  // As for a CR's run (model-step-tools 1.2).
  responseLimit?: SessionToolResponseLimit;
  owner: FeatureRunOwner;
  workspace: RunWorkspace;
  mergeDraft: DraftWriter;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  stepParameters: Readonly<Record<string, unknown>>;
  gateContext: TGateCtx;
  knownAreaIds?: string[];
  renderContext: FeatureRenderContext;
  // As for a CR: once per refused submit. `attempt` is 1-based within the run.
  onRejection?: RejectionObserver;
}

// `TToolsInput` is what `buildTools` was handed: a CR's `ContractToolsInput`
// or a feature's `FeatureToolsInput`.
export interface ComposedContractSession<TPayload, TToolsInput = ContractToolsInput> {
  // The accepted submit's prepared facts, held by the gate's existing onAccepted observer.
  acceptedGateContext?(): unknown;
  sessionTools: ContractSessionConfig<TPayload>['sessionTools'];
  state: DraftStateView<TPayload>;
  // The exact input `buildTools` was handed, kept so the engine can pass the
  // same facts to `onRunStart` without recomposing them.
  toolsInput: TToolsInput;
  // The BUILT-IN tools actually loaded for the run — the contract's
  // `allowedTools` minus its `mcp__` wire names (hosted tools arrive through
  // mcpServers, not the built-in set). This is what restricts the surface;
  // see the note on `tools` in HeadlessAgentRunner.port.ts.
  tools: string[];
  allowedTools: string[];
  disallowedTools: string[];
  // The run's ask of the person (05-asking-the-person), when it was offered `ask_person`: the
  // host ends a headless run on it.
  personAsk?: PersonAskLatch;
}

// A contract's `allowedTools` mixes built-in names ('Read') with hosted wire
// names ('mcp__design_triage__submit'). Only the built-ins belong in `tools`.
export function builtInTools(allowedTools: readonly string[]): string[] {
  return allowedTools.filter((name) => !name.startsWith('mcp__'));
}

export function composeContractSession<TPayload, TGateCtx>(
  input: ComposeContractSessionInput<TPayload, TGateCtx>,
): ComposedContractSession<TPayload> {
  const { contract, gateContext } = input;
  const toolsInput: ContractToolsInput = {
    worktreePath: input.worktreePath,
    crDocsDir: input.crDocsDir,
    activityRecordId: input.activityRecordId,
    changeRequestId: input.changeRequestId,
    phaseId: input.phaseId,
    planPhaseId: input.planPhaseId,
    persister: input.persister,
    priorOutputs: input.priorOutputs,
    ...(input.knownAreaIds !== undefined && { knownAreaIds: input.knownAreaIds }),
    ...(input.verificationLimits !== undefined && { verificationLimits: input.verificationLimits }),
    ...(input.responseLimit !== undefined && { responseLimit: input.responseLimit }),
  };
  return composeSession({
    contract,
    toolsInput,
    config: contract.buildTools(toolsInput),
    gateContext,
    mergeDraft: (patch) => input.persister.mergeOutputData(input.activityRecordId, patch),
    logFields: { activityRecordId: input.activityRecordId },
    render: (payload) => contract.render(payload, input.renderContext, gateContext),
    onRejection: input.onRejection,
    consolidation: input.consolidation,
    // The evidence a submission cites is read from the CR's worktree — the
    // tree its gate context's snapshot was taken of.
    changeRequestId: input.changeRequestId,
    worktreeRoot: input.worktreePath,
    onClaimsChecked: input.onClaimsChecked,
    ...(input.submissionWaivers !== undefined && { submissionWaivers: input.submissionWaivers }),
  });
}

// The same composition for a feature's run. Only what the tools are handed
// and where the draft goes differ; the submit gate, its rejection record and
// the deliverable projection are the CR's own.
export function composeFeatureSession<TPayload, TGateCtx>(
  input: ComposeFeatureSessionInput<TPayload, TGateCtx>,
): ComposedContractSession<TPayload, FeatureToolsInput> {
  const { contract, gateContext } = input;
  const toolsInput: FeatureToolsInput = {
    owner: input.owner,
    workspace: input.workspace,
    mergeDraft: input.mergeDraft,
    priorOutputs: input.priorOutputs,
    stepParameters: input.stepParameters,
    ...(input.knownAreaIds !== undefined && { knownAreaIds: input.knownAreaIds }),
    ...(input.responseLimit !== undefined && { responseLimit: input.responseLimit }),
  };
  return composeSession({
    contract,
    toolsInput,
    config: contract.buildTools(toolsInput),
    gateContext,
    mergeDraft: input.mergeDraft,
    logFields: { ownerFeature: input.owner.feature, ownerId: input.owner.id },
    render: (payload) => contract.render(payload, input.renderContext, gateContext),
    onRejection: input.onRejection,
    // A feature's run is never on a panel.
    consolidation: undefined,
    // A feature's run has a workspace, not a worktree, and no feature
    // contract answers or attests obligations: nothing is read.
    worktreeRoot: undefined,
    onClaimsChecked: undefined,
  });
}

// What the composition reads off a contract — the members a CR's and a
// feature's contracts share.
type ComposedContract<TPayload, TGateCtx> = SubmitGateContract<TPayload, TGateCtx> &
  Pick<
    StructuredContract<TPayload, TGateCtx>,
    'bindDraft' | 'toOutput' | 'allowedTools' | 'disallowedTools'
  >;

// The composition itself, once for both runs. `config` is what the contract's
// `buildTools` returned for `toolsInput`; `mergeDraft` is where the draft is
// persisted; `logFields` name the run in the log lines this writes; `render`
// is the contract's renderer bound to its render and gate contexts.
function composeSession<TPayload, TGateCtx, TToolsInput>(input: {
  submissionWaivers?: ISubmissionWaivers;
  contract: ComposedContract<TPayload, TGateCtx>;
  toolsInput: TToolsInput;
  config: ContractSessionConfig<TPayload>;
  gateContext: TGateCtx;
  mergeDraft: DraftWriter;
  logFields: Readonly<Record<string, unknown>>;
  render: (payload: TPayload) => AgentArtifact[];
  onRejection: RejectionObserver | undefined;
  consolidation: Consolidation | undefined;
  changeRequestId?: string;
  worktreeRoot: string | undefined;
  onClaimsChecked: ClaimsObserver | undefined;
}): ComposedContractSession<TPayload, TToolsInput> {
  const { contract, config, gateContext } = input;
  // The context the last accepted submission was judged with (1.6): the
  // projection stamps its output from it, as the engine's judgement does.
  let accepted: TGateCtx | undefined;

  // The live draft, for a contract whose gate reads it (Phase 12).
  contract.bindDraft?.(gateContext, config.state);
  if (!config.sessionTools.tools.some((tool) => tool.name === contract.submitTool)) {
    throw new Error(
      `Contract "${contract.id}" declares submitTool "${contract.submitTool}" but buildTools ` +
        `returned no such tool (got: ${config.sessionTools.tools.map((t) => t.name).join(', ')}).`,
    );
  }
  const consolidator =
    input.consolidation === undefined
      ? undefined
      : submitConsolidatorOf(contract, gateContext, config.state, input.consolidation);
  // The submit tool as the host advertises it: a consolidator's carries the
  // disposition too.
  const advertised = (tool: SessionToolDefinition): SessionToolDefinition =>
    consolidator === undefined ? tool : withDispositionField(tool);
  return {
    sessionTools: {
      ...config.sessionTools,
      tools: config.sessionTools.tools.map((tool) =>
        tool.name === contract.submitTool
          ? projectDeliverable(
              gateSubmit(
                advertised(tool),
                contract,
                gateContext,
                async (rejection, reason) => {
                  await serializeBudgetDraft(config.state, async () => {
                    config.state.recordRejection(
                      rejection.carriedItems?.length
                        ? {
                            ...rejection,
                            acceptedSubmitsBefore: acceptedSubmitCount(
                              config.state,
                              contract.submitTool,
                            ),
                          }
                        : rejection,
                    );
                    warnOnRetryLoopFor(contract.id, input.logFields, config.state.rejections());
                    input.onRejection?.(rejection, config.state.rejections().length, reason);
                    await input.mergeDraft(config.state.draftPatch());
                    const defect = recordedGateDefect(config.state, contract.submitTool);
                    if (defect !== null) throw new GateDefectError(defect);
                    const carried = rejection.carriedItems?.[0];
                    if (carried !== undefined) throw new CarriedItemRefusalError(reason, carried);
                  });
                },
                consolidator,
                {
                  mode: 'live',
                  ...(input.submissionWaivers !== undefined && {
                    submissionWaivers: input.submissionWaivers,
                  }),
                  ...(typeof input.logFields['activityRecordId'] === 'string' && {
                    recordId: input.logFields['activityRecordId'],
                  }),
                  ...(input.changeRequestId && { changeRequestId: input.changeRequestId }),
                  ...(input.worktreeRoot !== undefined && { worktreeRoot: input.worktreeRoot }),
                  recordedScripts: () => config.state.validationRecord?.()?.documentChecks ?? [],
                  validationRecord: () => config.state.validationRecord?.(),
                  onAccepted: (judged) => {
                    accepted = judged;
                  },
                  ...(input.onClaimsChecked !== undefined && {
                    onJudged: claimsObserverOf(contract, input.onClaimsChecked),
                  }),
                },
              ),
              {
                contract,
                gateContext: () => accepted ?? gateContext,
                render: input.render,
                mergeDraft: input.mergeDraft,
                logFields: input.logFields,
                state: config.state,
              },
            )
          : tool,
      ),
    },
    state: config.state,
    acceptedGateContext: () => accepted,
    toolsInput: input.toolsInput,
    tools: builtInTools(contract.allowedTools),
    allowedTools: contract.allowedTools,
    disallowedTools: contract.disallowedTools,
  };
}

// ── A panel consolidator's submit (_plans/review-panels.md 3.5) ──────────────

// What the submit gate needs to judge a consolidator's call: the disposition
// rule, bound to the run's panel and to the consolidated payload's verdict, and
// where an accepted disposition is kept. A refusal carries its findings' codes
// beside the prose, as a contract's gate refusal does.
export interface SubmitConsolidator<TPayload> {
  refusal(disposition: Disposition, payload: TPayload): GateRefusal | null;
  record(disposition: Disposition): void;
}

function submitConsolidatorOf<TPayload, TGateCtx>(
  contract: ComposedContract<TPayload, TGateCtx>,
  gateContext: TGateCtx,
  state: DraftStateView<TPayload>,
  consolidation: Consolidation,
): SubmitConsolidator<TPayload> {
  if (state.recordPanelDisposition === undefined) {
    throw new Error(
      `Contract "${contract.id}" keeps its own draft state, which holds no panel disposition: ` +
        `it cannot run as a panel's consolidator.`,
    );
  }
  return {
    // The verdict as the gate interpreter reads it (`decision === 'rejected'`).
    refusal: (disposition, payload) => {
      const findings = dispositionFindings(
        consolidation,
        {
          payload,
          rejected:
            readReviewerVerdict(contract.toOutput(payload, gateContext)).decision === 'rejected',
        },
        disposition,
      );
      const reason = dispositionRefusalOf(findings);
      return reason === null ? null : refusalOf(reason, findings);
    },
    record: (disposition) => {
      state.recordPanelDisposition?.(disposition);
    },
  };
}

const DISPOSITION_TOOL_NOTE =
  "As this panel's consolidator, also pass `disposition`: what became of every member item " +
  'the rule asks about — see the consolidator section of your instructions.';

// The consolidator's submit tool: the contract's, with `disposition` advertised
// beside the payload's fields — a host's SDK drops every key its tool does not
// advertise (`advertised-shape.ts`), so an unadvertised disposition would never
// reach the gate — and a sentence on it in the description. The contract's own
// tool, and every single run's, is untouched.
function withDispositionField(tool: SessionToolDefinition): SessionToolDefinition {
  if (DISPOSITION_FIELD in tool.inputSchema) {
    throw new Error(
      `Submit tool "${tool.name}" already has a "${DISPOSITION_FIELD}" field; a consolidator's disposition cannot ride beside it.`,
    );
  }
  return {
    ...tool,
    description: `${tool.description} ${DISPOSITION_TOOL_NOTE}`,
    inputSchema: { ...tool.inputSchema, ...advertisedSubmitShape(dispositionCallSchema.shape) },
  };
}

// The retry budget, and for now it is WARN-ONLY on purpose
// (contract-submit-retry-loops Phase 5).
//
// A hard fail here would be worse than the disease it treats. At N=3 it would
// have failed five activities on the very run this plan was written from —
// `design_review_cost` (11 submits), `design_review_ops` (7), `request_intake`
// (5), `solution_architect` (5), `developer` (5) — and a failed activity is
// MORE expensive than the retries it replaces: `delivered: false` routes to
// `status: 'failed'` and the step/gate retry path re-runs the WHOLE activity
// from scratch.
//
// Denying past N is not the answer either: that is the same unbounded loop
// with a nastier message, since the model just retries until `maxTurns`. A real
// budget needs a terminal decision kind on `SessionHookDecision` or an aborted
// session, and it does not land until the measurement shows submits at 1.
//
// So: two is the number that says "this is a loop, not a slip" — one repair is
// normal, a second means the first correction did not land.
const RETRY_WARN_THRESHOLD = 2;

export function warnOnRetryLoop(
  contractId: string,
  activityRecordId: string,
  rejections: readonly SubmitRejection[],
): void {
  warnOnRetryLoopFor(contractId, { activityRecordId }, rejections);
}

// `logFields` name the run: a CR's activity record, or a feature's owner.
function warnOnRetryLoopFor(
  contractId: string,
  logFields: Readonly<Record<string, unknown>>,
  rejections: readonly SubmitRejection[],
): void {
  if (rejections.length !== RETRY_WARN_THRESHOLD) return;
  // Once, at the threshold — not on every rejection after it. An activity that
  // rejects eleven times should produce one line worth reading, not eleven.
  getLogger().warn(
    {
      contractId,
      ...logFields,
      rejections: rejections.length,
      kinds: rejections.map((r) => r.kind),
      paths: rejections.flatMap((r) => r.issues.map((issue) => issue.path)),
    },
    `${contractId}: submission rejected ${String(rejections.length)}× — the model and the ` +
      `contract disagree, and each retry is a full model round-trip`,
  );
}

// How many zod violations a denial names before it starts counting instead.
//
// It used to be 5, and that number MANUFACTURED retry rounds
// (contract-submit-retry-loops Phase 2): a payload with eight violations was
// told about five, fixed five, resubmitted, and was denied for the remaining
// three — a second full model round-trip the gate itself created. A design
// review with four comments, each carrying an over-long `reason`, plus a
// `summary`, clears five issues without trying.
//
// So: tell the model everything that is wrong, in one message. The cap exists
// only so a pathological payload (a 200-entry array, every entry invalid)
// cannot produce a deny reason measured in tens of KB — it is a ceiling on
// absurdity, not a summary, and it is far above anything a realistic payload
// reaches. When it does bite, the message SAYS how many it did not name, so
// the model knows there is more rather than believing it has the full list.
const MAX_REPORTED_ISSUES = 50;

export function denialReason(
  submitTool: string,
  issues: readonly ZodIssue[],
  // The schema the payload was judged against. Given, the denial also SHOWS
  // the expected shape of each offending field and one minimal valid value
  // for it (2a). The model is told `expected object, received string` and is
  // never shown the object; it does hold the full JSON schema, but by repair
  // time that is ~8 KB back in the prompt and a weak model re-sends the same
  // paragraph. Omitted, the denial is exactly what it was.
  schema?: ZodType,
): string {
  const named = schemaIssuesOf(issues, {
    separator: '; ',
    cap: MAX_REPORTED_ISSUES,
    root: '',
    more: (unnamed) =>
      ` (and ${String(unnamed)} more violations not listed — fix these first, then resubmit)`,
  });
  const hint =
    schema === undefined
      ? ''
      : shapeHint(
          schema,
          issues.map((issue) => schemaIssuePath(issue, { root: '' })),
        );
  return `${submitTool} schema invalid — ${named}${hint}`;
}

// The generic submit gate, as the first lines of the submit tool's handler:
// zod first (so a shape violation reads as a shape violation), then the
// contract's pure coherence gate. A denial is a thrown error, which every
// host surfaces to the model as a corrective tool result — no invalid payload
// ever reaches persistence. It used to be a PreToolUse hook on the Claude
// SDK; a handler-level gate is one mechanism for every harness
// (code-harness-architecture B4).
//
// It reads only what a CR's and a feature's contracts share, so one gate
// serves both runs.
export type { SubmitGateContract } from './submission-judgement.js';

// The context a payload is judged with: the run's gate context, extended by
// what depends on this payload — the contract's `prepareGate` (the solution
// design's cited files, design-review-convergence 5.3) and, by capability,
// the evidence its obligation answers cite (in-session-doer-validation 1.1),
// and the files a doer's payload writes itself (`documents.written`, 1.6). The
// ONE place any is read, for the submit tool's gate and the engine's
// judgement alike, at every submit — so a resubmit after an edit is judged on
// the new bytes, and the output stamped from this context (`outputOf`) says
// `checked` of what the rule checked, the doer's own work included. Whatever
// fails has read nothing: the payload is judged with the context as it was —
// "not checked", never a denial the model could not repair.
//
// `worktreeRoot`: where the evidence is read from — the run's worktree, the
// one its gate context's snapshot was taken of. Absent: nothing is read, and
// the rules' `contents` stay absent; `written` is put on all the same.
//
// What the evidence needs read is the citation reader's to say (`pathsToRead`,
// one-citation-reader-and-shared-helpers 4.1): every file a cited place is in
// (a line, a section — of a file on disk too —, a quote, a test), and every
// cited path the worktree's typed listing (`snapshotWorktree`, taken at this
// submit and handed to the rules as `listing`) does not have. They are read in
// batches of the per-submit cap (`MAX_CITED_FILES`): through the submit's one
// reader while its cap lasts, and past it in reads of their own — so a citation
// past the cap is read too, never left "never readable".
//
// Where a side's work is code (`codeExists`, in-session-doer-validation 1.5,
// Phase 3), the work itself is looked at too: its listing, taken at submit when
// a named test or a document's pattern check needs it (`listWorkFiles`), and
// the test files a bare test name is searched in under its document's scope.
// `recorded`: the runs of the documents' allowlisted scripts on the run's
// validation record — handed to the rule only for the work revision the work
// has now (`documentScriptResultsAt`).
//
// A doer's revise (obligation-list-review-and-scoped-revision 3.4, 3.5) also
// gets what its scope rule reads at submit (`withReviseWork`): the work tree's
// changes against the base's delivered tree, and the judge's calls in this run
// (`validationRecord`, the run's record).
export async function judgedGateContext<TPayload, TGateCtx>(
  contract: Pick<
    SubmitGateContract<TPayload, TGateCtx>,
    'id' | 'prepareGate' | LedgerCapabilityKey
  > &
    ClaimedBy &
    ReviseScopeContract<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
  worktreeRoot?: string,
  recorded?: readonly DocumentCheckEntry[],
  validationRecord?: ValidationRecord,
  changeRequestId?: string,
): Promise<TGateCtx> {
  const judged = await evidencedGateContext(
    contract,
    payload,
    gateContext,
    worktreeRoot,
    recorded,
    changeRequestId,
  );
  // What the verifier answered on this reviewer's claim challenges so far (verified-review-cycle
  // 3.5): a dispute resting on a claim whose challenge was answered `holds` is refused.
  const challenged = withClaimChallengeVerdicts(
    contract.attestsObligations?.claimChallengesOf !== undefined,
    judged,
    validationRecord,
  );
  // What the verifier answered on this reviewer's findings' claims so far (verified-review-cycle
  // 11.3): a blocking finding resting on a refuted one is refused.
  const verified = withFindingClaimVerdicts(
    contract.reviewProtocol as Parameters<typeof withFindingClaimVerdicts>[0],
    challenged,
    validationRecord,
  );
  return withReviseWork(contract, verified, {
    ...(worktreeRoot !== undefined && { worktreeRoot }),
    ...(validationRecord !== undefined && { validationRecord }),
  });
}

async function evidencedGateContext<TPayload, TGateCtx>(
  contract: Pick<
    SubmitGateContract<TPayload, TGateCtx>,
    'id' | 'prepareGate' | LedgerCapabilityKey
  > &
    ClaimedBy,
  payload: TPayload,
  gateContext: TGateCtx,
  worktreeRoot?: string,
  recorded?: readonly DocumentCheckEntry[],
  changeRequestId?: string,
): Promise<TGateCtx> {
  const reader =
    worktreeRoot === undefined ? undefined : createSubmitReader(worktreeRoot, {}, changeRequestId);
  const evidence = reader === undefined ? null : evidencePlanOf(contract, payload, gateContext);
  const files =
    worktreeRoot === undefined || !listingWanted(contract, payload, gateContext, evidence)
      ? undefined
      : await listWorkFiles(worktreeRoot);
  const listing =
    worktreeRoot === undefined || !citesAnything(evidence)
      ? undefined
      : await snapshotWorktree(worktreeRoot);
  const evidenceReads: EvidenceReading | undefined =
    reader === undefined || worktreeRoot === undefined || evidence === null
      ? undefined
      : {
          contractId: contract.id,
          reader,
          worktreeRoot,
          sources: sourcesOf(evidence, listing, files),
          pastCap: new Map(),
        };
  // One reader per submit, shared with the contract's own hook under its file
  // cap: the `must` answers' evidence first, then what the hook reads, then the
  // rest — whatever the cap cuts of the evidence read after, in batches.
  if (evidenceReads !== undefined && evidence !== null) {
    await readEvidence(evidenceReads, evidence.must);
  }
  const prepared = await claimFactsOn(
    contract,
    payload,
    await preparedByContract(contract, payload, gateContext, reader),
    reader,
    worktreeRoot,
    knownFactTextsOn(gateContext),
  );
  const work: SubmittedWork = {
    ...(files !== undefined && { files }),
    ...(listing !== undefined && { listing }),
    ...(await scriptsAt(contract, payload, gateContext, worktreeRoot, recorded)),
  };
  if (evidenceReads === undefined || evidence === null) {
    return withSubmittedEvidence(contract, payload, prepared, undefined, work);
  }
  await readEvidence(evidenceReads, evidence.rest);
  return withSubmittedEvidence(
    contract,
    payload,
    prepared,
    contentsRead(contract.id, readsOf(evidenceReads)),
    work,
  );
}

// One submit's evidence reading: the submit's reader, where it reads from, what
// the lookups will look in (the files the payload writes, the listing, the
// work's files), and what was read past the reader's cap.
interface EvidenceReading {
  readonly contractId: string;
  readonly reader: SubmitReader;
  readonly worktreeRoot: string;
  readonly sources: CitationSources;
  readonly pastCap: Map<string, WorktreeFileRead>;
}

// Whether the evidence plan has a citation to look up — the worktree's typed
// listing is taken only then.
function citesAnything(evidence: EvidenceReads | null): boolean {
  return evidence !== null && evidence.must.length + evidence.rest.length > 0;
}

// What the evidence lookups will look in, before anything is read.
function sourcesOf(
  evidence: EvidenceReads,
  listing: Listing | null | undefined,
  files: ReadonlySet<string> | null | undefined,
): CitationSources {
  return {
    ...(evidence.written !== undefined && { written: evidence.written }),
    ...(listing !== undefined && { listing }),
    ...(files !== undefined && { workFiles: files }),
  };
}

// The paths `requests` still need read (`pathsToRead`, over what is held so
// far), read batch by batch; working them out failing is logged, and nothing
// more is read.
async function readEvidence(
  reading: EvidenceReading,
  requests: readonly LookupRequest[],
): Promise<void> {
  if (requests.length === 0) return;
  let batches: string[][];
  try {
    batches = pathsToRead(
      requests,
      { ...reading.sources, contents: heldContents(reading) },
      { cap: MAX_CITED_FILES },
    );
  } catch (error) {
    warnEvidenceNotRead(reading.contractId, error, 'paths');
    return;
  }
  for (const batch of batches) await readBatch(reading, batch);
}

// One batch, through the submit's reader while its cap lasts; what its cap cut,
// in a read of its own under the same cap (a batch is never bigger than it).
async function readBatch(reading: EvidenceReading, batch: readonly string[]): Promise<void> {
  const reads = await reading.reader.read(batch);
  const capped = reads
    .filter((read) => read.notChecked === 'over_file_cap')
    .map((read) => read.path);
  if (capped.length === 0) return;
  const past = await readWorktreeFiles(reading.worktreeRoot, capped, {
    maxFiles: MAX_CITED_FILES,
  });
  for (const read of past) reading.pastCap.set(read.path, read);
}

// Everything read so far, by path: the reader's reads, with what was read past
// its cap in place of the cap's refusals.
function readsOf(reading: EvidenceReading): Map<string, WorktreeFileRead> {
  const reads = new Map(reading.reader.reads());
  for (const [path, read] of reading.pastCap) reads.set(path, read);
  return reads;
}

// What is held so far, as the lookups read it — a refusal of the cap is not
// held, so a path the hook's reads used the cap up on is still read.
function heldContents(reading: EvidenceReading): Map<string, SourceEntry> {
  const held = new Map<string, SourceEntry>();
  for (const [path, read] of readsOf(reading)) {
    if (read.notChecked !== 'over_file_cap') held.set(path, sourceEntryOf(read));
  }
  return held;
}

// Whether the work's listing is taken at this submit (`workListingWanted`);
// working it out failing is logged, and nothing is listed.
function listingWanted<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'id' | LedgerCapabilityKey>,
  payload: TPayload,
  gateContext: TGateCtx,
  evidence: EvidenceReads | null,
): boolean {
  try {
    return workListingWanted(contract, payload, gateContext, evidence);
  } catch (error) {
    warnEvidenceNotRead(contract.id, error, 'listing');
    return false;
  }
}

// The documents' scripts' results on the work as it is now, read over the
// work's files with their own cap — never the evidence reads' budget.
async function scriptsAt<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'answersObligations'>,
  payload: TPayload,
  gateContext: TGateCtx,
  worktreeRoot: string | undefined,
  recorded: readonly DocumentCheckEntry[] | undefined,
): Promise<Pick<SubmittedWork, 'documentScripts'>> {
  if (worktreeRoot === undefined || recorded === undefined) return {};
  const documentScripts = await documentScriptResultsAt(
    contract,
    payload,
    gateContext,
    (relPaths) => readWorktreeFiles(worktreeRoot, relPaths, { maxFiles: WORK_REVISION_MAX_FILES }),
    recorded,
  );
  return documentScripts === undefined ? {} : { documentScripts };
}

// The contract's own hook, given the submit's reader.
async function preparedByContract<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'id' | 'prepareGate'>,
  payload: TPayload,
  gateContext: TGateCtx,
  reader: SubmitReader | undefined,
): Promise<TGateCtx> {
  if (contract.prepareGate === undefined) return gateContext;
  try {
    return await contract.prepareGate(payload, gateContext, reader);
  } catch (error) {
    // Judged without what the contract's hook reads: those rules are not checked.
    getLogger().warn({ contractId: contract.id, err: error }, 'submit_gate.prepare_failed');
    return gateContext;
  }
}

// The facts the claims the payload states are checked on (verified-review-cycle 2.2,
// `claim-facts.ts`), on the context for the claim rule: read through the submit's reader under the
// claims' own cap (`MAX_CLAIM_FILES`), so they neither crowd out nor are starved by the evidence
// reads, and never read past it. A payload that states no claims, or nowhere to read them from: the
// context as it was. Resolving them failing is logged — the claims are not checked.
async function claimFactsOn<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'id' | 'reviewProtocol'> & ClaimedBy,
  payload: TPayload,
  ctx: TGateCtx,
  reader: SubmitReader | undefined,
  worktreeRoot: string | undefined,
  // The run's accepted known facts, as its gate context was handed them (verified-review-cycle
  // 10.2): what a `doc_fact` claim on a facts document is checked against.
  knownFacts?: ReadonlyMap<string, readonly KnownFactText[]>,
): Promise<TGateCtx> {
  if (reader === undefined || worktreeRoot === undefined) return ctx;
  const claims = claimsToCheckOf(contract, payload);
  if (claims.length === 0) return ctx;
  try {
    const facts = await resolveClaimFacts(claims, {
      ...(knownFacts !== undefined && { knownFacts }),
      reader: reader.budget(MAX_CLAIM_FILES),
      areaIndex: () =>
        compileAreaIndex(worktreeRoot).catch((error: unknown) => {
          // The area claims are not checked (`fact_unknown`).
          getLogger().warn({ contractId: contract.id, err: error }, 'submit_gate.code_map_unread');
          return null;
        }),
    });
    return withClaimFacts(ctx, facts);
  } catch (error) {
    getLogger().warn({ contractId: contract.id, err: error }, 'submit_gate.claim_facts_unread');
    return ctx;
  }
}

// Which files the capability step reads; null for a contract without a ledger
// capability, and when working it out failed (logged — nothing is read).
function evidencePlanOf<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'id' | LedgerCapabilityKey>,
  payload: TPayload,
  gateContext: TGateCtx,
): EvidenceReads | null {
  try {
    return evidenceReadsOf(contract, payload, gateContext);
  } catch (error) {
    warnEvidenceNotRead(contract.id, error, 'plan');
    return null;
  }
}

// The context with what this submission brings (`withEvidenceContents`): the
// files it writes itself (a doer's `citablePaths`) — whether or not anything
// was read, so the rule and the output's stamp (in-session-doer-validation
// 1.6) both see the doer's own work — everything read, as `contents`, and the
// worktree's typed listing (`work.listing`). What a read refused is an `unread`
// entry there, with its reason; the rules do not check it. `contents` absent:
// nothing was read.
function withSubmittedEvidence<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'id' | LedgerCapabilityKey> & ClaimedBy,
  payload: TPayload,
  prepared: TGateCtx,
  contents?: ReadonlyMap<string, SourceEntry>,
  work?: SubmittedWork,
): TGateCtx {
  try {
    const judged = withEvidenceContents(contract, payload, prepared, contents, work);
    if (judged.unreached.length > 0) {
      // Its contextOf does not read the gate context's ledger fields: the evidence is not handed
      // to the rule (not checked).
      getLogger().warn(
        { contractId: contract.id, sides: judged.unreached },
        'submit_gate.evidence_unreached',
      );
    }
    return judged.ctx;
  } catch (error) {
    warnEvidenceNotRead(contract.id, error, 'contents');
    return prepared;
  }
}

// Everything read, by path, as the citation reader holds it (`sourceEntryOf`):
// a file's bytes, a directory's entries, or why there are none. What could not
// be read is logged.
function contentsRead(
  contractId: string,
  reads: ReadonlyMap<string, WorktreeFileRead>,
): Map<string, SourceEntry> {
  const notChecked = [...reads.values()].flatMap((read) =>
    read.notChecked === undefined ? [] : [{ path: read.path, reason: read.notChecked }],
  );
  if (notChecked.length > 0) {
    // Their evidence is not checked; why each was not read is on `submit_gate.file_*`.
    getLogger().info({ contractId, notChecked }, 'submit_gate.files_not_read');
  }
  return new Map([...reads].map(([path, read]) => [path, sourceEntryOf(read)]));
}

// The ledger capabilities, and the review protocol the claims its payload states are read through
// (`withEvidenceContents`, verified-review-cycle 1.4) — keyed by its activity type where it has one
// (`ClaimedBy`).
type LedgerCapabilityKey = 'answersObligations' | 'attestsObligations' | 'reviewProtocol';

// Who states the claims a contract's payload carries: its activity type, where the contract names
// one (every registered contract does).
interface ClaimedBy {
  activityType?: string;
}

// Judged without the evidence that step would have read (not checked); `read` names the step.
function warnEvidenceNotRead(
  contractId: string,
  error: unknown,
  read: 'listing' | 'paths' | 'plan' | 'contents',
): void {
  getLogger().warn({ contractId, read, err: error }, 'submit_gate.evidence_unread');
}

// What the submit gate is told beyond the contract and its context
// (in-session-doer-validation 1.1, 1.6).
export interface SubmitJudgement<TGateCtx> extends SubmissionWaiverOptions {
  changeRequestId?: string;
  submissionWaivers?: ISubmissionWaivers;
  // The run's worktree: the evidence a submission cites is read from it, at
  // every submit (`judgedGateContext`). Absent: nothing is read.
  worktreeRoot?: string;
  // The runs of the documents' allowlisted scripts the run has recorded so far
  // (its validation record, in-session-doer-validation 3.2), read at every
  // submit — what a document's script check is judged by, on the work as it is
  // then. Absent: none.
  recordedScripts?: () => readonly DocumentCheckEntry[];
  // The run's validation record, read at every submit — the judge's calls in
  // this run, which a revise's scope rule exempts the fixes of
  // (obligation-list-review-and-scoped-revision 3.4). Absent: none known.
  validationRecord?: () => ValidationRecord | undefined;
  // Called with the context an ACCEPTED payload was judged with — what it
  // read for that payload — just before the submit tool records it, so the
  // deliverable projection stamps its output from the same facts the gate
  // judged.
  onAccepted?: (judged: TGateCtx) => void;
  // Called with every payload that parsed and the context it was judged with, before the gate's
  // decision — accepted or refused. Awaited; it must not throw.
  onJudged?: (payload: unknown, judged: TGateCtx) => Promise<void>;
}

// The submission's claims, checked on the facts its judgement resolved, told to `observe`: the
// claim rule's own checks (`checkClaims`), so what is told is what the gate decided on. A payload
// that states none, or a judgement that resolved no facts: nothing is told.
export function claimsObserverOf<TPayload, TGateCtx>(
  contract: Pick<SubmitGateContract<TPayload, TGateCtx>, 'reviewProtocol'> & ClaimedBy,
  observe: ClaimsObserver,
): (payload: unknown, judged: TGateCtx) => Promise<void> {
  return async (payload, judged) => {
    const facts = claimFactsOf(judged);
    if (facts === undefined) return;
    const claims = claimsToCheckOf(contract, payload as TPayload);
    if (claims.length === 0) return;
    await observe(checkClaims(claims, facts, contract.activityType));
  };
}

// A coherence refusal as the draft records it: its codes, and the obligations it named.
function gateRejectionOf(refusal: GateRefusal, payload?: unknown, ctx?: unknown): SubmitRejection {
  const carriedItems = carriedRefusalItems(refusal, payload, ctx);
  return {
    kind: 'gate',
    issues: [],
    codes: refusal.codes,
    ...(refusal.checks !== undefined && { checks: refusal.checks }),
    ...(refusal.obligationIds !== undefined && { obligationIds: refusal.obligationIds }),
    ...(carriedItems.length > 0 && { carriedItems }),
  };
}

export type SubmissionEvaluation<P, C> =
  | Exclude<SubmissionCandidate<P>, { kind: 'candidate' }>
  | { kind: 'accepted'; raw: Record<string, unknown>; payload: P; context: C; merged: boolean }
  | {
      kind: 'gate';
      refusal: GateRefusal;
      raw: Record<string, unknown>;
      payload: P;
      context: C;
      merged: boolean;
    };

// The one evaluation sequence: candidate-dependent reads always see THIS candidate, including
// a revise envelope's carried fields. Callers own persistence; diagnosis passes no observers.
export async function evaluateSubmission<P, C>(
  contract: SubmitGateContract<P, C>,
  context: C,
  sent: unknown,
  judgement: SubmitJudgement<C> = {},
): Promise<SubmissionEvaluation<P, C>> {
  let candidate = submissionCandidate(contract, context, sent);
  if (candidate.kind !== 'candidate') {
    if (candidate.kind === 'schema') logShapeRepairs(contract, candidate, judgement.mode);
    return candidate;
  }
  let prepared = await judgedGateContext(
    contract,
    candidate.payload,
    context,
    judgement.worktreeRoot,
    judgement.recordedScripts?.(),
    judgement.validationRecord?.(),
    judgement.changeRequestId,
  );
  const normalized = normalizeCandidate(contract, prepared, candidate);
  logShapeRepairs(contract, normalized, judgement.mode);
  if (normalized.kind !== 'candidate') return normalized;
  // A normalizer can change citations or deferred specs. Those facts must be read from the
  // final candidate too, rather than retaining the reads made for its earlier shape.
  if (payloadDigest(normalized.payload) !== payloadDigest(candidate.payload)) {
    prepared = await judgedGateContext(
      contract,
      normalized.payload,
      context,
      judgement.worktreeRoot,
      judgement.recordedScripts?.(),
      judgement.validationRecord?.(),
      judgement.changeRequestId,
    );
  }
  candidate = normalized;
  const waivers =
    judgement.submissionWaivers === undefined
      ? {
          context: prepared,
          recordRefusal: async (_refusal: GateRefusal) => {
            /* No waiver provider: the judgement has nothing to record. */
          },
          accepted: async () => {
            /* No waiver provider: there is no grant to consume. */
          },
        }
      : await judgement.submissionWaivers.forCandidate(
          contract,
          prepared,
          candidate.payload,
          judgement,
        );
  await judgement.onJudged?.(candidate.payload, waivers.context);
  const refusal = judgeSubmission(contract, waivers.context, candidate.payload);
  await (refusal === null ? waivers.accepted() : waivers.recordRefusal(refusal));
  const fields = {
    raw: candidate.raw,
    payload: candidate.payload,
    context: waivers.context,
    merged: candidate.merged,
  };
  return refusal === null ? { kind: 'accepted', ...fields } : { kind: 'gate', refusal, ...fields };
}

function logShapeRepairs<P, C>(
  contract: SubmitGateContract<P, C>,
  candidate: SubmissionCandidate<P>,
  mode: SubmissionWaiverOptions['mode'],
): void {
  if (
    mode === 'dry_run' ||
    candidate.kind === 'merge_refused' ||
    (candidate.repairs?.length ?? 0) === 0
  )
    return;
  getLogger().info(
    {
      contractId: contract.id,
      submitTool: contract.submitTool,
      repairs: candidate.repairs,
      accepted: candidate.kind === 'candidate',
    },
    `${contract.submitTool}: repaired ${String(candidate.repairs?.length)} shape slip(s) before the gate`,
  );
}

async function requireMergedSubmission<P, C>(
  evaluated: SubmissionEvaluation<P, C>,
  refuse: (rejection: SubmitRejection, reason: string) => Promise<void>,
): Promise<Exclude<SubmissionEvaluation<P, C>, { kind: 'merge_refused' }>> {
  if (evaluated.kind === 'merge_refused') {
    await refuse({ kind: 'gate', issues: [], codes: [evaluated.code] }, evaluated.reason);
    throw new ToolCallRefusedError(evaluated.reason);
  }
  return evaluated;
}

export function gateSubmit<TPayload, TGateCtx>(
  submitTool: SessionToolDefinition,
  contract: SubmitGateContract<TPayload, TGateCtx>,
  gateContext: TGateCtx,
  // Where a denial is recorded. The gate stops being a pure function here, on
  // purpose (contract-submit-retry-loops Phase 1): a rejection the model
  // repairs in-session leaves NO trace anywhere — the activity ends `success`,
  // no gate fails, and the only evidence a round-trip was spent is a Loki line
  // nobody reads. Required, not optional: a gate composed without a recorder
  // would silently be the invisible one again.
  // `reason` is the corrective text the model is about to be shown — the same
  // string the thrown denial carries, so the record and the model never
  // disagree about why.
  recordRejection: (rejection: SubmitRejection, reason: string) => Promise<void>,
  // A panel consolidator's call (_plans/review-panels.md 3.5). Absent for
  // every other run, whose gate is exactly what it was.
  consolidator?: SubmitConsolidator<TPayload>,
  // Where the evidence is read from, and who is told the context an accepted
  // payload was judged with — see `SubmitJudgement`. Absent: nothing is read.
  judgement: SubmitJudgement<TGateCtx> = {},
): SessionToolDefinition {
  // Every refusal is also a `contract.submit.decided` line (run-logging 6.1).
  const refuse = async (rejection: SubmitRejection, reason: string): Promise<void> => {
    logSubmitDecided(contract, { decision: 'refused', rejection, reason });
    await recordRejection(rejection, reason);
  };
  return {
    ...submitTool,
    handler: async (sent, ctx) => {
      // A consolidator's disposition comes off the call FIRST: a review schema
      // is not strict, so a key the repairs and the parse do not know would be
      // dropped without a word. Its own schema judges it, beside the payload's.
      const split = consolidator === undefined ? null : splitDisposition(sent);
      // A doer's revise envelope becomes the whole payload first (obligation-list-review-and-
      // scoped-revision 3.2) — merged onto the gate context's base, every repeat submit too — so
      // the repairs, the parse and the gate see what they always saw. A whole payload passes.
      const evaluated = await requireMergedSubmission(
        await evaluateSubmission(contract, gateContext, split?.rest ?? sent, judgement),
        refuse,
      );
      const disposition = split === null ? null : parseDisposition(split.disposition);
      if (evaluated.kind === 'schema' || disposition?.success === false) {
        // Every violation in one denial, the payload's and the disposition's.
        const issues = [
          ...(evaluated.kind === 'schema' ? evaluated.issues : []),
          ...(disposition?.success === false ? disposition.issues : []),
        ];
        // The example shows the shape the model is ASKED for: a field
        // `normalise` fills is never in it, so a refusal cannot invite one. A merged revise is
        // refused on the whole payload, so it is shown the whole one — the shape of its parts.
        const asked = askedSchema(contract, evaluated.merged);
        const denial = denialReason(
          contract.submitTool,
          issues,
          consolidator === undefined ? asked : withDispositionHint(asked),
        );
        // The record keeps every issue unconditionally — `denialReason`'s
        // ceiling is a message-length decision, and an analysis that inherited
        // it would systematically undercount what was violated.
        // `codes` are the zod issue codes, each once: a shape refusal's rules
        // are zod's.
        await refuse(
          {
            kind: 'schema',
            issues: issues.map((issue) => ({
              path: schemaIssuePath(issue, { root: '' }),
              code: issue.code,
            })),
            codes: uniqueCodes(issues.map((issue) => issue.code)),
          },
          denial,
        );
        throw new ToolCallRefusedError(denial);
      }
      // The contract's gate and, by capability, the obligation ledger's rule — one denial.
      const judgedContext = evaluated.context;
      const parsed = { data: evaluated.payload };
      const raw = evaluated.raw;
      const refused = evaluated.kind === 'gate' ? evaluated.refusal : null;
      if (refused !== null) {
        // A coherence denial has no field paths — the payload parsed. `kind`
        // says this reviewer did not do the work, which is a different problem
        // from a cap the model overran; `codes` say which rules it broke.
        await refuse(gateRejectionOf(refused, parsed.data, judgedContext), refused.reason);
        throw new ToolCallRefusedError(refused.reason);
      }
      // Still two steps for a consolidator (design-review-convergence 1.2):
      // the payload's gate first, the disposition only once the payload
      // passes, so a payload and a disposition that both fail cost two
      // refusals. Noted, not changed here.
      if (consolidator !== undefined && disposition?.success === true) {
        // The consolidated payload passed every rule a single run's must; the
        // disposition rule comes after, a gate refusal the model repairs in
        // the same session like any other.
        const refusal = consolidator.refusal(disposition.data, parsed.data);
        if (refusal !== null) {
          await refuse(gateRejectionOf(refusal, parsed.data, judgedContext), refusal.reason);
          throw new ToolCallRefusedError(refusal.reason);
        }
        // Kept on the draft BEFORE the submit tool persists it, so the
        // submission and its disposition land in the same write.
        consolidator.record(disposition.data);
      }
      judgement.onAccepted?.(judgedContext);
      logSubmitDecided(contract, { decision: 'accepted' });
      return submitTool.handler(raw, ctx);
    },
  };
}

// One submit round as the gate decided it (`contract.submit.decided`, run-logging 6.1): info when
// accepted; warn when refused — the model's input refused — with the rules it broke (`codes`: zod's
// issue codes for a shape refusal, the gate's own rule codes otherwise) and the reason the model is
// shown, bounded and scrubbed.
function logSubmitDecided(
  contract: Pick<SubmitGateContract<unknown, unknown>, 'id' | 'submitTool'>,
  decided:
    | { decision: 'accepted' }
    | { decision: 'refused'; rejection: SubmitRejection; reason: string },
): void {
  const fields = { contractId: contract.id, submitTool: contract.submitTool, stage: 'submit' };
  if (decided.decision === 'accepted') {
    getLogger().info({ ...fields, decision: 'accepted' }, 'contract.submit.decided');
    return;
  }
  const { rejection, reason } = decided;
  getLogger().warn(
    {
      ...fields,
      decision: 'refused',
      kind: rejection.kind,
      codes: rejection.codes ?? [],
      ...(rejection.obligationIds !== undefined && { obligationIds: rejection.obligationIds }),
      issues: rejection.issues.length,
      reason: failureEvidence(reason),
    },
    'contract.submit.decided',
  );
}

// The shape a refused payload's example shows: what the model is asked for — on a merged revise,
// the whole payload's (its parts' shapes), the merged payload being what was refused.
function askedSchema<TPayload, TGateCtx>(
  contract: SubmitGateContract<TPayload, TGateCtx>,
  merged: boolean,
): ZodType {
  if (merged) return contract.revise?.wholeAdvertisedSchema ?? contract.schema;
  return contract.advertisedSchema ?? contract.schema;
}

// The submit tool every contract shares: parse (the gate already allowed, so
// this cannot realistically fail — it is the fail-loud backstop), record the
// submission into the draft, and persist the WHOLE draft before returning, so
// a crash after the tool result is still recoverable.
//
// It deliberately knows nothing about rendering or announcing — a contract's
// own tool module builds it, and that module has neither the renderers nor the
// gate context. `composeContractSession` wraps this handler with both
// (`projectDeliverable` below).
//
// Where the draft goes: a CR's tool names its activity record and the
// persister, a feature's hands its `mergeDraft` (`FeatureToolsInput`).
export type SubmitToolDraftTarget =
  | { activityRecordId: string; persister: IArtifactPersister }
  | { mergeDraft: DraftWriter };

export function buildSubmitTool<TPayload>(
  input: {
    contract: Pick<StructuredContract<TPayload>, 'schema' | 'submitTool'>;
    description: string;
    inputSchemaShape: SessionToolDefinition['inputSchema'];
    state: DraftState<TPayload>;
  } & SubmitToolDraftTarget,
): SessionToolDefinition {
  const { contract, state } = input;
  const mergeDraft = draftWriterOf(input);
  return {
    name: contract.submitTool,
    description: input.description,
    // ADVERTISED, not enforced — see `advertised-shape.ts`. Registering the
    // strict shape here made the host SDK refuse a bad payload before
    // `gateSubmit` could see it, so every rejection was an unexplained
    // `-32602` that nothing recorded, counted or corrected.
    inputSchema: advertisedSubmitShape(input.inputSchemaShape),
    handler: async (raw) => {
      const parsed = contract.schema.safeParse(raw);
      if (!parsed.success) {
        throw new ToolCallRefusedError(
          `${contract.submitTool} input invalid: ${parsed.error.message}`,
        );
      }
      return await serializeBudgetDraft(state, async () => {
        const before = state.draftPatch();
        state.recordToolCall(contract.submitTool, raw);
        state.recordSubmission(parsed.data);
        try {
          await mergeDraft(state.draftPatch());
        } catch (error) {
          if (state.budgetContinuation() !== undefined) state.hydrate(before);
          throw error;
        }
        state.submissionPersisted();
        return { submitted: true };
      });
    },
  };
}

function draftWriterOf(target: SubmitToolDraftTarget): DraftWriter {
  if ('mergeDraft' in target) return target.mergeDraft;
  const { activityRecordId, persister } = target;
  return (patch) => persister.mergeOutputData(activityRecordId, patch);
}

// ── The deliverable projection ───────────────────────────────────────────────
//
// A contract's submit tool records a payload and stops. Everything that makes
// that payload READABLE — the renderers, `toOutput`, the routing fields — ran
// only at the very end: headlessly when the run finished, interactively when
// the owner RESOLVED the ticket (`core/reconcile/contract-finalize.ts`).
//
// Interactively that ordering is backwards, and it is the whole bug. The step
// parks a ticket on the owner, the agent submits mid-session, and the record
// still says `shape: 'human_verdict'` with nothing on it. So the card showed
// "this step hasn't produced one" directly above a "Mark done" button: the
// owner was asked to approve a thing they could not be shown, and the only way
// to see it was to approve it first.
//
// Fixing it per activity would mean writing a bespoke reader for every
// contract and still leaving the next one broken. So it is fixed HERE, at the
// one seam every contract session is assembled through — headless and
// interactive alike. The moment a submission is accepted, the deliverable
// exists: payload, hoisted routing, and the contract's OWN rendered documents.
//
// `documents` stays empty on purpose. It names files written to the worktree,
// and nothing is written here: git-derived done-ness means a document in the
// repo is a claim about what happened, and the owner has not approved anything
// yet. The rendered text rides along as `deliverablePreview` — the same bytes
// the finalizer will commit, shown before the verdict instead of after it.
//
// Best-effort, in one direction: the submission is already durable when this
// runs, so a renderer that throws costs a preview and nothing else. It must
// never turn an accepted payload into a failed tool call.
const DELIVERABLE_PREVIEW_KEY = 'deliverablePreview';

export interface DeliverablePreviewDoc {
  path: string;
  content: string;
}

// What the projection needs: the contract's `toOutput`, its renderer bound to
// the run's render context, and where the draft goes (`composeSession`).
interface ProjectionDeps<TPayload, TGateCtx> {
  contract: Pick<
    StructuredContract<TPayload, TGateCtx>,
    'id' | 'submitTool' | 'toOutput' | 'answersObligations' | 'attestsObligations'
  >;
  // The context the accepted submission was judged with — what the gate read
  // for it (in-session-doer-validation 1.6); the run's own before any submit.
  gateContext: () => TGateCtx;
  render: (payload: TPayload) => AgentArtifact[];
  mergeDraft: DraftWriter;
  logFields: Readonly<Record<string, unknown>>;
  state: DraftStateView<TPayload>;
}

function projectDeliverable<TPayload, TGateCtx>(
  submitTool: SessionToolDefinition,
  deps: ProjectionDeps<TPayload, TGateCtx>,
): SessionToolDefinition {
  return {
    ...submitTool,
    handler: async (raw, ctx) => {
      const result = await submitTool.handler(raw, ctx);
      await projectSubmitted(deps, ctx);
      return result;
    },
  };
}

// The projection itself. Separate from the wrapper because it computes
// nothing the model sees: the tool result is the inner handler's, whatever
// happens here.
async function projectSubmitted<TPayload, TGateCtx>(
  deps: ProjectionDeps<TPayload, TGateCtx>,
  ctx: SessionToolContext,
): Promise<void> {
  const { contract, gateContext, render, mergeDraft, logFields, state } = deps;
  const payload = state.submitted();
  // The inner handler sets it on every accepted submission; a contract whose
  // tool does not is a wiring bug, not a case to paper over.
  if (payload === undefined) return;

  let documents: DeliverablePreviewDoc[] = [];
  let output: Record<string, unknown> = {};
  try {
    output = { ...outputOf(contract, payload, gateContext()), documents: [] };
    documents = render(payload).map((artifact) => ({
      path: artifact.relativePath,
      content: artifact.content,
    }));
  } catch (error) {
    getLogger().warn(
      { ...logFields, contractId: contract.id, error },
      'contract_submit.projection_failed',
    );
    return;
  }

  const continuation = state.budgetContinuation?.();
  await mergeDraft({
    ...(continuation?.phase === 'accepted_partial' ? state.draftPatch() : output),
    ...(continuation === undefined ? {} : { [BUDGET_CONTINUATION_KEY]: continuation }),
    [DELIVERABLE_PREVIEW_KEY]: documents,
  });

  // Durable first, then the signal: a viewer that reacts by re-reading the
  // record must never beat the write it is reacting to. Without this the page
  // kept rendering the snapshot it was built with — one where the step had
  // produced nothing — for as long as the owner sat on it.
  const version = state.toolCalls().filter((call) => call.tool === contract.submitTool).length;
  const event = {
    actor: 'agent' as const,
    refId: `${contract.id}-v${String(version)}`,
    deliverableType: contract.id,
    version,
  };
  ctx.emitEvent(
    state.budgetContinuation?.()?.phase === 'accepted_partial'
      ? { ...event, kind: 'deliverable.drafted', changed: ['budgetContinuation'] }
      : { ...event, kind: 'deliverable.submitted' },
  );
}
