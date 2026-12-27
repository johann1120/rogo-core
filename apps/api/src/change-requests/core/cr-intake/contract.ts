// `cr_intake@1` — change request intake's analyst as a structured contract
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e), run as a
// feature's run: its owner is the intake, its workspace the read-only
// checkouts of the work item's repositories, its deliverable the submitted
// proposal kept in the intake's own store. Registered from `wiring.ts`, the
// one place allowed to import the feature.
//
// The gate is the feature's (`gate/`): every rule for the kind, every finding
// at once. It reads the frozen "Done when" lines and each repository's code
// map and files, all gathered once before the run, and the questions asked
// and decisions recorded — the earlier ones from the store, this run's live
// from the draft.

import {
  type CompiledAreaIndex,
  CR_TERMINAL_STATUSES,
  type Proposal,
  proposalSchema,
  type RecordDecisionInput,
} from '@rogo/api-schemas';
import { compileAreaIndex } from '../../../governance/core/code-map-driven-governance/area-map.js';
import { resolveIds } from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import { knownAreaIds as knownAreaIdsOf } from '../../../governance/core/code-map-driven-governance/labels.js';
import { topLevelFunctionalArea } from '../../../governance/core/code-map-driven-governance/new-functional-areas.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Listing } from '../../../shared/core/domain/citation/index.js';
import { getWorkItemChangeRequests } from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import type { WorkItemForIntake } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { getChangeRequestGateway } from '../ports/ChangeRequestGateway.port.js';
import type {
  ContractScenario,
  DraftStateView,
  FeatureContract,
  FeatureGateContextInput,
  StructuredOutput,
} from '../structured-contract/index.js';
import {
  READ_ONLY_DISALLOWED_TOOLS,
  stepOutputContract,
  toolWireName,
  writeStepOutput,
} from '../structured-contract/index.js';
import { snapshotWorktree } from '../structured-contract/worktree-snapshot.js';
import { formatFindings, type GateFinding, gateFor } from './gate/index.js';
import type { IntakeGateContext } from './gate/rules.js';
import type { IntakeKindName } from './kinds/kind.js';
import { nullProposal, nullReworkProposal, type ReworkedChangeRequest } from './null-proposals.js';
import { getIntakeCheckouts } from './ports/IntakeCheckouts.port.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';
import { advertisedProposalSchema, numberProposalCriteria } from './server-filled.js';
import { ownerShapeOf, SHAPE_DECISION_ID, shapeDecisionOf, shapeIsStale } from './shape.js';
import {
  ASK_OWNER,
  buildIntakeTools,
  CONSUMED_REVISION_PARAMETER,
  CR_INTAKE_CONTRACT_ID,
  CR_INTAKE_SERVER,
  IntakeDraftState,
  RECORD_DECISION,
  RECORD_OWNER_SHAPE,
  SUBMIT_PROPOSAL,
  UPDATE_PROPOSAL,
} from './tools.js';
import type { IntakeDecision } from './types.js';

const ROGO = Viewer.rogo('intake reads the work item it shapes and the change requests around it');

// The gate's context for this run: everything the rules read, gathered once,
// plus the live draft (bound after the tools are built).
export interface CrIntakeGateContext {
  intakeId: string;
  // The owner revision a headless pass read in (1.7); absent on a hosted session, whose submit is
  // where a stale owner shape is refused (decision 2).
  consumedRevision?: number;
  base: Omit<IntakeGateContext, 'askedQuestionIds' | 'recordedDecisionIds'>;
  earlierQuestionIds: string[];
  earlierDecisionIds: string[];
  // Every decision recorded before this run — the form's, the earlier
  // intakes', the conversation's — for the Null host's proposal to keep.
  earlierDecisions: RecordDecisionInput[];
  workItem: WorkItemForIntake;
  // Which canned proposal the Null host submits (the hermetic path): chosen
  // by the run's step parameters, else by the kind.
  nullScenario: 'one_cr' | 'epic_two_crs' | 'needs_epic';
  // Per repository, the functional area the Null host names (`nullPrimaryOf`): its first top-level,
  // non-cross-cutting declared one. Absent for a repository whose map declares none.
  nullPrimaryAreas: ReadonlyMap<string, string>;
  // A rework of an Epic's plan (stage 4, 9b): its gate and the Null host's proposal read these.
  purpose: 'shape' | 'rework';
  reworked: ReworkedChangeRequest[];
  draft?: IntakeDraftState;
}

