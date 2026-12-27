import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `solution_design@1` structured contract — what this activity registers
// into the shared mechanism (design-stage machinery §1.3 is authoritative for
// the type; this file only fills it in). The activity type stays
// `solution_architect`: only the code folder is named solution-design.
//
// `buildGateContext` is where every read happens: the triage verdict and its
// obligations, the intake's requirement ids, the draft this run may be
// resuming, the worktree's file set, the decision store's ids, the compiled
// code map, and the advisory co-change report. Doing it once, up front, is
// what lets the gate itself stay pure and synchronous — and therefore
// unit-testable with nothing but fixtures. The one read that cannot happen up
// front is the cited files a submission names a line or a symbol in:
// `prepareGate` reads them just before the gate judges that submission
// (design-review-convergence 5.3), into the context the gate reads.

import { designAreaChanges } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { cannedObligationAnswers } from '../../../../governance/core/obligation-ledger/canned.js';
import type { CitableFile } from '../../../../governance/core/obligation-ledger/citable.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getCoChangeIndex } from '../../../../governance/core/ports/CoChangeIndex.port.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../../logger.js';
import { MAX_NARRATIVE_CHARS } from '../../../../platform/core/domain/settings/design.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import { sourceEntryOf } from '../../../../shared/core/domain/citation/index.js';
import { crDocsDirRel } from '../../deliverables/index.js';
import { sectionSequence } from '../../design-review/redline.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../doer-reviewer/delivery.js';
import { foundSomething } from '../../doer-reviewer/recorded-checks.js';
import { adoptedAssumptionsOf } from '../../domain/adopted-assumptions.js';
import { deliverySizeOf } from '../../domain/delivery-size.js';
import { currentFunctionalAreaList } from '../../domain/functional-area-list.js';
import { checkOf } from '../../levels/checks.js';
import type {
  ContractRunFacts,
  DraftStateView,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  designTriageFacts,
  intakeRequirementIds,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../structured-contract/index.js';
import { reviseVariantOf } from '../../structured-contract/revise-merge.js';
import type { SubmitReader } from '../../structured-contract/worktree-read.js';
import { MAX_CITED_FILES, readCited } from '../../structured-contract/worktree-read.js';
import {
  docsDirRelative,
  pathExistsIn,
  snapshotWorktree,
} from '../../structured-contract/worktree-snapshot.js';
import { solutionDesignConsolidateMode } from './consolidate.js';
import type { DesignGateContext } from './gate.js';
import {
  citedPaths,
  designGateFindings,
  designGateReason,
  designRecordedChecks,
  judgedDesign,
  withCarriedFields,
} from './gate.js';
import { solutionDesignHistoryDigest } from './history.js';
import { architectLevel } from './level.js';
import { nullDesignPayload } from './null-payload.js';
import { nullDesignRevise } from './null-revise.js';
import { designReadyQuestions } from './ready-questions.js';
import type { RenderDesignInput } from './renderers.js';
import { renderDesignDocs } from './renderers.js';
import { solutionDesignProtocol } from './review-protocol.js';
import type { SubmitDesignInput } from './schema.js';
import {
  reviseDesignSchema,
  solutionDesignDraftSchema,
  storedSubmitDesignSchema,
  submitDesignSchema,
  submitDesignSchemaFor,
  UNMAPPED_AREA,
} from './schema.js';
import {
  advertisedDesignSchema,
  designSchemasFor,
  fileDesignSchema,
  normaliseDesign,
} from './server-filled.js';
import { DesignSessionState } from './state.js';
import {
  buildSolutionDesignTools,
  RECORD_DESIGN_DECISION,
  SOLUTION_DESIGN_CONTRACT_ID,
  SOLUTION_DESIGN_SERVER,
  SUBMIT_DESIGN,
  solutionDesignToolsFor,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(SOLUTION_DESIGN_SERVER, SUBMIT_DESIGN);

// The architect's delivery, as its record's one writer validates it (plan-review-on-the-shared-
// doer-reviewer-base 2.6): the stored design, its declared extension (`SOLUTION_DESIGN_DELIVERY`).
const DESIGN_DELIVERY = deliveryContract({
  contractId: SOLUTION_DESIGN_CONTRACT_ID,
  side: 'doer',
  levelId: architectLevel.id,
  payloadSchema: storedSubmitDesignSchema,
});
const RECORD_WIRE = toolWireName(SOLUTION_DESIGN_SERVER, RECORD_DESIGN_DECISION);

export const solutionDesignContract: StructuredContract<SubmitDesignInput, DesignGateContext> = {
  recordedCompletion: {
    revision: architectLevel.completion?.revision ?? 'unavailable',
    levelId: architectLevel.id,
    checks: LEVEL_REGISTRY.checksOf(architectLevel.id),
  },
  id: SOLUTION_DESIGN_CONTRACT_ID,
  activityType: 'solution_architect',
  // Answers its obligation list (`documentConformance`, item by item — design-review-convergence
  // 7.3); its output carries the list, which every design reviewer attests. The documents this
  // submit renders are citable, each with its sections — an answer can cite the design's own
  // section (`…/design/design.md#Side effects`), though nothing is on disk until it is accepted.
  answersObligations: {
    answersOf: (payload) => payload.documentConformance,
    citablePaths: designCitablePaths,
    contextOf: ledgerContextOf,
  },
  // How earlier runs went is evidence a design can use (`ask_about_runs`, while
  // `RUN_ASK_TOOL=on`).
  asksAboutRuns: true,
  readyQuestionsOf: designReadyQuestions,
  readsSiblings: true,
  // A design panel (_plans/design-panel.md): several architects, one consolidator, which owes
  // every member decision, risk and proposed area an entry and revises alone.
  consolidate: solutionDesignConsolidateMode,
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: solutionDesignProtocol,
  serverName: SOLUTION_DESIGN_SERVER,
  submitTool: SUBMIT_DESIGN,
  schema: submitDesignSchema,
  // Stored designs read at the fixed ceiling, so one accepted under any value the setting allows
  // reads back (decision 5).
  storedSchema: storedSubmitDesignSchema,
  forSettings: solutionDesignForSettings,
  // The registry the decisions declare, the triage's point text and the
  // assumptions wrapper are Rogo's to fill; the model is not asked for them
  // (pipeline-efficiency #1d, `server-filled.ts`).
  advertisedSchema: advertisedDesignSchema,
  // A person's `result.json` (file mode) is shown the whole schema with the
  // high-level design required, as the gate demands it (`server-filled.ts`).
  fileSchema: fileDesignSchema,
  normalise: normaliseDesign,
  buildTools: buildSolutionDesignTools,
  buildGateContext,
  // The cited files a submission names a symbol in, read for the gate's
  // symbol rule (rule 6b).
  prepareGate: prepareDesignGate,
  gate: designGateReason,
  gateFindings: designGateFindings,
  bindDraft,
  render: renderDocs,
  historyDigest: solutionDesignHistoryDigest,
  // Both depths: a design always runs, scaled by the triage verdict (req §9).
  scenarios: ['full', 'minimal'],
  nullPayload: (scenario, ctx) => ({
    ...nullDesignPayload(
      scenario,
      ctx.requirementIds,
      ctx.incomingList?.gated === true
        ? { incoming: ctx.incomingList.entries, areaIndex: ctx.areaIndex }
        : null,
    ),
    documentConformance: cannedObligationAnswers(ledgerContextOf(ctx)),
  }),
  // The list this design leaves (15-functional-domain-gates): the engine writes it as the CR's
  // next revision once the submit is accepted, on a CR with a list. A design with none (one stored
  // before the list) revises nothing.
  functionalAreaListOf: (payload) =>
    payload.functionalAreas === undefined
      ? null
      : { entries: payload.functionalAreas, dropped: payload.droppedFunctionalAreas },
  // On a revise, the canned architect edits only the part its failed list names (3.2).
  nullRevise: (_scenario, ctx) => nullDesignRevise(ctx),
  toOutput,
  draftSchema: solutionDesignDraftSchema,
  // Read-only: the design reasons about the code, it never changes it, and
  // every document is rendered from the payload by code.
  allowedTools: [SUBMIT_WIRE, RECORD_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1); `answer_ready_check` answers its
  // ready-for-review turn without a whole resubmit (3.4); git and the change's own reads (Phase 4).
  stepTools: [
    'check_submission',
    'preview_document',
    'check_claims',
    'answer_ready_check',
    'file_at',
    'history',
    'read_file',
    'cr_record',
    'document',
    'obligations',
    'code_map',
    'decisions',
    'check_citation',
    'quote_at',
    'locate_symbol',
    'references',
    'list_files',
    'search_files',
    'spec_files',
    'verification_facts',
    'check_environment',
    'run_check',
    'check_status',
    'check_results',
    'base_checks',
    'write_experiment',
    'reset_experiment',
    'view_screen',
  ],
};

// The design contract built for one change request's frozen narrative cap
// (`design.maxNarrativeChars`, settings-registry 5.1, decision 5): the submit schema, the
// advertised shape, the file-mode shape and the submit tool's own re-parse take the cap; the
// stored schema, the renderers, `toOutput`, the gate and the canned payloads come through as
// registered. The registered contract itself at the default cap; otherwise one object per cap,
// built once. A revise run takes that contract's revise variant, also built once per cap.
type SolutionDesignContract = StructuredContract<SubmitDesignInput, DesignGateContext>;

const solutionDesignByCap = new Map<number, SolutionDesignContract>();
const reviseByCap = new Map<number, SolutionDesignContract>();

// A revise (obligation-list-review-and-scoped-revision 3.2) takes the revise variant of the
// contract built for its cap: the envelope advertised and shown, the whole design judged.
function solutionDesignForSettings(
  frozen: FrozenSettings | null,
  run?: ContractRunFacts,
): SolutionDesignContract {
  const maxNarrativeChars = frozenValue(frozen, MAX_NARRATIVE_CHARS);
  const whole = solutionDesignForCap(maxNarrativeChars);
  if (run?.revise !== true) return whole;
  const known = reviseByCap.get(maxNarrativeChars);
  if (known !== undefined) return known;
  const built = reviseVariantOf(whole, reviseDesignSchema);
  reviseByCap.set(maxNarrativeChars, built);
  return built;
}

function solutionDesignForCap(maxNarrativeChars: number): SolutionDesignContract {
  if (maxNarrativeChars === MAX_NARRATIVE_CHARS.default) return solutionDesignContract;
  const known = solutionDesignByCap.get(maxNarrativeChars);
  if (known !== undefined) return known;
  const schema = submitDesignSchemaFor({ maxNarrativeChars });
  const derived = designSchemasFor(schema);
  const built: SolutionDesignContract = {
    ...solutionDesignContract,
    schema,
    advertisedSchema: derived.advertised,
    fileSchema: derived.file,
    buildTools: solutionDesignToolsFor(schema, derived.advertised),
  };
  solutionDesignByCap.set(maxNarrativeChars, built);
  return built;
}

// ── gate context assembly ──────────────────────────────────────────────────

async function buildGateContext(input: GateContextInput): Promise<DesignGateContext> {
  const triage = designTriageFacts(input.priorOutputs, 'solution_design');
  const draft = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
  draft.hydrate(await input.persister.readOutputData(input.activityRecordId));
  const listing = await snapshotWorktree(input.worktreePath);
  const acceptedDecisionIds = await getDecisionMemory().allIds(input);
  const areaIndex = await compileAreaIndex(input.worktreePath);
  // The CR's functional area list as it stands (15-functional-domain-gates): what this design
  // completes, and whether the list's rules apply (`gated`).
  const list = await currentFunctionalAreaList(input.changeRequestId);

  return {
    areaIndex,
    incomingList: list === null ? null : { gated: list.gated, entries: list.entries },
    triage: {
      depth: triage.depth,
      mustCover: triage.mustCover,
      requiredAnalyses: triage.requiredAnalyses,
    },
    requirementIds: intakeRequirementIds(input.priorOutputs),
    // The draft as the RECORD holds it. A live session replaces this with its
    // own in-memory draft through `bindDraft`; a finalize or Null host, which
    // never builds tools, judges against this one.
    draft,
    // A listing we could not take (null) refuses no citation — see the rule 6
    // note in gate.ts.
    listing,
    // Where `prepareGate` reads the cited files from.
    worktreeRoot: input.worktreePath,
    knownDecisionMemoryIds: acceptedDecisionIds,
    // Where this submit's documents land, so the ledger counts them as citable.
    ...docsDirField(input),
    // Document conformance (doc-catalog Phase 5) — its pathExists is the
    // TRI-STATE reading of the SAME snapshot: null when it failed, so the
    // rule says "not checked" instead of silently passing citations.
    documents: {
      profile: input.documentProfile ?? null,
      pathExists: pathExistsIn(listing),
      acceptedDecisionIds,
    },
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    ...(input.revise !== undefined && { revise: input.revise }),
    presentation: {
      revision: readRevision(input.stepParameters),
      coChange: await getCoChangeIndex().partners(input.worktreePath, triage.locations),
      // The requester questions Rogo answered (#13), off the triage record.
      adoptedAssumptions: adoptedAssumptionsOf(input.priorOutputs['design_triage']),
    },
  };
}

// ── the cited files (rules 6 and 6b) ────────────────────────────────────────

// Reads, for THIS submission, every file a cited line or a non-proposed
// symbol needs the bytes of, and every cited path the listing cannot tell
// about (`citedPaths`) — bounded and contained in the worktree
// (`worktree-read.ts`) — and returns the context with what it read in
// `citedContents`. A file it could not read for a reason that is not the
// doer's is "not checked" there, which the rules skip and this logs; a path
// that is not there is the doer's. It never throws and never judges. Through
// the submit's reader when the gate hands one (`readCited`).
async function prepareDesignGate(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
  reader?: SubmitReader,
): Promise<DesignGateContext> {
  const paths = citedPaths(withCarriedFields(payload, ctx), ctx.listing, MAX_CITED_FILES);
  const reads = await readCited(paths, ctx.worktreeRoot, reader);
  if (reads === null) return { ...ctx, citedContents: new Map() };
  const notChecked = reads.flatMap((read) =>
    read.notChecked === undefined || read.notChecked === 'absent'
      ? []
      : [{ path: read.path, reason: read.notChecked }],
  );
  if (notChecked.length > 0) {
    getLogger().info(
      { contractId: SOLUTION_DESIGN_CONTRACT_ID, notChecked },
      `${SUBMIT_DESIGN}: ${String(notChecked.length)} cited file(s) not checked for their lines or symbols`,
    );
  }
  return {
    ...ctx,
    citedContents: new Map(reads.map((read) => [read.path, sourceEntryOf(read)])),
  };
}

// The engine binds the session's LIVE draft right after buildTools, before it
// hydrates it — so the reference has to be the state OBJECT, not the
// decisions it happens to hold at that moment (both hydration and every
// `record_design_decision` land after this call).
function bindDraft(gateContext: DesignGateContext, state: DraftStateView<SubmitDesignInput>): void {
  if (state instanceof DesignSessionState) gateContext.draft = state;
}

// Told, never sniffed (req §19): the gate-cycle step seeds `cycle` on every
// producer run it makes (Phase 12). Null outside a gate — the summary says
// the revision is unrecorded rather than claiming a "1" nobody verified.
function readRevision(stepParameters: Readonly<Record<string, unknown>>): number | null {
  const told = stepParameters['cycle'];
  return typeof told === 'number' && Number.isInteger(told) && told > 0 ? told : null;
}

// ── render + output ────────────────────────────────────────────────────────

// Renderers and the persisted output see the payload the GATE judged: the
// submitted one with every recorded decision merged in (gate.ts,
// `withRecordedDecisions`), so a design that recorded a decision and did not
// retype it at submit still renders and stores it.
function renderDocs(
  payload: SubmitDesignInput,
  ctx: RenderContext,
  gateCtx: DesignGateContext,
): AgentArtifact[] {
  return renderDesignDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    degraded: ctx.degraded,
    today: ctx.today,
    experiments: ctx.experiments?.(),
    payload: judgedDesign(payload, gateCtx),
    ...renderFacts(gateCtx),
  });
}

