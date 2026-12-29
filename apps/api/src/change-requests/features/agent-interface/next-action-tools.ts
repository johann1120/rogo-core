// The next-actions tools of the change request agent interface (_docs/features/next-actions.md,
// _plans/next-actions.md Phase 3): `next_actions` reads any change request subject's offers —
// its park, a ticket, an ask, an intake, a Dispatcher finding — and `act` sends one of them.
//
// `act` is an act tool on the shared mechanism (`act-tool.ts`): filing, `needs_approval`, the
// fingerprint, execution ids and recovery are the mechanism's. Its policy is the `(subject, kind)`
// table (`policy.ts`, `ACT_POLICY`); once decided — alone, or approved — it calls
// `NextActionsService.act` as the requester, which answers `done` or `refused` with the offers.
// Approving goes through the approvals path, never through `act`.

import { actInputSchema, type CrNextActionToolInput } from '@rogo/api-schemas';
import type { ApprovalSubject } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { inConversation } from '../../../shared/core/domain/tool-caller.js';
import type { NextActionCaller, SubjectOwner } from '../../../shared/core/next-actions/ports.js';
import { getNextActions } from '../../../shared/core/next-actions/service.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

import { type ActOutcome, actTool, type Gathered } from './act-tools.js';

// What an act is filed against: the change request the subject is one's, else its work item.
function approvalSubjectOf(owner: SubjectOwner): ApprovalSubject | null {
  if (owner.changeRequestId !== undefined)
    return { kind: 'change_request', id: owner.changeRequestId };
  if (owner.workItemId !== undefined) return { kind: 'work_item', id: owner.workItemId };
  return null;
}

function callerOf(by: ToolCaller, audit: ActionAuditContext): NextActionCaller {
  if (audit.decision === 'approval' && audit.approvedBy !== null)
    return { kind: 'person', by: audit.approvedBy };
  return { kind: by.kind === 'system' ? 'system' : 'person_via_model', by: actorId(by) };
}

export async function nextActions(
  _caller: ToolCaller,
  { subject }: CrNextActionToolInput<'next_actions'>,
) {
  return getNextActions().offers(subject);
}

const act = actTool({
  name: 'act',
  description:
    'Do one thing a subject offers (`next_actions` lists them: its park, a ticket, an ask, an intake, a Dispatcher finding), on the version it was offered on: `subject` as `next_actions` returned it, `kind`, `args` for an offer that needs input, and your `reason`. Acts at once only where the policy lets it; otherwise asks a person first (your editor asks you before it runs). A subject that moved, or a kind not offered now, is refused with what it offers now.',
  input: actInputSchema,
  personOnly: (args) => getNextActions().personOnly(args.subject, args.kind),
  async gather(caller, args): Promise<Gathered> {
    const service = getNextActions();
    const view = await service.offers(args.subject);
    const owner = await service.ownerOf(args.subject);
    const subject = approvalSubjectOf(owner);
    if (view.subject === null || subject === null)
      throw new HttpError(
        404,
        'NOT_FOUND',
        `${args.subject.type} ${args.subject.id} waits on nothing.`,
      );
    return {
      subject,
      facts: {
        subject: view.subject,
        kind: args.kind,
        offered: view.offers.map((offer) => offer.kind),
      },
      policyFacts: {
        cr: null,
        act: { subjectType: args.subject.type, kind: args.kind },
        ...(inConversation(caller) && caller.access !== undefined && { access: caller.access }),
      },
    };
  },
  // A kind not offered now, or a version that moved, is a call the tool is not for: answered at
  // once with what it offers now, never filed.
  admit(args, gathered) {
    const offered = gathered.facts['offered'] as string[];
    const current = gathered.facts['subject'] as { version: string };
    if (!offered.includes(args.kind))
      throw new HttpError(
        409,
        'NOT_OFFERED',
        `${args.kind} is not offered now; offered: ${offered.join(', ') || 'nothing'}.`,
      );
    if (current.version !== args.subject.version)
      throw new HttpError(
        409,
        'STALE',
        'It changed since it was offered: read next_actions again.',
      );
  },
  async act(args, { by, audit, executionId }, viewer): Promise<ActOutcome> {
    const result = await getNextActions().act(
      {
        subject: args.subject,
        kind: args.kind,
        ...(args.args === undefined ? {} : { args: args.args }),
        reason: args.reason,
      },
      callerOf(by, audit),
      { viewer, executionId, audit },
    );
    if (result.status === 'refused')
      return {
        status: 'refused',
        says: result.reason,
        output: { code: result.code, offers: result.offers },
        refusal: result.code,
      };
    return { status: 'done', says: result.says, output: result.output, audited: true };
  },
  // Recovery of an approved act cut off before it answered: the kind's executor says whether its
  // execution took effect (a park's resume, by its durable source); else it runs again, and the
  // core's version fence refuses it if the subject already moved on.
  async effectOf(args, execution) {
    const status = await getNextActions().effectOf(args.subject, args.kind, execution.executionId);
    return status === 'done'
      ? { status: 'done', output: { subject: args.subject, kind: args.kind, recovered: true } }
      : { status: 'not_done' };
  },
  describe: (args) =>
    `${args.kind.replaceAll('_', ' ')} on ${args.subject.type.replaceAll('_', ' ')} ${args.subject.id}`,
});

export const NEXT_ACTION_ACT_TOOLS = { act };
