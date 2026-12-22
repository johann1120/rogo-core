// The dispatch gated tools (_plans/change-request-agent-interface.md, 4.7), on the shared mechanism
// (`act-tools.ts`), each through the service its route calls (`dispatch/features/dispatch.routes.ts`):
//
//   allow_together     `DispatchService.grant`   POST /api/dispatch/permissions
//   revoke_permission  `DispatchService.revoke`  DELETE /api/dispatch/permissions/:id
//   dismiss            `DispatchService.dismiss` POST /api/dispatch/dismiss
//   next_to_run        `INextToRun.run`          POST /api/dispatch/next-to-run
//
// `next_to_run` (_plans/dispatcher-keeps-work-moving.md 4.1) is the one with a `mode`
// (`readOrActTool`): its read is free and runs at once; its act is a person's approval, its subject
// the change request the read chose, its fingerprint that choice and its act. Approved, the service
// re-runs the read and sends the chosen root's act under the customer's acting lock; nothing chosen
// (or a different one) is refused at the call (409) or STALE at approve.
//
// Always a person's approval (`GATED_TOOL_NAMES`). A dispatch act is the customer's; its approval's
// subject is the change request it names — for a permission, the earlier of the pair; for a
// finding, its change request (an overlap's first change request, else its first work item).
//
// The fingerprint:
//   allow_together     the pair, each one's declared functional areas now (`InFlightService`), and
//                      the permission in force for the pair (its id and what it was granted on).
//   revoke_permission  the permission in force by that id: its pair and what it was granted on.
//   dismiss            the finding by its key in the customer's report now, and what it names.
// A permission that is not in force, or a finding that is not in the report, is refused at once
// (404); met on an approve, the request fails with that message and nothing is done.
//
// The service writes no audit line of its own (it logs the act's context), so the mechanism writes
// the act's one line, `agent.action_taken`.

import {
  allowTogetherInputSchema,
  type DispatchReport,
  dismissInputSchema,
  type InFlightChangeRequestItem,
  nextToRunInputSchema,
  revokePermissionInputSchema,
} from '@rogo/api-schemas';

import {
  getDispatchService,
  PermissionRefusedError,
} from '../../../dispatch/core/DispatchService.js';
import { getInFlightService } from '../../../dispatch/core/in-flight/InFlightService.js';
import { getNextToRun, type NextToRunResult } from '../../../dispatch/core/ports/NextToRun.port.js';
import { nextToRunWire } from '../../../dispatch/features/next-to-run-wire.js';
import { permissionWire } from '../../../dispatch/features/permissions.js';
import type { ApprovalSubject } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  type ActOutcome,
  type ActTool,
  actTool,
  type Gathered,
  type ReadOrActTool,
  readOrActTool,
} from './act-tools.js';

const crSubject = (id: string): ApprovalSubject => ({ kind: 'change_request', id });

const sorted = (ids: readonly string[]): string[] => ids.toSorted((a, b) => a.localeCompare(b));

// The permission in force for the customer that matches, as the fingerprint keeps it.
async function permissionInForce(
  customerId: string,
  matches: (p: {
    id: string;
    earlierChangeRequestId: string;
    laterChangeRequestId: string;
  }) => boolean,
  viewer: Viewer,
) {
  const inForce = await getDispatchService().permissionsInForce(customerId, viewer);
  const found = inForce.find((p) => matches(p));
  if (found === undefined) return null;
  return {
    id: found.id,
    earlierChangeRequestId: found.earlierChangeRequestId,
    laterChangeRequestId: found.laterChangeRequestId,
    declaredAtGrant: [...found.declaredAtGrant],
    earlierDeclaredAtGrant: [...found.earlierDeclaredAtGrant],
    metAtGrant: [...found.metAtGrant],
  };
}

function refused(error: unknown): ActOutcome | null {
  if (error instanceof PermissionRefusedError) {
    return {
      status: 'refused',
      says: `Refused (${error.refusal}): ${error.message}. Nothing was done.`,
      output: { code: error.refusal },
    };
  }
  return null;
}

// ── allow_together ──────────────────────────────────────────────────────────