// Every finding the kind's rules raise, against the questions asked and the
// decisions recorded so far — the earlier ones and this run's live ones.
function findingsOf(proposal: Proposal, ctx: CrIntakeGateContext): GateFinding[] {
  return gateFor(ctx.base.kind, ctx.purpose)(proposal, {
    ...ctx.base,
    askedQuestionIds: [...ctx.earlierQuestionIds, ...(ctx.draft?.askedQuestionIds ?? [])],
    recordedDecisionIds: [...ctx.earlierDecisionIds, ...(ctx.draft?.recordedDecisionIds ?? [])],
  });
}

// Its step output, as its declaration types it (plan-review-on-the-shared-doer-reviewer-base 2.6):
// no level's doer or reviewer, so the flat shape, every hoisted field declared once in
// `@rogo/api-schemas`.
const STEP_OUTPUT = stepOutputContract({
  contractId: CR_INTAKE_CONTRACT_ID,
  payloadSchema: proposalSchema,
});

export const crIntakeContract: FeatureContract<Proposal, CrIntakeGateContext> = {
  runs: 'feature',
  id: CR_INTAKE_CONTRACT_ID,
  activityType: 'cr_intake',
  serverName: CR_INTAKE_SERVER,
  submitTool: SUBMIT_PROPOSAL,
  schema: proposalSchema,
  // The proposal less what Rogo fills (model-step-tools 2.2): each criterion's id.
  advertisedSchema: advertisedProposalSchema(),
  // Each proposed change request's criteria numbered by position, as the request intake's are.
  normalise: (raw) => numberProposalCriteria(raw),
  buildTools: buildIntakeTools,
  buildGateContext,
  gate: (proposal, ctx) => formatFindings(findingsOf(proposal, ctx)),
  // Each finding's rule as its code (design-review-convergence 1.1).
  gateFindings: (proposal, ctx) =>
    findingsOf(proposal, ctx).map((finding) => ({ code: finding.rule, reason: finding.message })),
  // The owner's shape resolved again at every submit (3.2): the person may decide it, or the
  // analyst record it from their words, while the run is on.
  prepareGate: withOwnerShape,
  bindDraft: (ctx, state: DraftStateView<Proposal>) => {
    if (state instanceof IntakeDraftState) ctx.draft = state;
  },
  // The proposal is the deliverable, and it is kept in the intake's store by
  // the tools; nothing is written as a document. Approving it is what makes
  // the change requests and their documents.
  render: () => [],
  scenarios: ['minimal', 'full'],
  nullPayload: (_scenario: ContractScenario, ctx) => ({
    ...(ctx.purpose === 'rework'
      ? nullReworkProposal(ctx.workItem, ctx.reworked, ctx.nullPrimaryAreas)
      : nullProposal(ctx.nullScenario, ctx.workItem, ctx.nullPrimaryAreas)),
    decisions: ctx.earlierDecisions,
  }),
  toOutput,
  allowedTools: [
    ...[UPDATE_PROPOSAL, ASK_OWNER, RECORD_DECISION, RECORD_OWNER_SHAPE, SUBMIT_PROPOSAL].map(
      (tool) => toolWireName(CR_INTAKE_SERVER, tool),
    ),
    'Read',
    'Grep',
    'Glob',
  ],
  // It reads and asks; nothing can write, and the checkouts are read-only too.
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1); its checkouts' files (4.1).
  stepTools: [
    'check_submission',
    'read_file',
    'obligations',
    'code_map',
    'locate_symbol',
    'references',
    'quote_at',
    'check_citation',
    'list_files',
    'search_files',
    'spec_files',
    'file_at',
    'history',
    'check_environment',
    'run_check',
    'check_status',
    'check_results',
    'write_experiment',
    'reset_experiment',
    'view_screen',
  ],
  asksAboutRuns: true,
};

