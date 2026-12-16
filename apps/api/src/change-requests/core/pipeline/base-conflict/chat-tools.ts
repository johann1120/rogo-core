// The `merge_conflict` chat target's read tools (_plans/merge-conflict-with-main.md 2.5): what the
// assistant beside the conflict pane may look up — a conflict with Claude's proposal, a whole file
// on either side, what one of the target's commits changed in a file, the CR's documents — as
// `core/work-items/chat-target.ts` serves the work item pane. The target itself is the form target
// with these tools (`buildFormTarget`, composed in `wireTargetChat`); its ref is
// `{ customerId, formId: <merge conflict id> }`. Each reads only a merge conflict of the
// conversation's stored customer; none writes (rule.chat-proposes-never-writes).

import type { FormDescriptor, FormRef, FormValues } from '@rogo/api-schemas';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../../logger.js';
import { getOrgDirectory } from '../../../../organization/core/ports/OrgDirectory.port.js';
import { withRunContext } from '../../../../run-context.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import type { RunGitReads } from '../../../../shared/core/ports/run-git.js';
import type {
  ChatTargetContext,
  ChatTargetToolContext,
  TargetRepository,
} from '../../../../work-tracking/core/ports/ChatTargets.port.js';
import { workingDocumentsOf } from '../../deliverables/cr-documents.js';
import type { BaseConflictWithItems } from '../../domain/base-conflict.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { crGitReads } from '../../scope/run-reads.js';

import { commitDiffOf, conflictOf, sideFileOf } from './conflict-reads.js';

export const MERGE_CONFLICT_TARGET = 'merge_conflict';

export async function mergeConflictChatSubjects(ref: FormRef) {
  const merge = await getBaseConflicts().get(ref.formId);
  return merge ? [{ arg: 'changeRequestId', id: merge.changeRequestId }] : null;
}

type ToolContext = ChatTargetToolContext<FormRef, FormValues, FormDescriptor>;
type TargetContext = ChatTargetContext<FormRef, FormValues, FormDescriptor>;

interface Scope {
  merge: BaseConflictWithItems;
  cr: ChangeRequest;
}

const NOT_FOUND = { error: 'There is no such merge conflict for this customer.' };

// The merge conflict `formId` names and its change request, when they are the stored customer's.
async function scopeOf(formId: string, customerId: string): Promise<Scope | null> {
  const merge = await getBaseConflicts().get(formId);
  if (merge === null) return null;
  const cr = await getChangeRequestService().findById(merge.changeRequestId);
  if (cr === null) return null;
  const owner = await getOrgDirectory().customerOfRepository(cr.repositoryId);
  return owner === customerId ? { merge, cr } : null;
}

// What the merge conflict chat mounts read-only (_plans/chats-read-code.md 2.1): its change
// request's repository at the CR branch, else the CR's target branch — only when the merge
// conflict is the conversation's customer's.
export async function mergeConflictRepositoriesOf(
  ctx: TargetContext,
): Promise<readonly TargetRepository[]> {
  const scope = await scopeOf(ctx.ref.formId, ctx.customerId);
  if (scope === null) return [];
  const { cr } = scope;
  return [
    {
      repositoryId: cr.repositoryId,
      ...(cr.featureBranchName !== null && { branch: cr.featureBranchName }),
      fallbackBranch: cr.targetBranch,
    },
  ];
}

export function mergeConflictChatTools(ctx: ToolContext): SessionToolDefinition[] {
  return [
    {
      name: 'conflict',
      description:
        'One conflict of this merge conflict, by its id (c1, c2, …): its file, the target branch’s side (left), this change request’s (right), the base both started from, the lines around it, and Claude’s proposal with why.',
      inputSchema: { id: z.string().trim().min(1).max(16) },
      handler: async (input) => {
        const scope = await scopeOf(ctx.ref.formId, ctx.customerId);
        if (scope === null) return NOT_FOUND;
        return conflictOf(scope.merge, String(input['id']));
      },
    },
    {
      name: 'file',
      description:
        'A whole file as one side has it: `left` the target branch at the sha the merge conflict was found at, `right` this change request at its head then. Absent on that side: null.',
      inputSchema: {
        side: z.enum(['left', 'right']),
        path: z.string().trim().min(1).max(500),
      },
      handler: async (input) => {
        const scope = await scopeOf(ctx.ref.formId, ctx.customerId);
        if (scope === null) return NOT_FOUND;
        return await sideFileOf(
          scope.merge,
          input['side'] === 'left' ? 'left' : 'right',
          String(input['path']),
          gitOf(scope),
        );
      },
    },
    {
      name: 'commit_diff',
      description:
        'What one of the target branch’s commits this change request lacks changed in one file, as a unified diff. `sha` is one the merge conflict lists.',
      inputSchema: {
        sha: z.string().trim().min(7).max(64),
        path: z.string().trim().min(1).max(500),
      },
      handler: async (input) => {
        const scope = await scopeOf(ctx.ref.formId, ctx.customerId);
        if (scope === null) return NOT_FOUND;
        return await commitDiffOf(
          scope.merge,
          String(input['sha']),
          String(input['path']),
          gitOf(scope),
        );
      },
    },
    {
      name: 'cr_documents',
      description:
        'This change request’s requirements, design and plan, as its worktree holds them; null where it has none.',
      inputSchema: {},
      handler: async () => {
        const scope = await scopeOf(ctx.ref.formId, ctx.customerId);
        if (scope === null) return NOT_FOUND;
        const { cr } = scope;
        return await workingDocumentsOf(cr, (path, error) => {
          documentUnread(cr.id, path, error);
        });
      },
    },
  ];
}

// A CR document git could not read: said with its error, then null as before (run-logging 8.1).
function documentUnread(changeRequestId: string, path: string, error: unknown): void {
  withRunContext({ changeRequestId }, () => {
    getLogger().warn({ err: error, path }, 'base_conflict.document_unread');
  });
}

// The change request's git reads (`crGitReads`, model-step-tools 5.9): its owner's, not the chat's.
function gitOf(scope: Scope): RunGitReads {
  return crGitReads(() => Promise.resolve(scope.cr));
}
