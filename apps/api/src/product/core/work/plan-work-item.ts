// A grid's work item as the work item it files (_plans/plans-in-rogo-work-units.md, 2.2 and 5.2):
// the one builder of its `WorkItemInput` — its fields, "Done when" lines, proposed approach,
// project and functional areas — so the check judges exactly what `plan_file` creates. The input
// schema (`workItemInputSchema`) is the judge of each field's shape; its refusals are the plan's
// `invalid_field` problems, named by the work item.

import {
  type PlanProblem,
  type PlanWorkItem,
  type WorkItemInput,
  workItemInputSchema,
} from '@rogo/api-schemas';

export interface PlanItemScope {
  readonly customerId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly repositoryId: string;
}

export type PlanItemInput =
  | { readonly ok: true; readonly input: WorkItemInput }
  | { readonly ok: false; readonly problems: PlanProblem[] };

// The raw input: what the schema parses. `description` may be given to file a longer one (the
// source line, an override's note) over the same work item.
export function rawPlanItemInput(
  item: PlanWorkItem,
  scope: PlanItemScope,
  description: string = item.description,
): Record<string, unknown> {
  const criteria = item.acceptanceCriteria.map((c) => c.text);
  // An area marked ★ new is not in the code map yet, and a work item carries only areas the code
  // map has: it is named in the proposed approach instead, and its change request adds it.
  const added = new Set(item.newFunctionalAreas);
  const known = item.functionalAreas.filter((area) => !added.has(area));
  const guidance = withNewAreas(item.guidance, [...added]);
  return {
    ...item.fields,
    kind: item.kind,
    clientId: scope.clientId,
    customerId: scope.customerId,
    title: item.title,
    description,
    acceptanceCriteria: criteria.length === 0 ? null : criteria.join('\n'),
    guidance: guidance.trim() === '' ? null : guidance,
    status: 'todo',
    projectIds: [scope.projectId],
    functionalAreas: known.map((functionalAreaId) => ({
      repositoryId: scope.repositoryId,
      functionalAreaId,
    })),
    ...(item.attachmentIds.length > 0 && { attachmentIds: item.attachmentIds }),
  };
}

// The proposed approach with the new areas the work adds, as one closing line.
function withNewAreas(guidance: string, added: readonly string[]): string {
  if (added.length === 0) return guidance;
  const names = added.map((area) => `\`${area}\``).join(', ');
  const line = `**New functional areas:** ${names} — not in the code map yet: this work adds each to \`_rogo/functional-area-list.yaml\` and the policy of its folder.`;
  return guidance.trim() === '' ? line : `${guidance.trimEnd()}\n\n${line}`;
}

const KEPT_FIELDS: ReadonlySet<string> = new Set([
  'kind',
  'clientId',
  'customerId',
  'status',
  'projectIds',
  'attachmentIds',
]);

export function planItemChanges(
  item: PlanWorkItem,
  scope: PlanItemScope,
  description?: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(rawPlanItemInput(item, scope, description)).filter(
      ([field]) => !KEPT_FIELDS.has(field),
    ),
  );
}

export function planItemInput(
  item: PlanWorkItem,
  scope: PlanItemScope,
  description?: string,
): PlanItemInput {
  const parsed = workItemInputSchema.safeParse(rawPlanItemInput(item, scope, description));
  if (parsed.success) return { ok: true, input: parsed.data };
  return {
    ok: false,
    problems: parsed.error.issues.map((issue) => {
      const field = issue.path.join('.');
      const where = field === '' ? item.ref : `${item.ref} ${field}`;
      return {
        code: 'invalid_field' as const,
        message: `${where}: ${issue.message}`,
        at: item.ref,
      };
    }),
  };
}
