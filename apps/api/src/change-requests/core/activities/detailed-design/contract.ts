import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `detailed_design@1` structured contract (_plans/mvp-rework/07-design-split.md): the detail
// of the approved high-level design — file by file and artifact by artifact, each with the
// high-level components it serves and the functional areas it lands in. Built on the solution
// design's pattern.
//
// `buildGateContext` is where every read happens: the triage's depth and demanded analyses, the
// approved high-level design (its component keys, the areas it proposes, its risk register and
// derived requirements — what the detail resolves against), the worktree's file set and the
// compiled code map. `prepareGate` reads the files a submission cites a symbol in.

import { crFunctionalAreaListSchema } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { cannedObligationAnswers } from '../../../../governance/core/obligation-ledger/canned.js';
import type { CitableFile } from '../../../../governance/core/obligation-ledger/citable.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../../logger.js';
import type { FrozenSettings } from '../../../../platform/core/domain/settings/frozen.js';
import { sourceEntryOf } from '../../../../shared/core/domain/citation/index.js';
import { crDocsDirRel } from '../../deliverables/index.js';
import { sectionSequence } from '../../design-review/redline.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../doer-reviewer/delivery.js';
import { foundSomething } from '../../doer-reviewer/recorded-checks.js';
import { deliverySizeOf } from '../../domain/delivery-size.js';
import { currentFunctionalAreaList } from '../../domain/functional-area-list.js';
import { checkOf } from '../../levels/checks.js';
import { failedEntryIds } from '../../review-protocol/failed-list.js';
import type {
  ContractRunFacts,
  GateContextInput,
  PriorOutputs,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  designDerivedIds,
  designProposedAreas,
  designRiskIds,
  designTriageFacts,
  intakeRequirementIds,
  priorPayload,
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
import { citedPathsToRead } from '../solution-design/design-rules.js';
import type { IncomingFunctionalAreaList } from '../solution-design/gate.js';
import { detailedDesignConsolidateMode } from './consolidate.js';
import type { DetailedDesignGateContext, HighLevelComponent, HighLevelView } from './gate.js';
import {
  detailedDesignCitations,
  detailedDesignGateFindings,
  detailedDesignGateReason,
  detailedDesignRecordedChecks,
} from './gate.js';
import { detailedDesignHistoryDigest } from './history.js';
import { detailedDesignLevel } from './level.js';
import { normaliseDetailedDesign, withoutTestList } from './normalise.js';
import { nullDetailedDesignPayload } from './null-payload.js';
import { renderDetailedDesignDocs } from './renderers.js';
import { detailedDesignProtocol } from './review-protocol.js';
import type { SubmitDetailedDesignInput } from './schema.js';
import {
  reviseDetailedDesignSchema,
  storedDetailedDesignSchema,
  submitDetailedDesignSchema,
  UNMAPPED_AREA,
} from './schema.js';
import {
  advertisedBehaviourDesignSchema,
  advertisedDetailedDesignSchema,
  buildBehaviourDesignTools,
  buildDetailedDesignTools,
  DETAILED_DESIGN_CONTRACT_ID,
  DETAILED_DESIGN_SERVER,
  SUBMIT_DETAILED_DESIGN,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(DETAILED_DESIGN_SERVER, SUBMIT_DETAILED_DESIGN);

// The detailed design's delivery, as its record's one writer validates it (plan-review-on-the-
// shared-doer-reviewer-base 2.6): the stored design, its declared extension
// (`DETAILED_DESIGN_DELIVERY`).
const DETAILED_DESIGN_DELIVERY_CONTRACT = deliveryContract({
  contractId: DETAILED_DESIGN_CONTRACT_ID,
  side: 'doer',
  levelId: detailedDesignLevel.id,
  payloadSchema: storedDetailedDesignSchema,
});

export const detailedDesignContract: StructuredContract<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext
> = {
  recordedCompletion: {
    revision: detailedDesignLevel.completion?.revision ?? 'unavailable',
    levelId: detailedDesignLevel.id,
    checks: LEVEL_REGISTRY.checksOf(detailedDesignLevel.id),
  },
  id: DETAILED_DESIGN_CONTRACT_ID,
  activityType: 'detailed_design',
  // Answers its obligation list, item by item; its own document is citable by section
  // (`…/design/detailed-design.md#Side effects`), though nothing is on disk until it is accepted.
  answersObligations: {
    answersOf: (payload) => payload.documentConformance,
    citablePaths: detailedCitablePaths,
    contextOf: ledgerContextOf,
  },
  asksAboutRuns: true,
  // A detailed-design panel (_plans/mvp-rework/09-design-panel.md): several designers, one
  // consolidator, which owes every member file and artifact an entry and revises alone.
  consolidate: detailedDesignConsolidateMode,
  reviewProtocol: detailedDesignProtocol,
  serverName: DETAILED_DESIGN_SERVER,
  submitTool: SUBMIT_DETAILED_DESIGN,
  schema: submitDetailedDesignSchema,
  // A detail stored before the judge stopped reading it (verified-review-cycle 3.6, retired 11.4)
  // carries a `judgeReply` on its answers: read back with it.
  storedSchema: storedDetailedDesignSchema,
  advertisedSchema: advertisedDetailedDesignSchema,
  fileSchema: advertisedDetailedDesignSchema,
  // A file's path as the worktree keys it, a component key in the high-level design's case.
  normalise: normaliseDetailedDesign,
  // A revise takes the revise envelope (obligation-list-review-and-scoped-revision 3.2).
  forSettings: detailedDesignForSettings,
  buildTools: buildDetailedDesignTools,
  buildGateContext,
  prepareGate: prepareDetailedDesignGate,
  gate: detailedDesignGateReason,
  gateFindings: detailedDesignGateFindings,
  render: renderDocs,
  historyDigest: detailedDesignHistoryDigest,
  scenarios: ['full', 'minimal'],
  // Built from the high-level design in the gate context: the canned detail names exactly the
  // components the canned (or real) high-level design has.
  nullRevise: (_scenario, ctx) => {
    const revise = ctx.revise;
    if (ctx.reviewProtocol?.findingProtocol !== 2 || revise === undefined) return null;
    const base = revise.basePayload as SubmitDetailedDesignInput;
    const summary = [...base.summary];
    const first = summary.at(0);
    if (first === undefined) return null;
    summary.splice(0, 1, `Revised: ${first}`);
    return {
      base: { recordId: revise.baseRecordId, digest: revise.baseDigest },
      edits: [{ op: 'replace', part: 'summary', value: summary }],
      fixes: [
        {
          part: 'summary',
          entries: failedEntryIds(revise.failedList),
          reason: 'The detail now states the revised scope.',
        },
      ],
    };
  },
  nullPayload: (scenario, ctx) => ({
    ...nullDetailedDesignPayload(scenario, ctx),
    documentConformance: cannedObligationAnswers(ledgerContextOf(ctx)),
  }),
  toOutput,
  // The list this detail leaves (15-functional-domain-gates): the engine writes it as the CR's
  // next revision, `detailed_design`'s, on a CR the list gates. A detail without one revises nothing.
  functionalAreaListOf: (payload) =>
    payload.functionalAreas === undefined
      ? null
      : { entries: payload.functionalAreas, dropped: payload.droppedFunctionalAreas },
  // Read-only: the detail reasons about the code, never changes it.
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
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
    'spec_files',
    'verification_facts',
  ],
};

type DetailedDesignContract = StructuredContract<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext
>;

let behaviourVariant: DetailedDesignContract | null = null;
const reviseVariants = new WeakMap<DetailedDesignContract, DetailedDesignContract>();

function behaviourDesignContract(): DetailedDesignContract {
  behaviourVariant ??= {
    ...detailedDesignContract,
    advertisedSchema: advertisedBehaviourDesignSchema,
    fileSchema: advertisedBehaviourDesignSchema,
    buildTools: buildBehaviourDesignTools,
    normalise: (raw) => withoutTestList(normaliseDetailedDesign(raw)),
    buildGateContext: async (input) => ({
      ...(await buildGateContext(input)),
      testsDecidedLater: true,
    }),
  };
  return behaviourVariant;
}

function detailedDesignForSettings(
  _frozen: FrozenSettings | null,
  run?: ContractRunFacts,
): DetailedDesignContract {
  const whole =
    run?.testSelection === undefined ? detailedDesignContract : behaviourDesignContract();
  if (run?.revise !== true) return whole;
  const known = reviseVariants.get(whole);
  if (known !== undefined) return known;
  const built = reviseVariantOf(whole, reviseDetailedDesignSchema);
  reviseVariants.set(whole, built);
  return built;
}

// ── gate context assembly ──────────────────────────────────────────────────

async function buildGateContext(input: GateContextInput): Promise<DetailedDesignGateContext> {
  const listing = await snapshotWorktree(input.worktreePath);
  return {
    triage: triageOf(input.priorOutputs),
    highLevel: highLevelOf(input.priorOutputs),
    requirementIds: intakeRequirementIds(input.priorOutputs),
    listing,
    fileExists: pathExistsIn(listing),
    worktreeRoot: input.worktreePath,
    ...docsDirField(input),
    documents: {
      profile: input.documentProfile ?? null,
      pathExists: pathExistsIn(listing),
      acceptedDecisionIds: await getDecisionMemory().allIds(input),
    },
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    ...(input.revise !== undefined && { revise: input.revise }),
    areaIndex: await compileAreaIndex(input.worktreePath),
    // The CR's functional area list as it stands (15-functional-domain-gates).
    incomingList: await incomingListOf(input.changeRequestId),
  };
}

async function incomingListOf(changeRequestId: string): Promise<IncomingFunctionalAreaList | null> {
  const list = await currentFunctionalAreaList(changeRequestId);
  return list === null ? null : { gated: list.gated, entries: list.entries };
}

// The triage's depth and its demanded analyses (`designTriageFacts`, the architect's read too).
function triageOf(priorOutputs: PriorOutputs): DetailedDesignGateContext['triage'] {
  const { depth, requiredAnalyses } = designTriageFacts(priorOutputs, 'detailed_design');
  return { depth, requiredAnalyses };
}

// The approved high-level design, from the architect's record. Null when none is on record.
function highLevelOf(priorOutputs: PriorOutputs): HighLevelView | null {
  if (priorOutputs['solution_architect'] === undefined) return null;
  const payload = priorPayload<{
    components: unknown[];
    functionalAreas: unknown;
    interfaces: unknown;
  }>(priorOutputs, 'solution_architect');
  const listed = crFunctionalAreaListSchema.safeParse(payload.functionalAreas);
  return {
    components: (payload.components ?? []).flatMap((entry) => componentOf(entry)),
    ...(listed.success && { functionalAreas: listed.data }),
    proposedAreas: designProposedAreas(priorOutputs),
    riskIds: designRiskIds(priorOutputs),
    derivedIds: designDerivedIds(priorOutputs),
    // Its interfaces' ids (design-levels-adoption 5.1); none on a design approved before them.
    interfaceIds: interfaceIdsOf(payload.interfaces),
  };
}

function interfaceIdsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const id: unknown = Reflect.get(entry, 'id');
    return typeof id === 'string' && id !== '' ? [id] : [];
  });
}

