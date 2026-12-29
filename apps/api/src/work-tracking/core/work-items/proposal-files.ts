import type { WorkItemProposalDraft } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getAttachmentAccess, unreadableIds } from '../ports/AttachmentAccess.port.js';
import { type AttachmentOwner, filesNamedBy, getAttachments } from '../ports/Attachments.port.js';
import { ProposalRefusedError } from '../ports/WorkItemProposals.port.js';
import { unreadableFileProblem } from './attachments.js';
import { WorkItemProblemsError } from './errors.js';

interface ProposedFiles {
  id: string;
  customerId: string;
  draft: WorkItemProposalDraft;
}

const ownerOf = (id: string): AttachmentOwner => ({ kind: 'work_item_proposal', id });

export async function holdFiles(proposal: ProposedFiles, viewer: Viewer): Promise<void> {
  const ids = filesNamedBy(proposal.draft);
  if (ids.length === 0) return;
  const unreadable = await unreadableIds(getAttachmentAccess(), proposal.customerId, ids, viewer);
  if (unreadable.length > 0) throw new WorkItemProblemsError([unreadableFileProblem()]);
  await getAttachments().link(proposal.customerId, ownerOf(proposal.id), ids);
}

export async function holdFilesAgain(proposal: ProposedFiles): Promise<void> {
  const ids = filesNamedBy(proposal.draft);
  if (ids.length === 0) return;
  const files = await getAttachments().getMany(ids);
  if (files.length < ids.length)
    throw new ProposalRefusedError(
      'FILES_GONE',
      'Files this proposal names were deleted after it was declined. Propose it again under a new key, with the files uploaded again.',
    );
  await getAttachments().link(proposal.customerId, ownerOf(proposal.id), ids);
}

export async function releaseFiles(proposalId: string): Promise<void> {
  await getAttachments().unlink(ownerOf(proposalId));
}