// The facts the documents report that the payload cannot carry — all from
// the gate context, which is the only channel the render seam offers.
function renderFacts(
  gateCtx: DesignGateContext,
): Pick<RenderDesignInput, 'revision' | 'decisions' | 'coChange' | 'adoptedAssumptions'> {
  return {
    revision: gateCtx.presentation.revision,
    decisions: gateCtx.draft.decisions(),
    coChange: gateCtx.presentation.coChange,
    adoptedAssumptions: gateCtx.presentation.adoptedAssumptions,
  };
}

/**
 * The functional areas a design creates: its list's new entries, or a design's from before the
 * list its `mapProposal` additions (`designAreaChanges`, the one derivation the area check and the
 * web read too) — the hoist (`proposedAreas`) 07's detailed design and the commit read.
 */
export function proposedAreasOf(
  payload: Pick<SubmitDesignInput, 'functionalAreas' | 'mapProposal'>,
): string[] {
  return designAreaChanges(payload).created;
}

function toOutput(submitted: SubmitDesignInput, ctx: DesignGateContext): StructuredOutput {
  const payload = judgedDesign(submitted, ctx);
  // Every check's full result (design-levels-adoption 5.1; plan-review-on-the-shared-doer-reviewer-
  // base 4.1): the record keeps it, and its reviewer is shown it.
  const recorded = designRecordedChecks(submitted, ctx);
  const found = recorded.filter((check) => foundSomething(check));
  if (found.length > 0) {
    getLogger().info(
      {
        contractId: SOLUTION_DESIGN_CONTRACT_ID,
        checks: found.map((check) => ({ checkId: check.checkId, codes: check.codes })),
      },
      `${SUBMIT_DESIGN}: ${String(found.length)} check(s) found something or could not check an item; recorded for the reviewer`,
    );
  }
  return designOutput(payload, ctx, recorded);
}