function componentOf(entry: unknown): HighLevelComponent[] {
  if (typeof entry !== 'object' || entry === null) return [];
  const component = entry as Record<string, unknown>;
  const key = component['key'];
  if (typeof key !== 'string' || key === '') return [];
  const areas = strings(component['areas']);
  return [
    {
      key,
      name: typeof component['name'] === 'string' ? component['name'] : key,
      change: typeof component['change'] === 'string' ? component['change'] : 'modified',
      satisfies: strings(component['satisfies']),
      ...(areas.length > 0 && { areas }),
    },
  ];
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function docsDirField(input: GateContextInput): { crDocsDirRel?: string } {
  const rel = docsDirRelative(input.worktreePath, input.crDocsDir);
  return rel === null ? {} : { crDocsDirRel: rel };
}

// ── the cited files ─────────────────────────────────────────────────────────

// The files the citation rules need read for this submission — a cited line's or a non-proposed
// symbol's file, a cited path the listing cannot tell about (`citedPathsToRead`) — through the
// submit's reader when the gate hands one (`readCited`). What could not be read for a reason that
// is not the doer's is "not checked".
async function prepareDetailedDesignGate(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
  reader?: SubmitReader,
): Promise<DetailedDesignGateContext> {
  const paths = citedPathsToRead(detailedDesignCitations(payload), ctx.listing, MAX_CITED_FILES);
  const reads = await readCited(paths, ctx.worktreeRoot, reader);
  if (reads === null) return { ...ctx, citedContents: new Map() };
  const notChecked = reads.flatMap((read) =>
    read.notChecked === undefined || read.notChecked === 'absent'
      ? []
      : [{ path: read.path, reason: read.notChecked }],
  );
  if (notChecked.length > 0) {
    getLogger().info(
      { contractId: DETAILED_DESIGN_CONTRACT_ID, notChecked },
      `${SUBMIT_DETAILED_DESIGN}: ${String(notChecked.length)} cited file(s) not checked for their lines or symbols`,
    );
  }
  return {
    ...ctx,
    citedContents: new Map(reads.map((read) => [read.path, sourceEntryOf(read)])),
  };
}

// ── render + output ────────────────────────────────────────────────────────

function renderDocs(
  payload: SubmitDetailedDesignInput,
  ctx: RenderContext,
  gateCtx: DetailedDesignGateContext,
): AgentArtifact[] {
  return renderDetailedDesignDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
    highLevel: gateCtx.highLevel,
  });
}

