import { randomUUID } from 'node:crypto';

import type { ActPreview } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext, ActionVia } from '../../../shared/core/domain/action-audit.js';
import { actorFromId, actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { hasFullAskAccess } from '../../../shared/core/domain/ask-access.js';
import { inConversation, inEditor } from '../../../shared/core/domain/tool-caller.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type {
  ApprovalRequest,
  ApprovalSubject,
} from '../../core/agent-approvals/ApprovalRequests.port.js';
import { getApprovalService } from '../../core/agent-approvals/ApprovalService.js';
import { actRoute } from '../../core/agent-approvals/act-route.js';
import {
  type ApprovalExecution,
  ApprovalExecutionError,
  type ApprovalExecutor,
  approvalExecutors,
  registerApprovalExecutor,
} from '../../core/agent-approvals/executors.js';
import type { CatalogActRequested } from '../../core/agent-toolsets/Toolsets.port.js';
import { agentActionFact } from '../../core/audit/action.js';
import { emitAudit } from '../../core/ports/AuditEmitter.port.js';

// What an act did. `refused` and `failed`: nothing took effect.
export interface ActOutcome {
  status: 'done' | 'reused' | 'refused' | 'failed';
  says: string;
  output: unknown;
  // True when the service the act called already wrote this act's `agent` context onto its own
  // audit line — or, for `reused`, did on the first execution. Otherwise the mechanism writes the
  // act's one line itself: `agent.action_taken`.
  audited?: boolean;
  // A refused or failed act: the service's code, as its route answers it.
  refusal?: string;
  // An act alone whose facts moved: gather and decide again, once.
  again?: boolean;
}

export interface ActFiling {
  readonly name: string;
  readonly by: ToolCaller;
  readonly subject: ApprovalSubject;
  readonly args: Record<string, unknown>;
  readonly facts: Record<string, unknown>;
  readonly reason: string;
  readonly policy: string;
  readonly preview?: ActPreview | undefined;
  readonly filedArgs?: Record<string, unknown> | undefined;
}

export async function fileAct(filing: ActFiling): Promise<CatalogActRequested> {
  const { name, by, subject, args, facts, reason, policy, preview, filedArgs } = filing;
  const via = viaOf(by);
  const { result, request, created } = await getApprovalService().request({
    subject,
    tool: name,
    args: { ...args },
    facts,
    reason,
    requestedBy: actorId(by),
    ...(via !== null && { via }),
  });
  return {
    ...result,
    policy,
    ...(preview !== undefined && { preview }),
    expiresAt: request.expiresAt,
    created,
    ...(filedArgs !== undefined && { filedArgs: { ...filedArgs } }),
  };
}

export function aloneAudit(
  name: string,
  by: ToolCaller,
  reason: string,
  executionId: string = randomUUID(),
): ActionAuditContext & { executionId: string } {
  const via = viaOf(by);
  return {
    tool: name,
    decision: 'alone',
    ...(hasFullAskAccess(by) && { access: 'full' as const }),
    reason,
    requestedBy: actorId(by),
    approvedBy: null,
    requestId: null,
    executionId,
    ...(via !== null && { via }),
  };
}

// The act's one audit line, when its service wrote none: `agent.action_taken` with the act's
// `agent` context and the outcome it had.
export function auditAct(
  name: string,
  subject: ApprovalSubject,
  audit: ActionAuditContext,
  outcome: ActOutcome,
): void {
  if (outcome.audited === true) return;
  emitAudit({
    type: 'agent.action_taken',
    subject: subject.kind === 'change_request' ? { changeRequestId: subject.id } : {},
    payload: {
      tool: name,
      subject: { kind: subject.kind, id: subject.id },
      agent: agentActionFact(audit, outcome.status),
    },
  });
}