async function buildGateContext(input: FeatureGateContextInput): Promise<CrIntakeGateContext> {
  const intakeId = input.owner.id;
  const store = getIntakeStore();
  const intake = await store.get(intakeId);
  if (intake === null) throw new Error(`intake ${intakeId} not found`);
  const workItem = await getWorkItemReader().get(intake.customerId, intake.workItemId, ROGO);
  if (workItem === null) throw new Error(`work item ${intake.workItemId} not found`);

  // Each repository's code map and files, read from its pinned checkout. The
  // known ids are the map's tri-state (`knownAreaIds`,
  // _plans/functional-areas/functional-area-hierarchy.md, step 2.2):
  // undefined only for a repository with no map at all; a map that declares
  // nothing, or is broken, knows no id but `unmapped`. Former ids are known:
  // an old id still names what it became (step 2.4).
  const { dirs } = await getIntakeCheckouts().prepare(intakeId, pinnedOf(intake.pinned));
  const knownAreaIds = new Map<string, string[] | undefined>();
  const listings = new Map<string, Listing | null>();
  const indexes = new Map<string, CompiledAreaIndex>();
  for (const dir of dirs) {
    const index = await compileAreaIndex(dir.path);
    indexes.set(dir.repositoryId, index);
    knownAreaIds.set(dir.repositoryId, knownAreaIdsOf(index));
    listings.set(dir.repositoryId, await snapshotWorktree(dir.path));
  }
  // The work item keeps the ids it was given; each target also carries what its repository's map
  // resolves it to now (step 2.4), so the Epic's coverage rule reads either.
  const targetedAreas = workItem.functionalAreas.map((area) => {
    const index = indexes.get(area.repositoryId);
    return index === undefined
      ? area
      : { ...area, became: resolveIds(index, [area.functionalAreaId]) };
  });

  const kind = intake.kind;
  const requested = input.stepParameters['nullScenario'];
  const questions = await store.questions(intakeId);
  const decisions = await store.decisions(intakeId);
  const rework = intake.purpose === 'rework' ? await reworkOf(workItem.id) : null;
  // eslint-disable-next-line security/detect-object-injection -- a fixed key of the tools module
  const consumedRevision = input.stepParameters[CONSUMED_REVISION_PARAMETER];
  return {
    intakeId,
    ...(typeof consumedRevision === 'number' && { consumedRevision }),
    purpose: intake.purpose,
    reworked: rework?.carried ?? [],
    base: {
      kind,
      ...shapeOf(decisions, intake.ownerRevision, typeof consumedRevision === 'number'),
      doneWhen: intake.doneWhen,
      workItemRepositoryIds: workItem.repositories.map((r) => r.id),
      customerRepositoryIds: [
        ...workItem.repositories.map((r) => r.id),
        ...workItem.otherRepositories.map((r) => r.id),
      ],
      knownAreaIds,
      listings,
      targetedAreas,
      ...(rework !== null && { rework: rework.byState }),
    },
    earlierQuestionIds: questions.map((q) => q.id),
    earlierDecisionIds: decisions.map((d) => d.id),
    earlierDecisions: decisions.map((d) => ({
      id: d.id,
      decision: d.decision,
      chosen: d.chosen,
      reason: d.reason,
      source: d.source,
      ...(d.questionId !== null && { questionId: d.questionId }),
      ...(d.location !== null && { location: d.location }),
    })),
    workItem,
    nullScenario: nullScenarioOf(requested, kind),
    nullPrimaryAreas: new Map(
      [...indexes].flatMap(([repositoryId, index]) => {
        const primary = nullPrimaryOf(index);
        return primary === null ? [] : [[repositoryId, primary] as const];
      }),
    ),
  };
}

