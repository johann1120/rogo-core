// The single capture seam (G1 + G7): redact the captured turns, run the G5
// audit and persist them to agent_turns — and persist the run's model
// requests to model_requests (pipeline-efficiency #6). Shared by the real and
// fake executors so both honour the same governance. Best-effort throughout — a
// trace hiccup must never fail an otherwise-successful activity.
//
// A change request's run appends its turns to its attempt in the store: the
// `agent_turns` rows keyed by the attempt (`activity_records.id`), expired by
// the capture-aware retention (`traceRetention.ts`). Nothing goes into the CR
// folder: the `trace.ndjson` the worktree used to get is gone (one-cr-store
// 9.4) — it sat in a worktree under SOURCE_ROOT, where the trace sweep never
// looked, and nothing read it.

import { capList, fitPayload } from '@rogo/audit-events';
import type {
  ActivityRunOwner,
  RunOwner,
} from '../../../../change-requests/core/domain/run-owner.js';
import { getLogger } from '../../../../logger.js';
import { withAuditPanel } from '../../../../platform/core/audit/panel.js';
import { emitAudit } from '../../../../platform/core/ports/AuditEmitter.port.js';
import type { CapturedTurn, ModelRequest } from '../../../core/domain/agent.js';
import type { PersistableAgentTurn } from '../../../core/domain/agent-trace.js';
import {
  redactCapturedTurn,
  scrubSecretsInString,
} from '../../../core/domain/agent-trace-redaction.js';
import { isShellCallFlag, shellCallCounts } from '../../../core/domain/shell-calls.js';
import {
  getAgentTraceRepository,
  type TraceOwnerInput,
  traceOwnerInput,
  traceOwnerOf,
} from '../../../core/ports/AgentTraceRepository.port.js';
import { auditTurns, type TurnAuditContext } from './auditTurns.js';

// A change request's run passes its activity and CR, as it always has; a
// feature's run passes `owner` in their place (stage 2 chunk 4b).
export type RecordAgentTraceInput = TraceOwnerInput & {
  agentSessionId: string | undefined;
  correlationId: string | null;
  turns: CapturedTurn[];
  // One per model request the run sent (`AgentSessionInfo.requests`). Absent
  // when the harness keeps no record of them.
  requests?: ModelRequest[];
  // The model entry the run was sent for (`AgentConfig.modelEntryId`, D15),
  // filed on each of its requests. Absent or null: none.
  modelEntryId?: string | null;
  // The harness and the model that ran, named on the run's `agent.trace`
  // fact. Absent or null: not known to the caller.
  harness?: string | null;
  model?: string | null;
  // G7 content gate (env.CAPTURE_AGENT_CONTENT). Off → metadata only.
  captureContent: boolean;
  // G5 audit context: where writes are expected (a CR's worktree, a feature's
  // workspace) and the directories reads outside it are allowed from.
  audit: TurnAuditContext;
  // The run's place on a panel (`AgentContext.panel`, review-panels 5.3), named
  // on its `agent.trace` fact. Absent: a single agent's run.
  panel?: unknown;
};

// What a log line names the run by: its activity record, as every line did
// before a run could have another owner, or the feature's record.
function logSubject(
  owner: RunOwner,
): { activityRecordId: string } | { ownerFeature: string; ownerId: string } {
  return owner.kind === 'activity'
    ? { activityRecordId: owner.activityRecordId }
    : { ownerFeature: owner.feature, ownerId: owner.id };
}

// Returns a small summary the caller folds into its cost-telemetry line (G5).
export interface RecordAgentTraceSummary {
  recorded: number;
  flagged: number;
}

export async function recordAgentTrace(
  input: RecordAgentTraceInput,
): Promise<RecordAgentTraceSummary> {
  if (input.agentSessionId === undefined) return { recorded: 0, flagged: 0 };
  const owner = traceOwnerOf(input);
  // Only a change request's run is on the record — an intake or a session
  // outside a CR is a feature's. A model run with no turns is a fact too, so
  // this comes before the early return below; a step that ran no model (a
  // system or null agent, `harness: 'none'`) has nothing to say here.
  const ranAModel = input.turns.length > 0 || (input.harness != null && input.harness !== 'none');
  if (owner.kind === 'activity' && owner.changeRequestId !== '' && ranAModel) {
    emitTraceFact(input.agentSessionId, owner, input);
  }
  // Whether or not any turn was captured: the requests come from the
  // harness's own record, not from the stream the turns are folded from.
  await recordRequests(input.agentSessionId, owner, input);
  if (input.turns.length === 0) return { recorded: 0, flagged: 0 };

  // G5 audit runs on the RAW turns (it needs full paths/commands), but emits
  // only redaction-safe flag details. G7 redaction then strips the turns; the
  // safe flags ride along. Nothing unsafe is ever persisted.
  // The audit reads the run's turns together: a shell call reported twice is classified once
  // (`auditTurns`).
  const flagsByTurn = auditTurns(input.turns, input.audit);
  const persistable: PersistableAgentTurn[] = input.turns.map((raw, i) => {
    const redacted = redactCapturedTurn(raw, input.captureContent);
    return { ...redacted, flags: flagsByTurn.at(i) ?? [] };
  });

  let persisted = true;
  try {
    await getAgentTraceRepository().recordTurns({
      agentSessionId: input.agentSessionId,
      ...traceOwnerInput(owner),
      correlationId: input.correlationId,
      turns: persistable,
    });
  } catch (error) {
    persisted = false;
    getLogger().error(
      {
        ...logSubject(owner),
        err: error,
      },
      'agent_trace.persist.failed',
    );
  }
  if (persisted) await logShellCalls(input.agentSessionId, owner, input);

  return {
    recorded: persistable.length,
    // A turn with an alarm: a shell call's class is a count, not one.
    flagged: persistable.filter((t) => t.flags.some((f) => !isShellCallFlag(f.code))).length,
  };
}