function designOutput(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
  recorded: ReturnType<typeof designRecordedChecks>,
): StructuredOutput {
  // req §31 — a one-way door escalates the REVIEW, so the workflow has to be
  // able to branch on it without opening the payload.
  const oneWayDoor = payload.decisions.some((decision) => decision.reversibility === 'one_way');
  const proposedAreas = proposedAreasOf(payload);
  const unmappedComponents = payload.components.filter((component) =>
    (component.areas ?? []).includes(UNMAPPED_AREA),
  ).length;
  const mapNote =
    proposedAreas.length > 0 ? `, ${String(proposedAreas.length)} area(s) proposed` : '';
  const rendered = renderedDocuments(payload, ctx);
  return writeDoerDelivery(
    DESIGN_DELIVERY,
    {
      summary: `Solution design (${payload.depth}): ${String(payload.components.length)} component(s), ${String(payload.decisions.length)} decision(s)${oneWayDoor ? ', one-way door' : ''}${mapNote}`,
      payload,
      // The routing facts (`projectStepOutput` reads them here): its depth, and whether a
      // decision is a one-way door.
      forWorkflow: { depth: payload.depth, oneWayDoor },
      delivered: {
        renderedDocuments: rendered,
        // Its pages and claims (design-levels-adoption 10.1): measured, never a gate — the
        // prompt's size guide is about 2 pages and ~10 claims.
        size: deliverySizeOf({ renderedDocuments: rendered, claims: payload.claims }),
      },
      // The map facts a reader wants without opening the payload: the areas this design would
      // add (the commit step's scope verdict counts code landing there as expected), and how much
      // of it has no home at all — the count the design card shows so `unmapped` cannot quietly
      // become the default (architect-grooms-the-code-map, risks).
      extensions: { proposedAreas, unmappedComponents },
    },
    {
      identity: {},
      // Claimed + checked, per delivered document (audit-pipeline Phase 2).
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        ctx.documents,
      ),
      // Every check's full result: the record keeps it and its reviewer is shown it.
      ...(recorded.length > 0 && { checks: recorded }),
    },
  );
}