const allowTogether = actTool({
  name: 'allow_together',
  description:
    'Ask the operator to let two overlapping change requests of a customer run together (the Dispatcher’s permission): the later one runs beside the earlier, started one. `declared`, the later one’s functional areas as you saw them, refuses a grant on a scope that has changed. Always needs a person’s approval; answered `needs_approval` with the link.',
  input: allowTogetherInputSchema,
  async gather(_system, args, viewer: Viewer): Promise<Gathered> {
    const { customerId, earlierChangeRequestId, laterChangeRequestId } = args;
    const { view } = await getInFlightService().of(customerId, viewer);
    const declaredOf = (id: string): string[] | null => {
      const item = view.items.find(
        (i): i is InFlightChangeRequestItem => i.type === 'change_request' && i.id === id,
      );
      return item === undefined ? null : sorted(item.areas.declared);
    };
    return {
      subject: crSubject(earlierChangeRequestId),
      facts: {
        customerId,
        earlierChangeRequestId,
        laterChangeRequestId,
        earlierDeclared: declaredOf(earlierChangeRequestId),
        laterDeclared: declaredOf(laterChangeRequestId),
        permission: await permissionInForce(
          customerId,
          (p) =>
            p.earlierChangeRequestId === earlierChangeRequestId &&
            p.laterChangeRequestId === laterChangeRequestId,
          viewer,
        ),
      },
      policyFacts: { cr: null },
    };
  },
  async act(args, { by, audit }, viewer: Viewer): Promise<ActOutcome> {
    const { customerId, earlierChangeRequestId, laterChangeRequestId, declared } = args;
    try {
      const { permission, outcome } = await getDispatchService().grant(
        {
          customerId,
          earlierChangeRequestId,
          laterChangeRequestId,
          ...(declared !== undefined && { declared }),
        },
        actorId(by),
        viewer,
        audit,
      );
      return {
        status: outcome,
        says:
          outcome === 'reused'
            ? 'A permission in force already said the same; nothing was written.'
            : `They may run together now (permission ${permission.id}).`,
        output: permissionWire(permission),
      };
    } catch (error) {
      const outcome = refused(error);
      if (outcome !== null) return outcome;
      throw error;
    }
  },
  describe: ({ earlierChangeRequestId, laterChangeRequestId, customerId }) =>
    `Let change request ${laterChangeRequestId} run together with ${earlierChangeRequestId} (customer ${customerId}).`,
});

// ── revoke_permission ───────────────────────────────────────────────────────

const revokePermission = actTool({
  name: 'revoke_permission',
  description:
    'Ask the operator to revoke a permission in force (`list_permissions`) for two change requests to run together: the later one waits for the earlier again. Always needs a person’s approval; answered `needs_approval` with the link.',
  input: revokePermissionInputSchema,
  async gather(_system, { customerId, permissionId }, viewer: Viewer): Promise<Gathered> {
    const permission = await permissionInForce(customerId, (p) => p.id === permissionId, viewer);
    if (permission === null) {
      throw new HttpError(
        404,
        'NOT_FOUND',
        `No permission ${permissionId} in force in customer ${customerId}`,
      );
    }
    return {
      subject: crSubject(permission.earlierChangeRequestId),
      facts: { customerId, permissionId, permission },
      policyFacts: { cr: null },
    };
  },
  async act({ customerId, permissionId }, { by, audit }): Promise<ActOutcome> {
    const revoked = await getDispatchService().revoke(customerId, permissionId, actorId(by), audit);
    return revoked === 'revoked'
      ? { status: 'done', says: `Permission ${permissionId} is revoked.`, output: { revoked } }
      : {
          status: 'reused',
          says: `No live permission ${permissionId}: it was revoked already; nothing changed.`,
          output: { revoked },
        };
  },
  describe: ({ permissionId, customerId }) =>
    `Revoke permission ${permissionId} (customer ${customerId}) for two change requests to run together.`,
});

// ── dismiss ─────────────────────────────────────────────────────────────────

type Finding = DispatchReport['outOfDate'][number] | DispatchReport['overlaps'][number];

function findingSubject(finding: Finding): ApprovalSubject {
  if ('changeRequest' in finding) return crSubject(finding.changeRequest.id);
  const cr = [finding.a, finding.b].find((ref) => ref.kind === 'change_request');
  return cr === undefined ? { kind: 'work_item', id: finding.a.id } : crSubject(cr.id);
}

// What the finding names, for the fingerprint: its kind and the work it is about.
function findingFacts(finding: Finding) {
  if ('changeRequest' in finding) {
    return { kind: finding.kind, changeRequestId: finding.changeRequest.id };
  }
  return { kind: 'overlap', a: finding.a.id, b: finding.b.id, strength: finding.strength };
}