export function runsAtOnce(
  by: ToolCaller,
  act: Pick<Parameters<typeof actRoute>[0], 'decision' | 'reversible' | 'personOnly'>,
): boolean {
  if (inEditor(by)) return false;
  if (
    inConversation(by) &&
    actRoute({ ...act, way: 'conversation', cards: !hasFullAskAccess(by) }) === 'now'
  )
    return true;
  throw new HttpError(403, 'EDITOR_ONLY', 'Only a person in their own editor performs an act.');
}

export interface ApprovedAct<A> {
  readonly name: string;
  parse(raw: unknown): A;
  describe: ApprovalExecutor['describe'];
  actsAs(execution: ApprovalExecution): ToolCaller | null;
  readonly requesters: string;
  run(
    args: A,
    by: ToolCaller,
    audit: ActionAuditContext,
    execution: ApprovalExecution,
    viewer: Viewer,
  ): Promise<{ outcome: ActOutcome; subject: ApprovalSubject }>;
  effectOf: ApprovalExecutor['effectOf'];
}

export function executorOf<A>(act: ApprovedAct<A>): ApprovalExecutor {
  return {
    describe: act.describe,
    run: async (execution, viewer) => {
      const { request } = execution;
      const by = act.actsAs(execution);
      if (by === null) {
        throw new ApprovalExecutionError(
          `The request was filed by ${request.requestedBy}, ${act.requesters}; nothing was done.`,
        );
      }
      const audit: ActionAuditContext = {
        tool: act.name,
        decision: 'approval',
        reason: request.reason,
        requestedBy: request.requestedBy,
        approvedBy: execution.approvedBy,
        requestId: request.id,
        executionId: execution.executionId,
        ...(request.via !== null && { via: request.via }),
      };
      const args = act.parse(request.args);
      const { outcome, subject } = await act.run(args, by, audit, execution, viewer);
      auditAct(act.name, subject, audit, outcome);
      if (outcome.status === 'refused' || outcome.status === 'failed') {
        throw new ApprovalExecutionError(outcome.says, undefined, outcome.refusal);
      }
      return { status: outcome.status, says: outcome.says, output: outcome.output };
    },
    effectOf: act.effectOf,
  };
}

export function describer<A>(
  name: string,
  input: { safeParse(raw: unknown): { success: true; data: A } | { success: false } },
  describe: (args: A, facts: Record<string, unknown>) => string,
): ApprovalExecutor['describe'] {
  return (request) => {
    const parsed = input.safeParse(request.args);
    return parsed.success ? describe(parsed.data, request.facts) : name;
  };
}

// How a person through a model filed a request: the conversation and the session's model, or the
// editor. Null for a System.
export function viaOf(caller: ToolCaller): ActionVia | null {
  if (caller.kind === 'system' || caller.way === 'run') return null;
  return caller.way === 'conversation'
    ? { conversationId: caller.conversationId, model: caller.model }
    : { editor: caller.client };
}

// Who an approved request acts as: the requesting System, the person through their editor, or the
// person through the conversation with the model the request stored (an id alone carries no
// model). Null for anyone else — a person's own id.
export function requesterOf(
  request: Pick<ApprovalRequest, 'requestedBy' | 'via'>,
): ToolCaller | null {
  const by = actorFromId(request.requestedBy);
  if (by.kind === 'system') return by;
  if (by.kind !== 'person_via_model') return null;
  if (by.way !== 'conversation') return by;
  const via = request.via;
  const model = via !== null && 'conversationId' in via ? via.model : null;
  return { ...by, model };
}

// Registers each act tool's approval executor on the process's registry — from the composition
// root and the integration harness, never at import (the harness clears the registry between
// specs). A tool whose own executor is already registered is skipped; another executor under its
// name throws, as the registry does.
export function registerActToolExecutors(
  tools: readonly { readonly name: string; readonly executor: ApprovalExecutor }[],
): void {
  const registry = approvalExecutors();
  for (const tool of tools) {
    if (registry.get(tool.name) === tool.executor) continue;
    registerApprovalExecutor(tool.name, tool.executor);
  }
}
