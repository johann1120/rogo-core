// An agent's approval request as a next-actions subject (_plans/next-actions.md 7.3): a pending
// request offers Approve and Reject, person-only — the core's caller guard refuses a System, so a
// System can never approve its own request through `act`. Each sends `ApprovalService.approve` /
// `reject`, which run the stored call on the facts it was made on (STALE when they moved), fenced
// on the request's status. The service is injected so the contract spec fakes it.

import type { ActionConsequence } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorFromId } from '../../../shared/core/domain/actor.js';
import {
  type ActionCatalog,
  type ExecuteOutcome,
  fencedExecutor,
  type Sent,
  type SubjectRegistration,
} from '../../../shared/core/next-actions/index.js';
import type { ApprovalRequest } from '../../core/agent-approvals/ApprovalRequests.port.js';
import { getApprovalService } from '../../core/agent-approvals/ApprovalService.js';

export const APPROVAL_SUBJECT = 'approval';
export const APPROVAL_KINDS = ['approve', 'reject'] as const;

export interface ApprovalState {
  requestId: string;
  tool: string;
  summary: string;
  changeRequestId: string | null;
}

export interface ApprovalOperations {
  get(id: string): Promise<ApprovalRequest | null>;
  approve(id: string, personId: string, viewer: Viewer): Promise<unknown>;
  reject(id: string, personId: string): Promise<unknown>;
}

const portApprovals: ApprovalOperations = {
  get: (id) => getApprovalService().get(id),
  approve: (id, personId, viewer: Viewer) => getApprovalService().approve(id, personId, viewer),
  reject: (id, personId) => getApprovalService().reject(id, personId),
};

const CATALOG: ActionCatalog<ApprovalState> = {
  approve: {
    mode: 'command',
    label: () => 'Approve',
    meaning: (s) => `Runs ${s.tool} as it was asked: ${s.summary}`,
    personOnly: true,
  },
  reject: {
    mode: 'command',
    label: () => 'Reject',
    meaning: (s) => `Declines ${s.tool}; nothing is done.`,
    personOnly: true,
  },
};

const KEEPS: ActionConsequence = { keeps: 'Keeps everything as it is until it runs.', drops: null };

// The person a call is made for: a person's route is the sub; a model's names them (`via:…:<sub>`).
function personOf(by: string): string {
  const actor = actorFromId(by);
  return 'sub' in actor ? actor.sub : by;
}

export function approvalSubject(
  ops: ApprovalOperations = portApprovals,
): SubjectRegistration<ApprovalState> {
  const done = new Map<string, ExecuteOutcome>();
  const pending = async (id: string) => {
    const request = await ops.get(id);
    return request?.status === 'pending' ? request : null;
  };
  const currentVersion = async (id: string) =>
    (await pending(id)) === null ? null : `${id}:pending`;
  const decide = (kind: 'approve' | 'reject') =>
    fencedExecutor<ApprovalState>({
      done,
      currentVersion,
      send: async ({ id, caller, viewer }): Promise<Sent> => {
        try {
          const by = personOf(caller.by);
          await (kind === 'approve' ? ops.approve(id, by, viewer) : ops.reject(id, by));
          return { status: 'done', says: kind === 'approve' ? 'Approved; it runs.' : 'Rejected.' };
        } catch (error) {
          if (error instanceof Error && 'statusCode' in error)
            return { status: 'refused', reason: errorMessage(error, 'Refused.') };
          if (error instanceof Error && error.name.endsWith('Error') && error.name !== 'Error')
            return { status: 'refused', reason: errorMessage(error, 'Refused.') };
          throw error;
        }
      },
    });
  return {
    type: APPROVAL_SUBJECT,
    kinds: APPROVAL_KINDS,
    reader: {
      async read(id) {
        const request = await pending(id);
        if (request === null) return null;
        return {
          version: `${id}:pending`,
          state: {
            requestId: id,
            tool: request.tool,
            summary: request.reason,
            changeRequestId: request.subject.kind === 'change_request' ? request.subject.id : null,
          },
        };
      },
    },
    policy: () => ['approve', 'reject'],
    catalog: CATALOG,
    consequence: () => KEEPS,
    executors: { approve: decide('approve'), reject: decide('reject') },
    auditSubject: async (id) => {
      const request = await ops.get(id);
      return request?.subject.kind === 'change_request'
        ? { changeRequestId: request.subject.id }
        : {};
    },
  };
}
