// One run of the analyst, hosted or headless (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): the feature's run context the engine takes, and the prompt, from
// an intake and what its ports hold. The service opens a hosted session with
// them; the headless activity runs the contract once with them. Both paths
// build them here, so the analyst is told the same thing on either.

import path from 'node:path';

import { CR_TERMINAL_STATUSES, isAttachmentImage } from '@rogo/api-schemas';
import { readsImages } from '../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { compileAreaIndex } from '../../../governance/core/code-map-driven-governance/area-map.js';
import { areaListLines } from '../../../governance/core/code-map-driven-governance/brief.js';
import {
  getFunctionalAreaStore,
  instructionsFor,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { resolveIds } from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import { getWorkItemChangeRequests } from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import type {
  RelatedWorkItem,
  WorkItemForIntake,
} from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { type FeatureRunOwner, featureOwner } from '../domain/run-owner.js';
import { getBaseMoves } from '../ports/BaseMoves.port.js';
import {
  type ChangeRequestBrief,
  type ChangeRequestSummary,
  getChangeRequestGateway,
} from '../ports/ChangeRequestGateway.port.js';
import type { DocumentSink } from '../ports/DocumentSink.port.js';
import { getFeatureExperiments } from '../ports/FeatureExperiments.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import type { FeatureRunContext } from '../structured-contract/index.js';
import { intakeKindFor, intakeStrategy } from './kinds/registry.js';
import { getIntakeCheckouts } from './ports/IntakeCheckouts.port.js';
import { getIntakePrompts } from './ports/IntakePrompts.port.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';
import {
  buildIntakePrompt,
  type IntakePromptInput,
  type PromptCheckout,
  type RelatedChangeRequest,
  type RelatedWorkPrompt,
  type ReworkPromptInput,
  type WorkAroundPrompt,
} from './prompt.js';
import { INTAKE_KIND_PARAMETER, INTAKE_PURPOSE_PARAMETER } from './server-filled.js';
import { type OwnerShape, ownerShapeOf, shapeDecisionOf } from './shape.js';
import type { Intake, IntakeDecision } from './types.js';

const ROGO = Viewer.rogo('intake reads the work item it shapes and the change requests around it');

export const CR_INTAKE_FEATURE = 'cr-intake';
export const CR_INTAKE_ACTIVITY = 'cr_intake';

export function intakeOwner(intake: Pick<Intake, 'id' | 'customerId'>): FeatureRunOwner {
  return featureOwner(CR_INTAKE_FEATURE, intake.id, intake.customerId);
}

// The work item as the intake read it: what approve compares to refuse a
// proposal made for a work item that has changed since.
export function workItemDigest(workItem: WorkItemForIntake): string {
  return sha256(
    JSON.stringify({
      sections: workItem.sections,
      doneWhen: workItem.doneWhen,
      repositories: workItem.repositories.map((r) => r.id).toSorted((a, b) => a.localeCompare(b)),
      // Its files (_plans/target-chat-and-attachments.md, 2.5): adding a screenshot makes the
      // intake stale. Left out when there are none, so a digest from before files is the same.
      ...(workItem.attachments.length > 0 && {
        attachments: workItem.attachments.map((file) => ({ id: file.id, sha256: file.sha256 })),
      }),
      // Its proposed approach (_plans/plans-in-rogo-work-units.md, 1.7): editing it makes the
      // intake stale. Left out when there is none, so a digest from before guidance is the same.
      ...(workItem.guidance !== null && { guidance: workItem.guidance }),
    }),
  );
}

// Where the run's deliverable goes: the intake's store. The engine's
// crash-proof draft is kept on the intake; an intake writes no documents —
// approving is what makes the change requests and theirs.
export function intakeSink(intakeId: string): DocumentSink {
  const store = getIntakeStore();
  return {
    writeArtifact: (artifact) =>
      Promise.reject(
        new Error(`an intake writes no documents (asked to write ${artifact.relativePath})`),
      ),
    readDraft: () => store.readEngineDraft(intakeId),
    mergeDraft: (patch) => store.mergeEngineDraft(intakeId, patch),
  };
}

export interface PreparedIntakeRun {
  workItem: WorkItemForIntake;
  root: string;
  dirs: string[];
  // Where the pictures it takes are, outside `root`; none when it can take none.
  pictureDirs: string[];
  context: FeatureRunContext;
  prompt: { system: string; first: string };
}

// Checkouts prepared at the pinned commits, the run context, and the prompt — in the intake's
// frame (run-logging 9.1), so what it logs carries `intakeId` on the hosted path too. `followUp`:
// what the owner wrote since the last submission, for a headless run again
// (_plans/intake-reruns-and-ask-about-intake.md, 1.2).
export function prepareIntakeRun(
  intake: Intake,
  mode: 'hosted' | 'headless',
  agentId: string | null,
  today: string,
  stepParameters: Record<string, unknown> = {},
  followUp: string | null = null,
): Promise<PreparedIntakeRun> {
  return withRunContext({ intakeId: intake.id }, () =>
    prepareInFrame(intake, mode, agentId, today, stepParameters, followUp),
  );
}

async function prepareInFrame(
  intake: Intake,
  mode: 'hosted' | 'headless',
  agentId: string | null,
  today: string,
  stepParameters: Record<string, unknown>,
  followUp: string | null,
): Promise<PreparedIntakeRun> {
  const workItem = await getWorkItemReader().get(intake.customerId, intake.workItemId, ROGO);
  if (workItem === null) throw new Error(`work item ${intake.workItemId} not found`);
  const shaped = intakeKindFor(intake.kind === 'epic' ? 'epic' : workItem.kind);
  if (shaped === null)
    throw new Error(`${workItem.displayNumber} is not a work item intake shapes`);
  const kind = intakeStrategy(shaped.kind, intake.purpose);

  const pinned = Object.entries(intake.pinned).map(([repositoryId, sha]) => ({
    repositoryId,
    sha,
  }));
  const files = await attachedFiles(workItem);
  const {
    root,
    dirs,
    files: filePaths,
  } = await getIntakeCheckouts().prepare(
    intake.id,
    pinned,
    files.map(({ name, content }) => ({ name, content })),
  );
  const checkouts: PromptCheckout[] = [];
  // The work item keeps the ids it was given; one its repository's map has since renamed or split
  // is told to the analyst as what it became, every part of a split (functional-area-hierarchy
  // 2.4). A repository with no checkout keeps its ids as they are.
  const resolvedTargets = new Map<string, Map<string, string[]>>();
  for (const dir of dirs) {
    const index = await compileAreaIndex(dir.path);
    const byId = new Map<string, string[]>();
    for (const area of workItem.functionalAreas) {
      if (area.repositoryId !== dir.repositoryId) continue;
      byId.set(area.functionalAreaId, resolveIds(index, [area.functionalAreaId]));
    }
    resolvedTargets.set(dir.repositoryId, byId);
    const areaIds = [...new Set([...byId.values()].flat())];
    const map = await getFunctionalAreaStore().get(dir.repositoryId);
    checkouts.push({
      repositoryId: dir.repositoryId,
      name: dir.name,
      path: dir.path,
      sha: intake.pinned[dir.repositoryId] ?? '',
      // Every functional area as the hierarchy, indented, the deeper levels
      // by name only (functional-area-hierarchy 4.4).
      areaLines: areaListLines(index),
      instructions: map === null ? [] : instructionsFor(map, CR_INTAKE_ACTIVITY, areaIds),
    });
  }

  const store = getIntakeStore();
  const links = getWorkItemChangeRequests();
  const gateway = getChangeRequestGateway();
  const linked = await links.ofWorkItem(workItem.id, ROGO);
  const repositoryIds = workItem.repositories.map((r) => r.id);
  const text = [workItem.title, ...workItem.sections.map((s) => s.text)].join('\n');
  const decisions = await store.decisions(intake.id);
  const plan = intake.kind === 'epic' ? await links.planOf(workItem.id) : null;
  const shape = shapeForPrompt(intake, decisions);
  const prompts = getIntakePrompts();
  const prompt = buildIntakePrompt({
    base: await prompts.base(mode),
    kindSection: kind.promptSection(workItem, shape?.shape),
    blocks: await Promise.all(kind.blocks.map((name) => prompts.block(name))),
    workItem: withResolvedTargets(workItem, resolvedTargets),
    doneWhen: intake.doneWhen,
    checkouts,
    carried: decisions
      .filter((d) => d.source === 'carried')
      .map((d) => ({ id: d.id, decision: d.decision, chosen: d.chosen, reason: d.reason })),
    ...(await rerunParts(intake, decisions)),
    ownerShape: shape ?? null,
    followUp,
    existing: await gateway.summaries(
      linked.map((link) => link.changeRequestId),
      ROGO,
    ),
    workAround: await workAroundInput(intake.customerId, workItem.id),
    similarWorkItems: await getWorkItemReader().similar(intake.customerId, workItem.id, ROGO),
    // An aid: when the similarity index cannot answer, the analyst reads on
    // without it.
    similarChangeRequests: await gateway
      .similar({ repositoryIds, text, limit: 5 }, ROGO)
      .catch((error: unknown) => {
        getLogger().warn({ err: error }, 'cr_intake.similar.unavailable');
        return [];
      }),
    epicPlan: plan?.plan ?? null,
    attachments: files.map((file, n) => ({
      filename: file.filename,
      path: path.relative(root, filePaths.at(n) ?? file.name),
      image: isAttachmentImage(file.contentType),
    })),
    seesImages: await seesImages(agentId),
    rework:
      intake.purpose === 'rework' && plan !== null
        ? await reworkInput(
            intake.reason ?? '',
            linked.map((l) => l.changeRequestId),
            plan.createdAt,
          )
        : null,
  });

  const documents = intakeSink(intake.id);
  const stepFacts = await getFeatureExperiments().open(
    intake.id,
    documents,
    checkouts.map(({ repositoryId, name, sha }) => ({ repositoryId, name, sha })),
  );
  // The pictures it takes lie outside its checkouts.
  const pictureDirs =
    stepFacts.screens === undefined ? [] : [await getFeatureExperiments().folderOf(intake.id)];
  const context: FeatureRunContext = {
    owner: intakeOwner(intake),
    workspace: { cwd: root, readOnlyDirs: [...dirs.map((dir) => dir.path), ...pictureDirs] },
    documents,
    stepFacts,
    stepKey: `intake-${String(intake.number)}`,
    activityType: CR_INTAKE_ACTIVITY,
    agentId,
    today,
    // The kind and purpose it shapes, for the tools' advertised `notes` (model-step-tools 2.2).
    stepParameters: {
      ...stepParameters,
      [INTAKE_KIND_PARAMETER]: shaped.kind,
      [INTAKE_PURPOSE_PARAMETER]: intake.purpose,
    },
    priorOutputs: {},
  };
  return { workItem, root, dirs: dirs.map((dir) => dir.path), pictureDirs, context, prompt };
}

// The owner's shape, for a work item that takes one change request (3.3): an Epic's intake and a
// rework take as many as the plan needs, so a shape there says nothing.
function shapeForPrompt(
  intake: Intake,
  decisions: readonly IntakeDecision[],
): { shape: OwnerShape; source: 'owner' | 'carried' } | null {
  if (intake.kind === 'epic' || intake.purpose === 'rework') return null;
  const decision = shapeDecisionOf(decisions);
  const shape = ownerShapeOf(decisions);
  if (decision === undefined || shape === undefined) return null;
  return { shape, source: decision.source === 'carried' ? 'carried' : 'owner' };
}

// What a run again is told beside the case (_plans/intake-reruns-and-ask-about-intake.md, 1.2): the
// decisions so far besides the carried ones, and the last SUBMITTED version — a newer draft is not
// what the owner read.
async function rerunParts(
  intake: Intake,
  decisions: readonly IntakeDecision[],
): Promise<Pick<IntakePromptInput, 'recorded' | 'lastProposal'>> {
  const last =
    intake.submittedVersion === null
      ? null
      : await getIntakeStore().proposalAt(intake.id, intake.submittedVersion);
  return {
    recorded: decisions
      .filter((d) => d.source !== 'carried')
      .map((d) => ({
        id: d.id,
        decision: d.decision,
        chosen: d.chosen,
        reason: d.reason,
        source: d.source,
      })),
    lastProposal: last === null ? null : { version: last.version, proposal: last.proposal },
  };
}

// How many other open work items of its projects the analyst is shown.
const OPEN_IN_PROJECTS_LIMIT = 15;

// The work around the work item (what it comes after, what comes after it, the other open work of
// its projects), each with its change requests and where they are; the briefs of those it comes
// after, which the analyst builds on even while in flight.
async function workAroundInput(customerId: string, workItemId: string): Promise<WorkAroundPrompt> {
  const around = await getWorkItemReader().workAround(
    customerId,
    workItemId,
    {
      openLimit: OPEN_IN_PROJECTS_LIMIT,
    },
    ROGO,
  );
  const gateway = getChangeRequestGateway();
  const all = [...around.comesAfter, ...around.comesBefore, ...around.openInProjects];
  const crIds = [...new Set(all.flatMap((item) => item.changeRequestIds))];
  const summaries = new Map(
    (crIds.length === 0 ? [] : await gateway.summaries(crIds, ROGO)).map((s) => [s.id, s]),
  );
  const afterCrIds = [...new Set(around.comesAfter.flatMap((item) => item.changeRequestIds))];
  const briefs: ReadonlyMap<string, ChangeRequestBrief> =
    afterCrIds.length === 0 ? new Map() : await gateway.briefs(afterCrIds, ROGO);
  const toPrompt = (item: RelatedWorkItem, withBriefs: boolean): RelatedWorkPrompt => ({
    displayNumber: item.displayNumber,
    title: item.title,
    status: item.status,
    sections: item.sections,
    doneWhen: item.doneWhen,
    changeRequests: item.changeRequestIds.flatMap((id) => {
      const summary = summaries.get(id);
      if (summary === undefined) return [];
      return [
        relatedChangeRequest(summary, withBriefs ? (briefs.get(id)?.requirements ?? '') : ''),
      ];
    }),
  });
  return {
    comesAfter: around.comesAfter.map((item) => toPrompt(item, true)),
    comesBefore: around.comesBefore.map((item) => toPrompt(item, false)),
    openInProjects: around.openInProjects.map((item) => toPrompt(item, false)),
  };
}

function relatedChangeRequest(cr: ChangeRequestSummary, brief: string): RelatedChangeRequest {
  let where: RelatedChangeRequest['where'] = 'running';
  if (cr.status === 'completed') where = 'landed';
  else if (CR_TERMINAL_STATUSES.has(cr.status)) where = 'closed';
  else if (cr.status === 'draft' && cr.startedBy === null) where = 'draft';
  return {
    repositoryName: cr.repositoryName,
    displayNumber: cr.displayNumber,
    title: cr.title,
    status: cr.status,
    where,
    brief,
  };
}

// The work item with each target as its repository's map has it now: a former id becomes what it
// became, every part of a split, each id once per repository, in the order given — the first
// target's first part stays the primary.
function withResolvedTargets(
  workItem: WorkItemForIntake,
  resolved: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>,
): WorkItemForIntake {
  const seen = new Set<string>();
  const functionalAreas = workItem.functionalAreas.flatMap((area) =>
    (resolved.get(area.repositoryId)?.get(area.functionalAreaId) ?? [area.functionalAreaId])
      .filter((id) => {
        const key = `${area.repositoryId}:${id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((functionalAreaId) => ({ ...area, functionalAreaId })),
  );
  return { ...workItem, functionalAreas };
}

// The work item's files, read for the checkout to write beside the code
// (_plans/target-chat-and-attachments.md, 2.5), each named `<id8>-<safe name>`. One whose bytes are
// gone is left out.
async function attachedFiles(
  workItem: WorkItemForIntake,
): Promise<{ name: string; filename: string; contentType: string; content: Buffer }[]> {
  const files = [];
  for (const attachment of workItem.attachments) {
    const read = await getAttachments().read(attachment.id);
    if (read === null) continue;
    files.push({
      name: `${attachment.id.slice(0, 8)}-${safeName(attachment.filename)}`,
      filename: attachment.filename,
      contentType: attachment.contentType,
      content: read.content,
    });
  }
  return files;
}

function safeName(filename: string): string {
  const safe = filename
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 120);
  return safe === '' ? 'file' : safe;
}

// Whether the agent's harness shows the model an image it reads; no agent, no.
async function seesImages(agentId: string | null): Promise<boolean> {
  if (agentId === null) return false;
  const agent = await getAgentService().findById(agentId);
  return agent === null ? false : readsImages(agentConfigForAssignment(agent).harness);
}

// What a rework is told beside the plan (stage 4, 9b): each of the Epic's change requests with
// where it is, its brief and, once started, its documents; and what landed on each of their
// repositories since the plan was written.
async function reworkInput(
  reason: string,
  changeRequestIds: string[],
  planWrittenAt: string,
): Promise<ReworkPromptInput> {
  const gateway = getChangeRequestGateway();
  const summaries = await gateway.summaries(changeRequestIds, ROGO);
  const briefs = await gateway.briefs(changeRequestIds, ROGO);
  const documents = getProducedDocumentRepository();
  const changeRequests: ReworkPromptInput['changeRequests'] = [];
  for (const cr of summaries) {
    let where: 'draft' | 'running' | 'closed' = 'running';
    if (cr.status === 'draft' && cr.startedBy === null) where = 'draft';
    else if (CR_TERMINAL_STATUSES.has(cr.status)) where = 'closed';
    const brief = briefs.get(cr.id);
    const docs =
      where === 'draft' || brief === undefined
        ? []
        : [
            ...(await documents.underPath(cr.id, `${brief.documentsPath}/design/`)),
            ...(await documents.underPath(cr.id, brief.planPath)),
          ];
    changeRequests.push({
      id: cr.id,
      displayNumber: cr.displayNumber,
      repositoryName: cr.repositoryName,
      title: cr.title,
      where,
      status: cr.status,
      brief: brief?.requirements ?? '',
      documents: docs.map((d) => ({ path: d.path, content: d.content })),
    });
  }
  const repositories = new Map(summaries.map((s) => [s.repositoryId, s.repositoryName]));
  const landed: ReworkPromptInput['landed'] = [];
  for (const [repositoryId, repositoryName] of repositories) {
    const result = await getBaseMoves().since(repositoryId, { at: planWrittenAt });
    landed.push(
      'unknown' in result
        ? { repositoryName, commits: [], unknown: `could not be read (${result.unknown})` }
        : {
            repositoryName,
            unknown: null,
            commits: result.commits.map((c) => ({
              sha: c.sha,
              subject: c.subject,
              functionalAreas: c.functionalAreas.map((a) => a.functionalAreaId),
            })),
          },
    );
  }
  return { reason, changeRequests, landed };
}