// The owner's shape for the gate: absent when none was decided. Its staleness is judged only where
// the run carries no owner revision (hosted): a headless pass's submit against an older revision
// already leaves the intake un-submitted, and the run goes again (1.5).
function shapeOf(
  decisions: readonly IntakeDecision[],
  ownerRevision: number,
  guarded: boolean,
): Pick<IntakeGateContext, 'ownerShape' | 'ownerShapeStale'> {
  const decision = shapeDecisionOf(decisions);
  const shape = ownerShapeOf(decisions);
  if (shape === undefined) return {};
  return {
    ownerShape: shape,
    ...(!guarded && shapeIsStale(decision, ownerRevision) && { ownerShapeStale: true }),
  };
}

async function withOwnerShape(
  _proposal: Proposal,
  ctx: CrIntakeGateContext,
): Promise<CrIntakeGateContext> {
  const store = getIntakeStore();
  const [intake, decisions] = await Promise.all([
    store.get(ctx.intakeId),
    store.decisions(ctx.intakeId),
  ]);
  if (intake === null) return ctx;
  // What the run started with is replaced by what the store holds now.
  const base = { ...ctx.base };
  delete base.ownerShape;
  delete base.ownerShapeStale;
  const shape = shapeOf(decisions, intake.ownerRevision, ctx.consumedRevision !== undefined);
  // A shape decided during the run is one of the decisions the proposal keeps.
  const earlierDecisionIds =
    shape.ownerShape !== undefined && !ctx.earlierDecisionIds.includes(SHAPE_DECISION_ID)
      ? [...ctx.earlierDecisionIds, SHAPE_DECISION_ID]
      : ctx.earlierDecisionIds;
  return { ...ctx, earlierDecisionIds, base: { ...base, ...shape } };
}

// The Epic's change requests by where they are, for a rework's gate (stage 4, 9b): a draft nobody
// started, one that runs, one that is closed; and those that go on, for the Null host.
async function reworkOf(epicId: string): Promise<{
  byState: NonNullable<IntakeGateContext['rework']>;
  carried: ReworkedChangeRequest[];
}> {
  const links = await getWorkItemChangeRequests().ofWorkItem(epicId, ROGO);
  const summaries = await getChangeRequestGateway().summaries(
    links.map((l) => l.changeRequestId),
    ROGO,
  );
  const drafts = summaries.filter((s) => s.status === 'draft' && s.startedBy === null);
  const closed = summaries.filter((s) => CR_TERMINAL_STATUSES.has(s.status));
  const running = summaries.filter((s) => !drafts.includes(s) && !closed.includes(s));
  return {
    byState: {
      drafts: drafts.map((s) => s.id),
      running: running.map((s) => s.id),
      closed: closed.map((s) => s.id),
    },
    carried: summaries
      .filter((s) => s.status !== 'cancelled' && s.status !== 'failed')
      .map((s) => ({ id: s.id, repositoryId: s.repositoryId, title: s.title })),
  };
}

function pinnedOf(pinned: Record<string, string>): { repositoryId: string; sha: string }[] {
  return Object.entries(pinned).map(([repositoryId, sha]) => ({ repositoryId, sha }));
}

function toOutput(proposal: Proposal): StructuredOutput {
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `Change request intake: ${proposal.verdict.outcome} — ${String(proposal.changeRequests.length)} change request(s)`,
    contractId: CR_INTAKE_CONTRACT_ID,
    payload: proposal,
    documents: [],
    verdict: proposal.verdict.outcome,
    changeRequests: proposal.changeRequests.map((cr) => cr.key),
  });
}

// The step parameter when it names one, else the kind's own.
function nullScenarioOf(
  requested: unknown,
  kind: IntakeKindName,
): CrIntakeGateContext['nullScenario'] {
  if (requested === 'one_cr' || requested === 'epic_two_crs' || requested === 'needs_epic') {
    return requested;
  }
  return kind === 'epic' ? 'epic_two_crs' : 'one_cr';
}

// The functional area a Null change request names on a mapped repository: the first top-level,
// non-cross-cutting one the map defines, in the map's order. Null when it defines none.
export function nullPrimaryOf(index: CompiledAreaIndex): string | null {
  return topLevelFunctionalArea(index);
}