// `agent_trace.shell_calls` (model-step-tools 12.1): the step's shell calls by class, read back
// from its recorded turns — every session of the attempt (a failover's too) or of the feature's
// run — so a count is what `agent_turns` holds, whichever harness ran. Best-effort: a read that
// fails is said, never the trace's failure.
async function logShellCalls(
  agentSessionId: string,
  owner: RunOwner,
  input: RecordAgentTraceInput,
): Promise<void> {
  try {
    const repository = getAgentTraceRepository();
    const rows =
      owner.kind === 'activity'
        ? await repository.listTurnsForActivity(owner.activityRecordId)
        : await repository.listTurnsByOwner(owner.feature, owner.id);
    getLogger().info(
      {
        ...logSubject(owner),
        ...(owner.kind === 'activity' &&
          owner.changeRequestId !== '' && { changeRequestId: owner.changeRequestId }),
        agentSessionId,
        ...(typeof input.harness === 'string' &&
          input.harness !== '' && { harness: input.harness }),
        turns: rows.length,
        shellCalls: shellCallCounts(rows),
      },
      'agent_trace.shell_calls',
    );
  } catch (error) {
    getLogger().warn({ ...logSubject(owner), err: error }, 'agent_trace.shell_calls.read_failed');
  }
}

// `agent.trace` (_plans/cr-retro/detailed-design.md §4, 1.7): what a change
// request's run did with its turns and tools — totals, per tool, and the turns
// that erred — counted on the RAW turns, so redaction cannot change a count.
// Names and counts only: no text, tool input or result ever goes in, and no
// per-call duration, which no harness captures. Built whole inside the guard:
// a fact that cannot be built is dropped, never the trace.
function emitTraceFact(
  agentSessionId: string,
  owner: ActivityRunOwner,
  input: RecordAgentTraceInput,
): void {
  try {
    const byName = new Map<string, { calls: number; errors: number }>();
    const errorTurns: { i: number; at: string; tool: string }[] = [];
    let toolCalls = 0;
    let toolErrors = 0;
    for (const turn of input.turns) {
      let firstError: string | undefined;
      for (const call of turn.toolCalls) {
        const name = call.name === '' ? 'unnamed' : call.name;
        const tool = byName.get(name) ?? { calls: 0, errors: 0 };
        tool.calls += 1;
        toolCalls += 1;
        if (call.isError === true) {
          tool.errors += 1;
          toolErrors += 1;
          firstError ??= name;
        }
        byName.set(name, tool);
      }
      if (firstError !== undefined) {
        errorTurns.push({ i: turn.index, at: isoOf(turn.endedAt), tool: firstError });
      }
    }
    // Most-called first, so the cap drops the tools the run hardly used.
    const tools = [...byName]
      .map(([name, counts]) => ({ name, ...counts }))
      .toSorted((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
    const byTool = capList(tools, 40);
    const erred = capList(errorTurns, 20);
    const payload = {
      sessionId: agentSessionId,
      // A run that never started names its model `''` (`noRun`): no model then.
      ...(typeof input.harness === 'string' && input.harness !== '' && { harness: input.harness }),
      ...(typeof input.model === 'string' && input.model !== '' && { model: input.model }),
      turns: input.turns.length,
      toolCalls,
      toolErrors,
      byTool: byTool.items,
      byToolTotal: byTool.total,
      errorTurns: erred.items,
      errorTurnsTotal: erred.total,
    };
    emitAudit({
      type: 'agent.trace',
      subject: withAuditPanel(
        { changeRequestId: owner.changeRequestId, activityRecordId: owner.activityRecordId },
        input.panel,
      ),
      ...(input.correlationId !== null && { correlationId: input.correlationId }),
      payload: fitPayload(payload, ['byTool', 'errorTurns']),
    });
  } catch (error: unknown) {
    // The record never fails the work; a CR's audit losing its trace fact is said (run-logging 3.9).
    getLogger().warn({ err: error, fact: 'agent.trace' }, 'agent_trace.audit_emit_failed');
  }
}

// A turn's end as the fact's schema reads it (UTC, `Z`), whatever offset the
// harness stamped; left as it came when it does not parse.
function isoOf(at: string): string {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? at : new Date(ms).toISOString();
}

async function recordRequests(
  agentSessionId: string,
  owner: RunOwner,
  input: RecordAgentTraceInput,
): Promise<void> {
  if (input.requests === undefined || input.requests.length === 0) return;
  try {
    await getAgentTraceRepository().recordRequests({
      agentSessionId,
      ...traceOwnerInput(owner),
      // The provider's own failure text is the one free-form field; it can
      // echo a request back, so it gets the scrub every trace string gets.
      requests: input.requests.map((request) => ({
        ...request,
        error: request.error === null ? null : scrubSecretsInString(request.error),
      })),
      modelEntryId: input.modelEntryId ?? null,
    });
  } catch (error) {
    getLogger().error(
      {
        ...logSubject(owner),
        err: error,
      },
      'agent_trace.requests.persist.failed',
    );
  }
}