// The rendered markdown, kept beside the payload so the review surface can
// diff revisions at the word level without re-rendering an old payload
// (web-review-surface §7).
//
// Keyed by FILE NAME, not by full path: `GateContextInput` carries no CR
// identity, so this side of the seam cannot know the directory. The host
// stamps the full repo-relative paths into `documents` from the same
// renderer, and the file name is the join key between the two.
//
// What is stored is the `## ` SECTION SEQUENCE, without the title block. The
// H1 carries CR identity and the degrade banner — presentation and run state,
// neither of which is payload content — and letting either in would make a
// renamed CR or a transient banner show up as a redline in every section.
function renderedDocuments(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
): Record<string, string> {
  return Object.fromEntries(
    placeholderRender(payload, ctx)
      // The ADR files are the decision store's, not this design's document
      // set; they belong in the artifacts, never in a design redline.
      .filter((doc) => doc.relativePath.includes('/design/'))
      .map((doc) => [
        doc.relativePath.split('/').pop() ?? doc.relativePath,
        sectionSequence(doc.content),
      ]),
  );
}

// The document set rendered under the placeholder identity below — the bytes the accepted submit
// writes, but for the title block and the directory.
function placeholderRender(payload: SubmitDesignInput, ctx: DesignGateContext): AgentArtifact[] {
  return renderDesignDocs({
    crNumber: REDLINE_CR.number,
    crSlug: REDLINE_CR.slug,
    crTitle: REDLINE_CR.title,
    degraded: false,
    // Fixed, like the CR identity above and for the same reason: a date that
    // moved would redline every section on a re-render that changed nothing.
    today: REDLINE_CR.date,
    payload: judgedDesign(payload, ctx),
    ...renderFacts(ctx),
  });
}

