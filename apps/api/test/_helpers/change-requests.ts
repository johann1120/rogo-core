// A CR with its branch cut and its brief in `requirements.md` — what
// `IChangeRequestService.create` made before chunk 4c of
// _plans/initiatives-and-epics/detailed-design-stage2.md, when a draft got its
// branch at creation. A spec of a step needs exactly that as its fixture; a
// draft made today has no branch until it starts.

import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import type { CreateChangeRequestInput } from '../../src/change-requests/core/domain/inputs.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

export async function createCrWithBranch(
  input: CreateChangeRequestInput,
  createdBy: string | null = null,
): Promise<ChangeRequest> {
  const crs = getChangeRequestService();
  const draft = await crs.create(input, createdBy);
  const cr = await crs.cutBranch(draft.id);
  if (cr.worktreePath === null)
    throw new Error(`CR ${cr.id} has no worktree after its branch was cut`);
  await getGitService().writeFile(
    cr.worktreePath,
    requirementsPathRel(cr.crNumber, cr.slug),
    input.requirements,
  );
  return cr;
}