const dismiss = actTool({
  name: 'dismiss',
  description:
    'Ask the operator to dismiss a finding of the customer’s Dispatcher report (`dispatch_report`, by its `key`) — "not now", until its facts change. Always needs a person’s approval; answered `needs_approval` with the link.',
  input: dismissInputSchema,
  async gather(_system, { customerId, findingKey }, viewer: Viewer): Promise<Gathered> {
    const report = await getDispatchService().report(customerId, viewer);
    const finding: Finding | undefined =
      report.outOfDate.find((f) => f.key === findingKey) ??
      report.overlaps.find((f) => f.key === findingKey);
    if (finding === undefined) {
      throw new HttpError(
        404,
        'NOT_FOUND',
        `No finding ${findingKey} in customer ${customerId}'s Dispatcher report (dismissed already, or its facts changed)`,
      );
    }
    return {
      subject: findingSubject(finding),
      facts: { customerId, findingKey, finding: findingFacts(finding) },
      policyFacts: { cr: null },
    };
  },
  async act({ customerId, findingKey }, { by, audit }): Promise<ActOutcome> {
    await getDispatchService().dismiss(customerId, findingKey, actorId(by), audit);
    return {
      status: 'done',
      says: `Finding ${findingKey} is dismissed until its facts change.`,
      output: { customerId, findingKey },
    };
  },
  describe: ({ findingKey, customerId }) =>
    `Dismiss the Dispatcher's finding ${findingKey} (customer ${customerId}) until its facts change.`,
});

// By name, as `tools.ts` lists them.
export const DISPATCH_TOOLS = {
  allow_together: allowTogether,
  revoke_permission: revokePermission,
  dismiss,
} as const satisfies Record<string, ActTool>;

// ── next_to_run ─────────────────────────────────────────────────────────────

// What an act's answer is to the act mechanism: only an act the service sent and saw done took
// effect; nothing sent (the switch, no new work, the lock, nothing chosen) is a refusal.
function nextToRunOutcome(result: NextToRunResult): ActOutcome {
  const output = nextToRunWire(result);
  const { acted } = result;
  if (acted === null) {
    return {
      status: 'refused',
      says: `Nothing was sent: ${result.summary}`,
      output,
      refusal:
        result.heldBy === null ? 'NOTHING_TO_RUN' : `NEXT_TO_RUN_${result.heldBy.toUpperCase()}`,
    };
  }
  if (acted.outcome === 'done') {
    return { status: 'done', says: result.summary, output };
  }
  return {
    status: acted.outcome,
    says: `The ${acted.action} of ${acted.changeRequestId} ${acted.outcome === 'refused' ? 'was refused' : 'failed'}: ${acted.reason ?? result.summary}`,
    output,
    refusal: `NEXT_TO_RUN_${acted.outcome.toUpperCase()}`,
  };
}

const nextToRun: ReadOrActTool = readOrActTool({
  name: 'next_to_run',
  description:
    'Which held change request of a customer moves next, and how: every change request the Dispatcher holds, roots first, each with its state, what holds it, the act that would move it (start, release, resume, a design redo, or escalate with what a person must do), whether that act needs a person’s approval, and its history of earlier tries; and the one it would choose (`mode: "read"`, the default, free, sends nothing). `mode: "act"` sends the chosen one’s act: always a person’s approval, answered `needs_approval` with the link; refused when nothing can be sent now.',
  input: nextToRunInputSchema,
  async read(caller, { customerId }, viewer: Viewer) {
    return nextToRunWire(
      await getNextToRun().run(customerId, { mode: 'read', by: actorId(caller) }, viewer),
    );
  },
  act: {
    async gather(caller, { customerId }, viewer: Viewer): Promise<Gathered> {
      const read = await getNextToRun().run(
        customerId,
        { mode: 'read', by: actorId(caller) },
        viewer,
      );
      // What an approved act sends: the root that moves alone, else the one awaiting approval.
      const target = read.chosen ?? read.awaitingApproval;
      const chosen = read.candidates.find((c) => c.changeRequestId === target);
      if (chosen === undefined) {
        throw new HttpError(409, 'NOTHING_TO_RUN', `Nothing can be moved now: ${read.summary}`);
      }
      return {
        subject: crSubject(chosen.changeRequestId),
        // The fingerprint: the change request chosen, where it stands and the act that moves it.
        facts: {
          customerId,
          chosen: chosen.changeRequestId,
          state: chosen.state,
          action: chosen.action.kind,
          ...(chosen.action.kind === 'redo' && { redoKey: chosen.action.key }),
        },
        policyFacts: { cr: null, mode: 'act' },
      };
    },
    async act({ customerId }, { by, audit }, viewer: Viewer): Promise<ActOutcome> {
      return nextToRunOutcome(
        await getNextToRun().run(
          customerId,
          {
            mode: 'act',
            by: actorId(by),
            audit,
            approvedBy: audit.approvedBy ?? null,
          },
          viewer,
        ),
      );
    },
    describe: ({ customerId }, facts) => {
      const action = typeof facts['action'] === 'string' ? facts['action'] : 'its act';
      const chosen = typeof facts['chosen'] === 'string' ? facts['chosen'] : '';
      return `Move the next held change request of customer ${customerId}: ${action} ${chosen}. Approved, \`next_to_run\` re-reads and sends that act under the customer's acting lock.`;
    },
  },
});

// The tools with a `mode`, by name, as `tools.ts` lists them.
export const NEXT_TO_RUN_TOOLS = { next_to_run: nextToRun } as const;
