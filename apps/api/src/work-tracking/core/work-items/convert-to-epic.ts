// Make it an Epic (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): the one way a work item's kind changes. When intake finds that a
// Request, a Bug or Tech debt needs several change requests, the person makes
// it an Epic and the intake goes on as an Epic's. The ordinary update still
// refuses a kind change.
//
// - the kind becomes `epic` and the number stays: RQ-22 becomes E-22, and a
//   link to RQ-22 still finds it (the number alone finds a work item)
// - the projects of the repositories intake named are added
// - the description stays; the kind's own text moves into it, each under its
//   own heading, and so does its proposed approach (an Epic takes none)
// - a Bug's What should happen becomes the first "Done when" line, which is
//   where `DW1` already came from, so every line keeps its id
// - refused for a work item that already has a change request, and for one
//   that is closed

import { GUIDANCE_LABEL, type WorkItemProblem } from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { auditAgentAct } from './agent-act.js';
import { doneWhenLines, textOf } from './done-when.js';
import {
  CannotConvertError,
  HasChangeRequestsError,
  WorkItemHasLinksError,
  WorkItemNotFoundError,
  WorkItemProblemsError,
} from './errors.js';
import { aKindAtStart, kindRules } from './kinds.js';
import { type EpicConversion, getWorkItemStore } from './ports/WorkItemStore.port.js';
import { signalWorkItem } from './signal.js';
import type { WorkItem } from './types.js';
import { liveChangeRequests, summariesOf } from './work-item-change-requests.js';
import { byId } from './work-item-fields.js';

// What the Epic is written with: pure, over the work item as it is.
export function epicConversionOf(item: WorkItem, addProjectIds: readonly string[]): EpicConversion {
  const rules = kindRules(item.kind);
  const moved = rules.ownText.flatMap(({ field, label }) => {
    const text = textOf(item, field);
    return text === null ? [] : [`## ${label}\n\n${text}`];
  });
  const guidance = item.guidance?.trim() ?? '';
  if (guidance !== '') moved.push(`## ${GUIDANCE_LABEL}\n\n${guidance}`);
  const lines = doneWhenLines(item).map((line) => line.text);
  return {
    description: [item.description.trimEnd(), ...moved].join('\n\n'),
    acceptanceCriteria: lines.length === 0 ? null : lines.join('\n'),
    projectIds: [...new Set([...item.projectIds, ...addProjectIds])].toSorted(byId),
  };
}

// Why this work item is not made an Epic; null when it may be.
function refusalOf(item: WorkItem): string | null {
  if (kindRules(item.kind).changeRequests === 'many') return 'It is an Epic already.';
  if (kindRules(item.kind).changeRequests !== 'one')
    return `${aKindAtStart(item.kind)} is not made an Epic.`;
  if (item.status === 'done' || item.status === 'canceled') {
    return 'A closed work item is not made an Epic.';
  }
  return null;
}

async function projectProblems(
  customerId: string,
  added: readonly string[],
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  if (added.length === 0) return [];
  const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
  const customerProjects = new Set(products.flatMap((p) => p.projects.map((pr) => pr.id)));
  return added.some((projectId) => !customerProjects.has(projectId))
    ? [{ field: 'projectIds', message: 'Add only projects of the customer.' }]
    : [];
}

export async function convertToEpic(
  customerId: string,
  id: string,
  addProjectIds: readonly string[],
  expectedUpdatedAt: Date,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<WorkItem> {
  const store = getWorkItemStore();
  const current = await store.findById(customerId, id, viewer);
  if (current === null) throw new WorkItemNotFoundError(id);
  const refusal = refusalOf(current);
  if (refusal !== null) throw new CannotConvertError(refusal);
  const added = addProjectIds.filter((projectId) => !current.projectIds.includes(projectId));
  const problems = await projectProblems(customerId, added, viewer);
  if (problems.length > 0) throw new WorkItemProblemsError(problems);

  const { live, dangling } = await liveChangeRequests(await store.linksOf([id], viewer), viewer);
  if (live.length > 0) throw new HasChangeRequestsError(live);
  let epic: WorkItem;
  try {
    epic = await store.convertToEpic(
      customerId,
      id,
      epicConversionOf(current, added),
      expectedUpdatedAt,
      dangling,
    );
  } catch (error) {
    // A CR linked between the read and the write.
    if (error instanceof WorkItemHasLinksError) {
      throw new HasChangeRequestsError(await summariesOf(error.changeRequestIds, viewer));
    }
    throw error;
  }
  auditAgentAct(audit, { kind: 'work_item', id });
  await signalWorkItem(customerId, id);
  return epic;
}
