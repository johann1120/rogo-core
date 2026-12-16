// A change request's documents as a reader reads them (model-step-tools 5.9, moved out of the route
// and tool files): one file by its path — a draft's brief on its row, a CR document from the
// retained revisions, a source file from the worktree or, once it is gone, the target branch — the
// retained files of one step folder, the index of every step's retained documents, and the CR's
// requirements, design and plan as its worktree holds them. The routes (`/:id/file`,
// `/:id/step-files`), the agent interface's `cr_documents`, the merge conflict chat's
// `cr_documents` and the `documents` part of `cr_record` all read here.

import { isUnder, truncate } from '@rogo/api-schemas/primitives';

import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { readNotFound, readRefused } from '../domain/read-refused.js';
import { groupedByRun, runNumbersOf } from '../domain/run-numbers.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { getRunHistory } from '../ports/RunHistory.port.js';
import { crDocsDirRel, crPlanFileRel, requirementsPathRel, stepDirRel } from './layout.js';

// One file of the change request, for the Output tab, a design's citations and `cr_documents`.
// `content: null` when absent everywhere below.
//
// `fileOf` is `/:id/file`'s read without HTTP: `/:id/file` and the agent interface's
// `cr_documents` both call it. Throws 400 `INVALID_PATH` for an empty path,
// `notFound` for an unknown CR. `committed` reads what is in git at the CR
// branch head instead of the working tree.
export async function fileOf(
  changeRequestId: string,
  opts: { readonly path: string; readonly committed?: boolean; readonly activityRecordId?: string },
): Promise<{ content: string | null }> {
  const relPath: unknown = opts.path;
  if (typeof relPath !== 'string' || relPath === '') {
    throw readRefused(400, 'INVALID_PATH', '`path` query param is required');
  }

  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw readNotFound('ChangeRequest', changeRequestId);

  if (opts.activityRecordId !== undefined) {
    const owned = await getProducedDocumentRepository().byRecord(cr.id, opts.activityRecordId);
    return { content: owned.findLast((document) => document.path === relPath)?.content ?? null };
  }

  // A draft keeps its brief on the row until it starts and has a branch to
  // write it into (stage 2, chunk 4c): the page reads it where it always did.
  if (
    cr.featureBranchName === null &&
    cr.requirements != null &&
    relPath === requirementsPathRel(cr.crNumber, cr.slug)
  ) {
    return { content: cr.requirements };
  }

  const docsDir = crDocsDirRel(cr.crNumber, cr.slug);
  if (isUnder(relPath, docsDir)) {
    const kept = await getProducedDocumentRepository().latest(cr.id, relPath);
    return { content: kept?.content ?? null };
  }

  const git = getGitService();
  const exists = await git.worktreeExists(cr.repositoryId, cr.id);
  if (!exists) {
    // Retained revisions are the only authority for this CR's documents once
    // its worktree is gone. Ordinary source citations can still use the base branch.
    const kept = await getProducedDocumentRepository().latest(cr.id, relPath);
    if (kept !== null) return { content: kept.content };
    const repo = await getRepositoryService().findById(cr.repositoryId);
    let content: string | null = null;
    if (repo !== null) {
      // Branch reads serve the bare clone as it stands; this one wants what
      // the CR's own merge put on origin, so it refreshes the clone first.
      await git.ensureBareClone(repo.id, repo.repoUrl);
      content = await git.readFileAtBranch(repo.id, repo.repoUrl, cr.targetBranch, relPath);
    }
    return { content };
  }
  // Ordinary source citations may explicitly request the committed source revision.
  const content = opts.committed
    ? await git.readCommittedFile(await git.resolveWorktreePath(cr.repositoryId, cr.id), relPath)
    : await git.readFile(cr.repositoryId, cr.id, relPath);
  return { content };
}

// The retained files of one step folder — what the step card renders. `stepKey` is `<stepId>/cycle-<n>`, as
// stamped on the activity record's inputData. `stepFilesOf` is that read
// without HTTP (`/:id/step-files` and `cr_documents`). Throws 400
// `INVALID_STEP_KEY` for an empty or climbing key, `notFound` for an unknown
// CR. The same retained files remain available after worktree removal.
export async function stepFilesOf(
  changeRequestId: string,
  stepKey: string,
  activityRecordId?: string,
): Promise<{ dir: string; files: string[] }> {
  const key: unknown = stepKey;
  if (typeof key !== 'string' || key === '' || key.includes('..')) {
    throw readRefused(400, 'INVALID_STEP_KEY', '`stepKey` query param is required');
  }
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw readNotFound('ChangeRequest', changeRequestId);
  const dir = stepDirRel(cr.crNumber, cr.slug, key);
  if (activityRecordId !== undefined) {
    const documents = await getProducedDocumentRepository().byRecord(
      cr.id,
      activityRecordId,
      `${dir}/`,
    );
    return { dir, files: [...new Set(documents.map((document) => document.path))] };
  }
  const documents = await getProducedDocumentRepository().underPath(cr.id, `${dir}/`);
  return { dir, files: documents.map((document) => document.path) };
}