function toOutput(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): StructuredOutput {
  // Every check's full result (design-levels-adoption 6.1; plan-review-on-the-shared-doer-reviewer-
  // base 4.1): the record keeps it, and its reviewer is shown it.
  const recorded = detailedDesignRecordedChecks(payload, ctx);
  const found = recorded.filter((check) => foundSomething(check));
  if (found.length > 0) {
    getLogger().info(
      {
        contractId: DETAILED_DESIGN_CONTRACT_ID,
        checks: found.map((check) => ({ checkId: check.checkId, codes: check.codes })),
      },
      `${SUBMIT_DETAILED_DESIGN}: ${String(found.length)} check(s) found something or could not check an item; recorded for the reviewer`,
    );
  }
  return detailedDesignOutput(payload, ctx, recorded);
}

function detailedDesignOutput(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
  recorded: ReturnType<typeof detailedDesignRecordedChecks>,
): StructuredOutput {
  const rendered = renderedDocuments(payload, ctx);
  return writeDoerDelivery(
    DETAILED_DESIGN_DELIVERY_CONTRACT,
    {
      summary: `Detailed design (${payload.depth}): ${String(payload.files.length)} file(s), ${String(payload.otherArtifacts.length)} other artifact(s)`,
      payload,
      forWorkflow: { depth: payload.depth },
      delivered: {
        // The section map of `detailed-design.md`, as the architect keeps its own: what the
        // review surface diffs and the reviewer anchors to.
        renderedDocuments: rendered,
        // Its pages and claims (design-levels-adoption 10.1): measured, never a gate — the
        // prompt's size guide is about 3 pages and ~25 claims.
        size: deliverySizeOf({ renderedDocuments: rendered, claims: payload.claims }),
      },
      // For the readers downstream (`detailedDesignFiles`, `detailedDesignAreas`): the planner
      // places these files, and a change request's overlap and permissions read the areas.
      extensions: {
        files: payload.files.map((file) => ({
          path: file.path,
          status: file.status,
          areas: file.areas ?? [],
        })),
        areas: detailAreas(payload),
      },
    },
    {
      identity: {},
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        ctx.documents,
      ),
      // Every check's full result: the record keeps it and its reviewer is shown it.
      ...(recorded.length > 0 && { checks: recorded }),
    },
  );
}

