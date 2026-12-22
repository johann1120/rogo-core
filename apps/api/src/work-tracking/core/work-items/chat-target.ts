// The `work_item` chat target's read tools (_plans/target-chat-and-attachments.md, 4.2): what the
// assistant beside the work item pane may look up, over the work items feature's own services —
// the open work items like the unsaved draft, the customer's work items, and the functional areas
// of the draft's projects — all for the conversation's stored customer. The target itself is the
// form target with these tools (`buildFormTarget`, composed in the composition root). Every tool
// reads; none writes (rule.chat-proposes-never-writes).
//
// The pane sends the draft's form values as the state, with `kind`, `clientId`, `projectIds` and,
// for a stored work item, `workItemId` beside them.

import {
  type AidDraft,
  type FormRef,
  type FormValues,
  mockupProposalSchema,
  schemaIssuesOf,
  workItemKindSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { mockupErrors } from '../domain/mockup.js';
import type {
  ChatTargetContext,
  ChatTargetTool,
  ChatTargetToolContext,
  TargetRepository,
  TargetSubject,
} from '../ports/ChatTargets.port.js';
import { getWorkItemReader } from '../ports/WorkItemReader.port.js';
import { similarWork } from './aids/similar-work.js';
import { getFunctionalAreaCatalog } from './ports/FunctionalAreaCatalog.port.js';

export const WORK_ITEM_TARGET = 'work_item';

export function workItemChatSubjects(
  ref: FormRef,
  state: FormValues,
): Promise<TargetSubject[] | null> {
  const stored = text(state, 'workItemId');
  if (stored && ref.formId !== stored) return Promise.resolve(null);
  const item = stored || (z.uuid().safeParse(ref.formId).success ? ref.formId : undefined);
  const ids = new Set(list(state, 'projectIds'));
  return Promise.resolve([
    ...(item ? [{ arg: 'workItemId', id: item }] : []),
    ...[...ids].map((id) => ({ arg: 'projectId', id })),
  ]);
}

type Values = FormValues;
interface Ref {
  customerId: string;
  formId: string;
}
type ToolContext = ChatTargetToolContext<Ref, Values, unknown>;

const text = (values: Values, key: string): string => {
  // eslint-disable-next-line security/detect-object-injection -- a fixed key of the pane's state
  const value = values[key];
  return typeof value === 'string' ? value : '';
};

const list = (values: Values, key: string): string[] => {
  // eslint-disable-next-line security/detect-object-injection -- a fixed key of the pane's state
  const value = values[key];
  return Array.isArray(value) ? value : [];
};

// The unsaved draft as the work item aids read one; null when it says too little.
function aidDraftOf(customerId: string, values: Values): AidDraft | null {
  const kind = workItemKindSchema.safeParse(text(values, 'kind'));
  const clientId = text(values, 'clientId');
  if (!kind.success || clientId === '') return null;
  const id = text(values, 'workItemId');
  return {
    clientId,
    customerId,
    ...(id !== '' && { id }),
    kind: kind.data,
    title: text(values, 'title'),
    description: text(values, 'description'),
    projectIds: list(values, 'projectIds'),
    functionalAreas: [],
  };
}

// The draft's projects' repositories, its projects narrowed to the customer's own first: the state
// is browser-sent and `repositories` does not filter by customer itself.
async function ownRepositoriesOf(
  customerId: string,
  projectIds: readonly string[],
  viewer: Viewer,
) {
  const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
  const own = new Set(products.flatMap((p) => p.projects.map((project) => project.id)));
  return getOrgDirectory().repositories(
    projectIds.filter((id) => own.has(id)),
    viewer.restrictedTo(),
  );
}

// What the work item chat mounts read-only (_plans/chats-read-code.md 2.1): the repositories of the
// draft's projects that are the conversation's customer's, each at its default branch.
export async function workItemRepositoriesOf(
  ctx: ChatTargetContext<Ref, Values, unknown>,
  viewer: Viewer,
): Promise<readonly TargetRepository[]> {
  const projectIds = list(ctx.state, 'projectIds');
  if (projectIds.length === 0) return [];
  const repositories = await ownRepositoriesOf(ctx.customerId, projectIds, viewer);
  return repositories.map((r) => ({ repositoryId: r.id }));
}

export function workItemChatTools(ctx: ToolContext): ChatTargetTool[] {
  return [
    {
      name: 'mockup_check',
      description:
        'Check a self-contained before/after HTML screen mockup before proposing it. This reads only; the person’s Accept uploads it.',
      inputSchema: mockupProposalSchema.shape,
      handler: (input) => {
        const parsed = mockupProposalSchema.safeParse(input);
        const refusals = parsed.success
          ? mockupErrors(parsed.data)
          : [schemaIssuesOf(parsed.error, { separator: '; ', root: 'mockup' })];
        return Promise.resolve(refusals.length === 0 ? { ok: true } : { ok: false, refusals });
      },
    },
    {
      name: 'similar_work',
      description:
        'The customer’s open work items that look like the draft as the person has it now: a duplicate is worth saying before they file it.',
      inputSchema: {},
      handler: async (_input, viewer) => {
        const draft = aidDraftOf(ctx.customerId, ctx.state());
        if (draft === null) return { suggestions: [], note: 'The draft says too little yet.' };
        const suggestions = await similarWork(draft, viewer);
        return {
          suggestions: suggestions.map((s) => ({
            workItem: s.workItem.displayNumber,
            title: s.workItem.title,
            status: s.workItem.status,
            reason: s.reason,
          })),
        };
      },
    },
    {
      name: 'work_items_search',
      description:
        'The customer’s work items whose number or title matches `q`, any status, at most `limit`.',
      inputSchema: {
        q: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional(),
      },
      handler: async (input, viewer) => {
        const items = await getWorkItemReader().list(
          ctx.customerId,
          {
            q: String(input['q']),
            limit: typeof input['limit'] === 'number' ? input['limit'] : 20,
          },
          viewer,
        );
        return {
          workItems: items.map((w) => ({
            workItem: w.displayNumber,
            kind: w.kind,
            title: w.title,
            status: w.status,
          })),
        };
      },
    },
    {
      name: 'functional_areas',
      description:
        'The functional areas of the code maps of the draft’s projects’ repositories: what the work item may name as its areas.',
      inputSchema: {},
      handler: async (_input, viewer) => {
        const projectIds = list(ctx.state(), 'projectIds');
        if (projectIds.length === 0) return { areas: [], note: 'The draft names no project yet.' };
        const repositories = await ownRepositoriesOf(ctx.customerId, projectIds, viewer);
        const page = await getFunctionalAreaCatalog().functionalAreas(
          repositories.map((r) => r.id),
        );
        return {
          areas: page.areas.map((a) => ({
            repositoryId: a.repositoryId,
            functionalAreaId: a.functionalAreaId,
            name: a.name,
            purpose: a.purpose,
          })),
          withoutCodeMap: page.withoutCodeMap,
        };
      },
    },
  ];
}