// The step keys its records ran under (`<stepId>/cycle-<n>`, stamped on each record's input), with
// their activity and run: every run's, grouped by run (activity-data-model 5.1) — a step key
// repeats across runs, so each run's documents stay its own — in the order they ran inside each.
export async function stepKeysOf(changeRequestId: string): Promise<
  {
    stepKey: string;
    activityType: string;
    activityRecordId: string;
    run: number | null;
  }[]
> {
  const [records, runs] = await Promise.all([
    getActivityRecordRepository().listForChangeRequest(changeRequestId),
    getRunHistory().runs(changeRequestId),
  ]);
  const runOf = runNumbersOf(runs);
  const keyed = records.flatMap((record) => {
    const key = record.inputData?.['stepKey'];
    return typeof key === 'string' && key !== ''
      ? [
          {
            stepKey: key,
            activityType: record.activityType,
            activityRecordId: record.id,
            run: runOf(record.runId),
          },
        ]
      : [];
  });
  return groupedByRun(keyed, (step) => step.run);
}

export interface StepDocument {
  stepKey: string;
  activityType: string | null;
  activityRecordId: string | null;
  path: string;
  run: number | null;
}

/**
 * The retained documents of every step of the change request, or of one step key or record, in
 * the order the steps ran within each run; a step key no record names is still read by its key.
 */
export async function stepDocumentsOf(
  changeRequestId: string,
  filter: { stepKey?: string; activityRecordId?: string },
): Promise<{ documents: StepDocument[]; steps: number }> {
  const { stepKey, activityRecordId } = filter;
  const known = await stepKeysOf(changeRequestId);
  const selected = known.filter(
    (step) =>
      (stepKey === undefined || step.stepKey === stepKey) &&
      (activityRecordId === undefined || step.activityRecordId === activityRecordId),
  );
  const steps =
    selected.length > 0 || stepKey === undefined
      ? selected
      : [{ stepKey, activityType: null, activityRecordId: activityRecordId ?? null, run: null }];
  const documents: StepDocument[] = [];
  for (const step of steps) {
    const { files } = await stepFilesOf(
      changeRequestId,
      step.stepKey,
      step.activityRecordId ?? undefined,
    );
    for (const file of files) {
      documents.push({
        stepKey: step.stepKey,
        activityType: step.activityType,
        activityRecordId: step.activityRecordId,
        path: file,
        run: step.run,
      });
    }
  }
  return { documents, steps: steps.length };
}

// How much of one document `workingDocumentsOf` returns.
const WORKING_DOCUMENT_CHARS = 100_000;

export interface WorkingDocument {
  text: string | null;
  truncated: boolean;
}

/**
 * The change request's requirements, design and plan as its worktree holds them, each at most
 * `WORKING_DOCUMENT_CHARS` (a cut noted and flagged); null where it has none. A read git fails is
 * said through `onUnread` and read as none.
 */
export async function workingDocumentsOf(
  cr: ChangeRequest,
  onUnread: (path: string, error: unknown) => void,
): Promise<{
  title: string;
  description: string | null;
  requirements: WorkingDocument;
  design: WorkingDocument;
  plan: WorkingDocument;
}> {
  const read = async (path: string): Promise<WorkingDocument> => {
    const text = await getGitService()
      .readFile(cr.repositoryId, cr.id, path)
      // `readFile` answers null for a file that is not there: a throw is git failing.
      .catch((error: unknown) => {
        onUnread(path, error);
        return null;
      });
    if (text === null) return { text: null, truncated: false };
    const shown = truncate(text, WORKING_DOCUMENT_CHARS, { noting: true });
    return { text: shown, truncated: shown !== text };
  };
  return {
    title: cr.title,
    description: cr.description,
    requirements: await read(requirementsPathRel(cr.crNumber, cr.slug)),
    design: await read(`${crDocsDirRel(cr.crNumber, cr.slug)}/design/design.md`),
    plan: await read(crPlanFileRel(cr.crNumber, cr.slug)),
  };
}
