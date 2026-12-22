// The workflow recovery gated tool (_plans/change-request-agent-interface.md 4.4): `recover_cr`,
// a thin call to `recover_cr`'s operation (`getCrRecovery()`, `core/agent-interface/recovery.ts`):
//
//   cannot_replay   terminate the named run, then cancel the change request or restart it from
//                   its first step in the next generation's run (`action`, required then).
//   not_picked_up   ask the worker to restart (at most one request per interval).
//
// Always a person's approval (`GATED_TOOL_NAMES`). The fingerprint is the cause that holds and the
// workflow run it holds in (`check()`): on an approve, a cause that went away or a run that took
// the named one's place is STALE and nothing is done; so is the operation's own live re-check
// refusing STALE. A call on a change request with no cause to recover, or `cannot_replay` without
// an `action`, is refused at once and files no request (the check's reasons in its details). The
// operation writes its own `cr.recovery_requested` line with the act's `agent` context.

import {
  type CrRecoveryToolInput,
  isTerminalCrStatus,
  recoverCrInputSchema,
} from '@rogo/api-schemas';
import { crLogger } from '../../../logger.js';
import {
  type ApprovalEffect,
  ApprovalStaleError,
} from '../../../platform/core/agent-approvals/executors.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor } from '../../../shared/core/domain/actor.js';
import {
  getWorkflowEngine,
  type WorkflowRun,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { workflowIdFor } from '../../core/domain/workflow-id.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import {
  getCrRecovery,
  type RecoveryCause,
  type RecoveryCheck,
  type RecoveryRequest,
} from '../../core/ports/CrRecovery.port.js';
import { type ActOutcome, type ActTool, actTool, type Gathered } from './act-tools.js';

type Args = CrRecoveryToolInput<'recover_cr'>;

// The approval's fingerprint: the cause that holds now and the run it holds in.
interface RecoveryFacts {
  changeRequestId: string;
  cause: RecoveryCause | null;
  runId: string | null;
}

function factsOf(stored: Record<string, unknown>): RecoveryFacts {
  const cause = stored['cause'];
  const runId = stored['runId'];
  return {
    changeRequestId: String(stored['changeRequestId']),
    cause: cause === 'cannot_replay' || cause === 'not_picked_up' ? cause : null,
    runId: typeof runId === 'string' ? runId : null,
  };
}

// `action` is what `cannot_replay` does; for `not_picked_up` it is not passed on.
function actionFor(cause: RecoveryCause, args: Args): Pick<RecoveryRequest, 'action'> {
  return cause === 'cannot_replay' && args.action !== undefined ? { action: args.action } : {};
}

// The cause a recovery is made on: the operation's `check`, except for one case it does not name.
// A latest run already TERMINATED while its change request is not over is the `cannot_replay` a
// recovery was finishing — its terminate landed, its cancel or restart did not (an approve
// interrupted between the two). It is reported as that cause on that run, so the interrupted
// approve re-gathers the fingerprint it was made on and `recover()` finishes it (a named run
// already terminated is what it finishes from); a person can finish one the same way.
async function causeOf(changeRequestId: string): Promise<RecoveryCheck> {
  const check = await getCrRecovery().check(changeRequestId);
  if (check.cause !== null) return check;
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null || cr.status === 'draft' || isTerminalCrStatus(cr.status)) return check;
  let run: WorkflowRun | null;
  try {
    run = await getWorkflowEngine().describeRun(workflowIdFor(changeRequestId));
  } catch (error) {
    crLogger(changeRequestId, { tool: 'recover_cr' }).warn(
      { err: error },
      'agent_interface.recovery_run_unreadable',
    );
    return check;
  }
  if (run?.status !== 'terminated') return check;
  return {
    changeRequestId,
    cause: 'cannot_replay',
    runId: run.runId,
    prerequisites: { ok: true, reasons: [] },
  };
}

