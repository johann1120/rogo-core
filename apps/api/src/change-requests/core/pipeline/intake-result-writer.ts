// The one place an intake result is written on a change request
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4c).
//
// A CR arrives with its intake result, made outside it by change request
// intake. What the CR side records for it is what an intake inside the CR
// recorded, so every step after intake reads what it always read: the
// `request_intake` record (by CR, type and status), the kind on its column,
// the areas in its metadata, the similarity entry, and — once the CR has a
// branch — the seven assessment documents in `CR-n-slug/assessment/`.
//
// Two moments: at creation the record, the kind and the areas (written by the
// CR service in the creation's transaction, from what `recordOf` and
// `classificationOf` say) and then the similarity entry; at start, once the
// branch is cut, the documents (`materialise`).

import {
  type CrFunctionalAreaEntry,
  type Experiment,
  type SubmitAssessmentInput,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import type { ISimilarityIndex } from '../../../platform/core/ports/SimilarityIndex.port.js';
import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { requestIntakeOutput } from '../activities/request-intake/contract.js';
import { crDocsDirRel } from '../deliverables/index.js';
import { intakeFunctionalAreaList } from '../domain/functional-area-list.js';
import { computeAssessmentFacts, type FactPorts } from '../intake/assessment/facts.js';
import { renderAssessmentDocs } from '../intake/assessment/renderers.js';
import { buildSimilarityText } from '../intake/similarity/SimilarCrFinder.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type { IArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { findFunctionalAreaListStore } from '../ports/FunctionalAreaListStore.port.js';
import { EXPERIMENTS_KEY, experimentsOf } from '../verification/experiment-log.js';

// The step folder the assessment documents' step-trail copies live in: the
// same one an intake inside the CR wrote.
export const INTAKE_STEP_KEY = 'request-intake/cycle-1';

// The record an intake result leaves: the contract's own output, whose
// `payload` and `submitted` every downstream reader takes. `documents` is
// filled at start, when the documents are written.
export function recordOf(
  result: SubmitAssessmentInput,
  experiments: readonly Experiment[] = [],
): Record<string, unknown> {
  return {
    ...requestIntakeOutput(result),
    documents: [],
    ...(experiments.length > 0 && { [EXPERIMENTS_KEY]: experiments }),
  };
}

// The kind on the CR, and its functional area list's first revision. A kind the REQUESTER stated
// wins over the analyst's reading: they know whether the thing used to work, and a disagreement
// belongs in the open questions, not in a silent reclassification. The areas are not metadata
// here: `metadata.areas` is the list's projection, written by the list's one writer with the
// revision (15-functional-domain-gates).
export function classificationOf(
  result: SubmitAssessmentInput,
  statedKind: string | null | undefined,
): { kind: string; metadata: { kind: string }; functionalAreas: CrFunctionalAreaEntry[] } {
  const kind = statedKind ?? result.request.kind;
  return { kind, metadata: { kind }, functionalAreas: intakeFunctionalAreaList(result.areas) };
}

// One embedded row per CR, so the next request's query can find this work.
// Best-effort by design: an embeddings hiccup must not fail a CR whose
// result is otherwise recorded. Returns whether it was written.
// The index is resolved inside the attempt: one that is not wired is a
// hiccup like any other.
export async function indexSimilarity(
  similarity: () => ISimilarityIndex,
  cr: Pick<ChangeRequest, 'id' | 'title' | 'description'>,
  result: SubmitAssessmentInput,
  warn: (error: unknown) => void,
): Promise<boolean> {
  try {
    await similarity().upsert({ changeRequestId: cr.id, text: buildSimilarityText(cr, result) });
    return true;
  } catch (error) {
    warn(error);
    return false;
  }
}

export interface MaterialisePorts extends FactPorts {
  records: IActivityRecordRepository;
  artifacts: IArtifactPersister;
}

// At start, on the branch just cut: the seven assessment documents, rendered
// from the recorded result and the fact sheet of the code as it now is, into
// Rogo's store and the CR's folder in the worktree — never a commit
// (_plans/cr-lands-as-one-commit.md 1.1). The record then names the documents
// and the branch head they were written on: what a seed cut at the CR's
// creation is pinned to (`core/seeds/boundaries.ts`).
export async function materialise(
  ports: MaterialisePorts,
  changeRequestId: string,
): Promise<{ documents: string[]; sha: string | null }> {
  const cr = await ports.changeRequests.findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  if (cr.worktreePath === null) {
    throw new Error(`change request ${cr.id} has no branch to write its intake documents into`);
  }
  const record = await intakeRecordOf(ports.records, cr.id);
  if (record === null) {
    throw new Error(`change request ${cr.id} has no intake result to materialise`);
  }
  // Parsed, not cast: the record was written from a checked result, and a
  // record that no longer parses is a fault to name, not a blank document.
  const submitted = submitAssessmentSchema.parse(record.outputData?.['submitted']);

  const factSheet = await computeAssessmentFacts(ports, cr.id);
  const documents = renderAssessmentDocs({
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    crTitle: cr.title,
    payload: submitted,
    decisions: submitted.decisions,
    askedQuestions: [],
    factSheet: Object.fromEntries(Object.entries(factSheet)),
    degraded: false,
    experiments: experimentsOf(record.outputData),
    // The list as stored (revision 1, and any person's edit before the start).
    functionalAreaHistory: (await findFunctionalAreaListStore()?.history(cr.id)) ?? [],
  });
  const target = {
    changeRequestId: cr.id,
    worktreePath: cr.worktreePath,
    crDocsDir: `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`,
  };
  for (const artifact of documents) {
    // Fail-loud: a started CR with its intake documents missing is the
    // trail-off every step after it would read as "intake said nothing".
    await ports.artifacts.writeArtifact(record.id, INTAKE_STEP_KEY, null, target, artifact);
  }
  const paths = documents.map((d) => d.relativePath);
  await ports.artifacts.mergeOutputData(record.id, {
    documents: paths,
    factSheet: Object.fromEntries(Object.entries(factSheet)),
  });
  const sha = await ports.git.worktreeHead(cr.repositoryId, cr.id);
  if (sha !== null) await ports.artifacts.markDelivered(record.id, sha, null);
  getLogger().info(
    { activityRecordId: record.id, sha, documents: paths.length },
    'cr.intake.documents_written',
  );
  // The intake's record is written when the CR is made, not by the executor:
  // once its documents are delivered, every row of it is written, and the Run
  // Recorder may capture it (run-analysis-service 2.5).
  await ports.artifacts.markCaptureReady(record.id);
  return { documents: paths, sha };
}

// The CR's intake result: its `request_intake` record that succeeded.
export async function intakeRecordOf(
  records: IActivityRecordRepository,
  changeRequestId: string,
): Promise<{ id: string; outputData: Record<string, unknown> | null } | null> {
  const rows = await records.listForChangeRequest(changeRequestId);
  const record = rows.find((r) => r.activityType === 'request_intake' && r.status === 'success');
  return record === undefined ? null : { id: record.id, outputData: record.outputData };
}
