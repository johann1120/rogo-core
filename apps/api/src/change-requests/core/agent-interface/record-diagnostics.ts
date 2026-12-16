// Record diagnosis is a reader. It never starts a run, saves a draft or executes a submit tool.
import {
  panelInputSchema,
  readDelivery,
  type SavedCompletionView,
  submitRejectionSchema,
} from '@rogo/api-schemas';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import {
  panelMembersOf,
  panelRunContextOf,
} from '../../../agent-execution/core/assignments/panel-run.js';
import {
  type DocumentProfile,
  documentProfileSchema,
  parseDocumentsProfile,
} from '../../../governance/core/document-driven-governance/profile.js';
import { knownFactsEnginePorts } from '../../../governance/core/known-facts/engine-port.js';
import { getAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { resolvePlanPhaseId } from '../activities/plan-phase-id.js';
import { savedCompletionForRecord } from '../completion/saved-read.js';
import { crDocsDirRel, crDocumentsProfileRel } from '../deliverables/index.js';
import type { PanelRunContext } from '../domain/activity-panel.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import { contextRequirementsSchema } from '../domain/context-requirement-schema.js';
import { activityOwner } from '../domain/run-owner.js';
import { stageOfActivity } from '../levels/levels.js';
import { getActivityCatalog } from '../ports/ActivityCatalog.port.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { getPlanFileStore } from '../ports/PlanFileStore.port.js';
import { getStepCommentService } from '../ports/StepCommentService.port.js';
import {
  collectPriorOutputForRun,
  functionalAreaListPorts,
  priorOutputsOfRun,
  reviewProtocolPorts,
  runFactsOf,
} from '../review-protocol/engine-ports.js';
import { reviseOf } from '../review-protocol/revise-base.js';
import { runToolsPorts } from '../run-tools/registry.js';
import { runReadsPorts } from '../scope/run-reads.js';
import { DraftState } from '../structured-contract/draft-state.js';
import { contractForRun, createEngine, createFinalizeHost } from '../structured-contract/index.js';
import { carriedAnswersOf } from '../structured-contract/revise-carry.js';
import {
  completionCheckIdsOf,
  diagnoseSubmission,
} from '../structured-contract/submission-diagnostic.js';

export class RecordDiagnosisRefused extends Error {}

export async function diagnosisRecord(
  changeRequestId: string,
  activityRecordId: string,
): Promise<ActivityRecordRow> {
  const record = await getCrStore().attempts.get(activityRecordId);
  if (record?.changeRequestId !== changeRequestId)
    throw new RecordDiagnosisRefused('Record not found.');
  return record;
}

async function panelOf(record: ActivityRecordRow): Promise<PanelRunContext | undefined> {
  if (record.inputData?.['panel'] === undefined) return undefined;
  const panel = panelInputSchema.parse(record.inputData['panel']);
  if (panel.role === 'member') return { role: 'member', key: panel.key };
  const execution = { ...panel, agentId: record.agentId ?? '', panelKeys: panel.keys };
  const members = await panelMembersOf(
    execution,
    await getCrStore().attempts.list(record.changeRequestId),
  );
  return panelRunContextOf(execution, members);
}

async function profileOf(
  record: ActivityRecordRow,
  repositoryId: string,
  crNumber: number,
  slug: string,
): Promise<DocumentProfile | null> {
  const saved = record.documentsDelivered;
  if (saved?.['roundProfile'] !== undefined)
    return saved['roundProfile'] === null
      ? null
      : documentProfileSchema.parse(saved['roundProfile']);
  if (!Array.isArray(saved?.['delivered'])) return null;
  const delivered = saved['delivered'].filter(isRecord);
  if (delivered.length === 0) return null;
  const raw = await getGitService().readFile(
    repositoryId,
    record.changeRequestId,
    crDocumentsProfileRel(crNumber, slug),
  );
  if (raw === null)
    throw new RecordDiagnosisRefused('This old record’s delivered document bytes are unavailable.');
  const profile = parseDocumentsProfile(raw);
  const ids = new Map(delivered.map((row) => [row['id'], row['digest']]));
  const entries = profile.entries.filter((entry) => ids.has(entry.id));
  if (entries.length !== ids.size || entries.some((entry) => ids.get(entry.id) !== entry.digest))
    throw new RecordDiagnosisRefused(
      'This old record’s delivered document versions are unavailable.',
    );
  const stage = stageOfActivity(record.activityType);
  return {
    ...profile,
    profileDigest: String(saved['profileDigest']),
    entries: entries.map((entry) => ({
      ...entry,
      ...(stage === undefined ? {} : { obligationStage: stage }),
    })),
  };
}

export async function prepareRecordDiagnosis(record: ActivityRecordRow) {
  const cr = await getChangeRequestService().findById(record.changeRequestId);
  const activity = await getActivityCatalog().findByType(record.activityType);
  if (cr === null || activity?.structuredContract == null)
    throw new RecordDiagnosisRefused('This record has no structured submit contract.');
  const facts = await runFactsOf(cr.id, record.id);
  const contract = await contractForRun(
    activity.structuredContract,
    cr.id,
    (id) => getFrozenSettings().read(id),
    facts,
  );
  const priorOutputs = await priorOutputsOfRun(cr.id, record.id, {});
  for (const requirement of contextRequirementsSchema.parse(activity.contextRequirements)) {
    if (requirement.kind === 'prior_output')
      await collectPriorOutputForRun(
        priorOutputs,
        requirement,
        record.activityType,
        cr.id,
        facts.upstreamReads,
      );
  }
  const worktreePath = await getGitService().resolveWorktreePath(cr.repositoryId, cr.id);
  const crDocsDir = `${worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
  const persister = getArtifactPersister();
  const stepKey = record.inputData?.['stepKey'];
  if (typeof stepKey !== 'string')
    throw new RecordDiagnosisRefused('This record has no stored step key.');
  const panel = await panelOf(record);
  const prepared = await createEngine({
    inspection: true,
    persister,
    comments: getStepCommentService(),
    audit: getAuditEmitter(),
    ...reviewProtocolPorts(),
    ...functionalAreaListPorts(),
    ...knownFactsEnginePorts(),
    ...runToolsPorts(),
    ...runReadsPorts(),
  }).prepare({ contract, activityRole: activity.role }, createFinalizeHost(null), {
    owner: activityOwner(record.id, cr.id),
    activityRecordId: record.id,
    changeRequestId: cr.id,
    phaseId: record.phaseId,
    activityType: record.activityType,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    crTitle: cr.title,
    repositoryId: cr.repositoryId,
    worktreePath,
    crDocsDir,
    stepKey,
    priorOutputs,
    stepParameters: await persister.readStepParameters(record.id),
    documents: await profileOf(record, cr.repositoryId, cr.crNumber, cr.slug),
    planPhaseId: await resolvePlanPhaseId(
      { phaseId: record.phaseId, worktreePath, crDocsDir },
      {
        readPhase: (id) => getPhaseService().findById(id),
        readLegacyPlan: (root, docs) => getPlanFileStore().read(root, docs, cr.id),
      },
      facts,
    ),
    today: new Date().toISOString().slice(0, 10),
    agentId: record.agentId,
    ...(facts.designCorrection === undefined ? {} : { designCorrection: facts.designCorrection }),
    ...(facts.reviewedDeliveries === undefined
      ? {}
      : { reviewedDeliveries: facts.reviewedDeliveries }),
    ...(facts.upstream === undefined ? {} : { upstream: facts.upstream }),
    ...(facts.reviewed === undefined ? {} : { reviewed: facts.reviewed }),
    ...(panel === undefined ? {} : { panel }),
  });
  return { contract, prepared, worktreePath };
}

type RecordDiagnosis = Omit<ActivityRecordRow, 'outputData'> & {
  outputData: ReturnType<typeof readDelivery>;
  completion: SavedCompletionView;
  details: unknown;
  unavailable: string | null;
  lastRefusal: Record<string, unknown>;
};

export async function recordDiagnosis(record: ActivityRecordRow): Promise<RecordDiagnosis> {
  const delivery = readDelivery(record.outputData);
  const contractId = record.outputData?.['contractId'];
  const draft = new DraftState(typeof contractId === 'string' ? contractId : '');
  draft.hydrate(record.outputData);
  const last = [...(record.submitRejections ?? []), ...draft.rejections()].at(-1);
  const parsed = submitRejectionSchema.safeParse(last);
  let details: unknown = null;
  let unavailable: string | null = null;
  try {
    const { contract, prepared } = await prepareRecordDiagnosis(record);
    const revise = reviseOf(prepared.gateContext);
    details = {
      reviseBase: revise ?? null,
      carried: carriedAnswersOf(
        contract.answersObligations,
        delivery.payload,
        prepared.gateContext,
      ),
      documents: isRecord(prepared.gateContext)
        ? (prepared.gateContext['documents'] ?? null)
        : null,
    };
  } catch (error) {
    unavailable = errorMessage(error);
  }
  const codes = parsed.success ? (parsed.data.codes ?? []) : [];
  const checks = delivery.side === 'doer' ? delivery.checks : [];
  return {
    ...record,
    outputData: delivery,
    completion: await savedCompletionForRecord(record, getCrStore().attempts),
    details,
    unavailable,
    lastRefusal: {
      checkIds:
        parsed.success && parsed.data.checks !== undefined
          ? parsed.data.checks.map((check) => check.checkId)
          : checks
              .filter((check) => check.codes.some((code) => codes.includes(code)))
              .map((check) => check.checkId),
      checks: parsed.success ? (parsed.data.checks ?? []) : [],
      codes,
      issues: parsed.success ? parsed.data.issues : [],
      reason: record.lastRejection ?? null,
      inputs: record.inputData,
      lastSavedSubmit:
        draft.toolCalls().findLast((call) => call.tool.startsWith('submit'))?.input ?? null,
    },
  };
}

// The operator's dry run on a stored record (`cr_try_submit`): the one submission diagnostic
// (`diagnoseSubmission`, model-step-tools 3.1) on the gate context and session state
// `prepareRecordDiagnosis` rebuilds for it — the same function a step's `check_submission` calls on
// its live run.
export async function tryRecordSubmission(
  record: ActivityRecordRow,
  candidate: Record<string, unknown>,
) {
  const { contract, prepared, worktreePath } = await prepareRecordDiagnosis(record);
  return await diagnoseSubmission({
    contract,
    gateContext: prepared.gateContext,
    candidate,
    consolidation: prepared.consolidation,
    judgement: {
      recordId: record.id,
      ...reviewProtocolPorts(),
      worktreeRoot: worktreePath,
      recordedScripts: () => prepared.session.state.validationRecord?.()?.documentChecks ?? [],
      validationRecord: () => prepared.session.state.validationRecord?.(),
    },
    completionCheckIds: completionCheckIdsOf(contract),
  });
}
