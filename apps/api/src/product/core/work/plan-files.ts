import { ATTACHMENT_MAX_PER_OWNER, type PlanGrid, type PlanProblem } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  type AttachmentAccess,
  unreadableIds,
} from '../../../work-tracking/core/ports/AttachmentAccess.port.js';
import {
  type AttachmentOwner,
  type Attachments,
  filesNamedBy,
} from '../../../work-tracking/core/ports/Attachments.port.js';

export interface PlanFilesDeps {
  readonly attachments: () => Pick<Attachments, 'link' | 'unlink'>;
  readonly access: () => AttachmentAccess;
}

const ownerOf = (checkId: string): AttachmentOwner => ({ kind: 'plan_check', id: checkId });

const namedByItem = (item: PlanGrid['workItems'][number]): string[] =>
  filesNamedBy({
    ...item.fields,
    description: item.description,
    guidance: item.guidance,
    acceptanceCriteria: item.acceptanceCriteria.map((criterion) => criterion.text).join('\n'),
    attachmentIds: item.attachmentIds,
  });

const namedByPlan = (grid: PlanGrid): string[] => [
  ...new Set(grid.workItems.flatMap((item) => namedByItem(item))),
];

export class PlanFiles {
  constructor(private readonly deps: PlanFilesDeps) {}

  async problems(customerId: string, grid: PlanGrid, viewer: Viewer): Promise<PlanProblem[]> {
    const named = namedByPlan(grid);
    const unreadable = new Set(await unreadableIds(this.deps.access(), customerId, named, viewer));
    const problems: PlanProblem[] = grid.workItems.flatMap((item) => {
      const missing = namedByItem(item).filter((id) => unreadable.has(id));
      if (missing.length === 0) return [];
      return [
        {
          code: 'invalid_field' as const,
          message: `${item.ref} names files that are not there or not yours to read: ${missing.join(', ')}. Upload them again and name the new ids.`,
          at: item.ref,
        },
      ];
    });
    if (named.length > ATTACHMENT_MAX_PER_OWNER)
      problems.push({
        code: 'invalid_field',
        message: `The plan names ${String(named.length)} files; one plan names at most ${String(ATTACHMENT_MAX_PER_OWNER)}. A folder uploaded as one zip counts as one.`,
      });
    return problems;
  }

  async hold(customerId: string, checkId: string, grid: PlanGrid): Promise<void> {
    const named = namedByPlan(grid);
    if (named.length === 0) return;
    await this.deps.attachments().unlink(ownerOf(checkId), named);
    await this.deps.attachments().link(customerId, ownerOf(checkId), named);
  }

  release(checkId: string): Promise<void> {
    return this.deps.attachments().unlink(ownerOf(checkId));
  }
}