const recoverCrTool = actTool({
  name: 'recover_cr',
  description:
    'Recover a change request whose workflow is stranded, on the cause the in-flight view names: `cannot_replay` (its workflow task fails on every replay) terminates the run, then cancels the change request or restarts it from its first step in a new run — `action` cancel|restart, required then; `not_picked_up` (a step scheduled and no worker started it) asks the worker to restart. Refused at once when neither cause holds. Your editor asks first, then runs as your request immediately approved by you; a conversation waits for its card’s approval. A System always files a request for a person to approve. The cause and run must still match when it executes.',
  input: recoverCrInputSchema,
  async gather(_system, args): Promise<Gathered> {
    const check = await causeOf(args.changeRequestId);
    const facts: RecoveryFacts = {
      changeRequestId: args.changeRequestId,
      cause: check.cause,
      runId: check.runId,
    };
    return {
      subject: { kind: 'change_request', id: args.changeRequestId },
      facts: { ...facts },
      policyFacts: { cr: null },
    };
  },
  async act(args, { by, audit, gathered }): Promise<ActOutcome> {
    const facts = factsOf(gathered.facts);
    if (facts.cause === null || facts.runId === null) {
      return {
        status: 'refused',
        says: 'Neither cannot_replay nor not_picked_up holds now; nothing was done.',
        output: { code: 'NO_CAUSE' },
      };
    }
    const outcome = await getCrRecovery().recover(args.changeRequestId, {
      cause: facts.cause,
      ...actionFor(facts.cause, args),
      expectedRunId: facts.runId,
      by,
      audit,
    });
    if (outcome.status === 'refused') {
      // The run moved or closed under the request: the request ends stale, nothing done.
      if (outcome.code === 'STALE' && audit.decision === 'approval') {
        throw new ApprovalStaleError(
          { ...facts },
          { ...facts, runId: outcome.runId },
          outcome.says,
        );
      }
      return {
        status: 'refused',
        says: outcome.says,
        output: { code: outcome.code, kind: outcome.kind, runId: outcome.runId },
        audited: true,
      };
    }
    return {
      status: outcome.status,
      says: outcome.says,
      output: { kind: outcome.kind, runId: outcome.runId, effects: outcome.effects },
      audited: true,
    };
  },
  // Whether an interrupted approved run already took effect: the operation asks the engine and the
  // worker restart requests for the execution's own outcome.
  async effectOf(args, execution): Promise<ApprovalEffect> {
    const facts = factsOf(execution.request.facts);
    if (facts.cause === null || facts.runId === null) return { status: 'not_done' };
    const effect = await getCrRecovery().effectOf(args.changeRequestId, {
      cause: facts.cause,
      ...actionFor(facts.cause, args),
      expectedRunId: facts.runId,
      executionId: execution.executionId,
    });
    return { status: effect };
  },
  // What it does once approved, and who acts next (_plans/cr-assist-tool-limits.md, 6.3): for
  // not_picked_up, a request — the worker acts on it.
  describe: (args) => {
    if (args.action === undefined) {
      return `Recover change request ${args.changeRequestId}'s stranded workflow (not_picked_up: restart the worker). Approved, it files a worker restart request: the worker acts on it — it exits, its restart policy brings it back, and the step is picked up then.`;
    }
    const next =
      args.action === 'restart' ? ' Approved, a new run then starts at its first step.' : '';
    return `Recover change request ${args.changeRequestId}'s stranded workflow (cannot_replay: terminate its run, then ${args.action} it).${next}`;
  },
});

// Called by the agent: refused at once, filing no request, when there is nothing to recover or
// `cannot_replay` has no `action`; otherwise the mechanism files the request.
const recoverCr: ActTool = {
  ...recoverCrTool,
  async run(system: SystemActor, raw: never, viewer: Viewer) {
    const args = raw as Args;
    const check = await causeOf(args.changeRequestId);
    if (check.cause === null) {
      throw new HttpError(
        409,
        'NO_CAUSE',
        `Nothing to recover: ${check.prerequisites.reasons.join(' ')}`,
        { reasons: check.prerequisites.reasons, runId: check.runId },
        {
          retriable: false,
          remediation: 'read explain_cr; recover_cr acts on cannot_replay or not_picked_up only',
        },
      );
    }
    if (check.cause === 'cannot_replay' && args.action === undefined) {
      throw new HttpError(
        400,
        'ACTION_REQUIRED',
        'Its workflow cannot replay: say what follows the terminate, action cancel or restart.',
        { cause: check.cause, runId: check.runId },
        { retriable: true, remediation: 'call recover_cr again with action cancel or restart' },
      );
    }
    return recoverCrTool.run(system, raw, viewer);
  },
};

export const RECOVERY_TOOLS = {
  recover_cr: recoverCr,
} as const satisfies Record<string, ActTool>;
