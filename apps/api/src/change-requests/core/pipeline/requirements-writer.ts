// One requirements writer for a start and a release. Durable documents precede their export.
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import type { Carried } from '../../../work-tracking/core/domain/carried.js';
import { crDocsDirRel, requirementsPathRel } from '../deliverables/index.js';
import { requirementsBrief } from '../deliverables/requirements-brief.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { recordedFiles } from '../request-files/RequestFilesService.js';
import { renderFiles, withFiles } from '../request-files/section.js';
import { renderRequirements } from './carried-section.js';
import { refreshParallelWork } from './parallel-work-section.js';

// `refresh`: a release's refresh, written only when it changed; a start writes it always. Never a
// commit (_plans/cr-lands-as-one-commit.md 1.1): the store and the worktree's CR folder.
export async function writeRequirements(
  cr: ChangeRequest,
  carried: Carried,
  refresh = false,
): Promise<void> {
  if (cr.worktreePath === null) throw new Error(`CR ${cr.id} has no worktree for its requirements`);
  const path = requirementsPathRel(cr.crNumber, cr.slug);
  const prior = await getProducedDocumentRepository().latest(cr.id, path);
  const brief = cr.requirements ?? requirementsBrief(prior?.content ?? '');
  const files = renderFiles(crDocsDirRel(cr.crNumber, cr.slug), (await recordedFiles(cr.id)) ?? []);
  const content = withFiles(renderRequirements(brief, carried), files);
  // A start writes it always: its worktree may be freshly cut (a restart on a new head) and hold
  // none. A release's refresh writes it only when it changed.
  if (!refresh || content !== prior?.content)
    await getCrDocumentRetention().write({
      changeRequestId: cr.id,
      activityRecordId: null,
      worktreePath: cr.worktreePath,
      path,
      content,
    });
  await refreshParallelWork(cr);
}