// Placeholder identity: it only ever reaches the title block (and the directory, which
// `designCitablePaths` re-roots), and the title block is dropped before anything is stored.
const REDLINE_CR = { number: 0, slug: 'redline', title: '', date: '0000-00-00' };

// ── citable deliverables (design-review-convergence 7.7) ───────────────────

// The documents this submit renders under the CR docs dir, at the paths the host writes them to,
// each with its content — so a `documentConformance` answer may cite the design's own section
// (`<CR docs dir>/design/design.md#Side effects`, its sections read off the content by
// `sectionsOf`), or a line of it, though nothing is on disk yet (in-session-doer-validation 1.2;
// one-citation-reader-and-shared-helpers 4.4). Computed from the same pure render the
// accepted submit writes; only the title line differs (the placeholder CR identity, one line
// either way), so every line number is the one that lands. The ADR files are the decision
// store's, not citable here.
function designCitablePaths(payload: SubmitDesignInput, ctx: DesignGateContext): CitableFile[] {
  const dir = ctx.crDocsDirRel;
  if (dir === undefined) return [];
  const placeholderDir = `${crDocsDirRel(REDLINE_CR.number, REDLINE_CR.slug)}/`;
  try {
    return placeholderRender(payload, ctx).flatMap((doc) =>
      doc.relativePath.startsWith(placeholderDir)
        ? [
            {
              path: `${dir}/${doc.relativePath.slice(placeholderDir.length)}`,
              content: doc.content,
            },
          ]
        : [],
    );
  } catch (error) {
    // A render that throws leaves the documents uncitable, never the submit judged by a crash.
    getLogger().warn(
      { contractId: SOLUTION_DESIGN_CONTRACT_ID, err: error },
      `${SUBMIT_DESIGN}: design documents not rendered for citation`,
    );
    return [];
  }
}

function docsDirField(input: GateContextInput): { crDocsDirRel?: string } {
  const rel = docsDirRelative(input.worktreePath, input.crDocsDir);
  return rel === null ? {} : { crDocsDirRel: rel };
}