// The functional areas the detail lands in, files and artifacts alike, `unmapped` left out.
function detailAreas(payload: SubmitDetailedDesignInput): string[] {
  return [
    ...new Set(
      [...payload.files, ...payload.otherArtifacts]
        .flatMap((line) => line.areas ?? [])
        .filter((area) => area !== UNMAPPED_AREA),
    ),
  ];
}

// The `## ` section sequence of each rendered document by file name, the title block dropped — a
// renamed CR must not redline every section (as `solution-design/contract.ts`).
function renderedDocuments(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): Record<string, string> {
  return Object.fromEntries(
    placeholderRender(payload, ctx).map((doc) => [
      doc.relativePath.split('/').pop() ?? doc.relativePath,
      sectionSequence(doc.content),
    ]),
  );
}

function placeholderRender(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): AgentArtifact[] {
  return renderDetailedDesignDocs({
    crNumber: REDLINE_CR.number,
    crSlug: REDLINE_CR.slug,
    crTitle: REDLINE_CR.title,
    payload,
    highLevel: ctx.highLevel,
  });
}

const REDLINE_CR = { number: 0, slug: 'redline', title: '' };

// The document this submit renders, at the path the host writes it to, with its content — so an
// answer may cite `<CR docs dir>/design/detailed-design.md#Side effects`, its sections read off
// the content by `sectionsOf` (one-citation-reader-and-shared-helpers 4.4).
function detailedCitablePaths(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): CitableFile[] {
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
    getLogger().warn(
      { contractId: DETAILED_DESIGN_CONTRACT_ID, err: error },
      `${SUBMIT_DETAILED_DESIGN}: the detailed design not rendered for citation`,
    );
    return [];
  }
}
