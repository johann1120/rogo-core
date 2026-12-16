// `cr_transcript` (_plans/cr-live-session-transcript-tool.md, phase 3): what an agent step's own
// session did, read from the harness's transcript. `agent_turns` is written when a run ends
// (`recordAgentTrace`), so `cr_events` turns show nothing of a step still running; the harness
// writes its transcript as it goes (`readAttemptTranscript`). Reading it is audited as the trace
// read is. Nothing changes state.
//
// A system step (_plans/cr-assist-tool-limits.md, 3.2) — a record whose agent row is
// `type: 'system'` (verify, commit, close, merge run on the System agent, so they have an agent id)
// — has no session to read: its own log lines at info (`cr_logs`' attempt read, 2.3) and its
// status stand in for the transcript. A missing session alone never makes a step a system step.

import type {
  CrTranscriptResult,
  CrTranscriptUnreadable,
  crTranscriptInputSchema,
} from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';

import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { readAttemptTranscript } from '../../../agent-execution/core/transcripts/attempt-transcript.js';
import { getLogger } from '../../../logger.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import { crLogCursorText } from '../../core/agent-interface/CrLogSource.port.js';
import { crDiagnostics, DIAGNOSTICS_MAX_LINES } from '../../core/agent-interface/diagnostics.js';
import type { ActivityRecordRow } from '../../core/domain/activity-record.js';
import {
  currentRunScope,
  EVERY_RECORD,
  type RunScope,
} from '../../core/domain/run-history-scope.js';
import { getActivityRecordRepository } from '../../core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getRunHistory } from '../../core/ports/RunHistory.port.js';
import { getScopeContextResolver } from '../../core/ports/ScopeContextResolver.port.js';

const RUNNING = 'in_progress';

// The attempt asked for, in any run; else the current run's running one; else the latest an agent
// ran in the current run (a record with an agent), by start (activity-data-model 5.1).
export function attemptOf(
  records: readonly ActivityRecordRow[],
  activityRecordId: string | null = null,
  scope: RunScope = EVERY_RECORD,
): ActivityRecordRow | null {
  if (activityRecordId !== null) {
    const asked = records.find((r) => r.id === activityRecordId);
    if (asked === undefined) throw notFound('ActivityRecord', activityRecordId);
    return asked;
  }
  const byStart = records
    .filter((r) => scope.includes(r) && r.agentId !== null && r.startedAt !== null)
    .toSorted((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0));
  return byStart.findLast((r) => r.status === RUNNING) ?? byStart.at(-1) ?? null;
}

const UNREADABLE_WORDS: Record<CrTranscriptUnreadable, string> = {
  no_attempt: 'it has no agent attempt',
  no_session: 'no session row names the attempt’s harness and session',
  harness_keeps_none: 'its harness keeps no transcript Rogo reads',
  not_found: 'the transcript file is not there',
};

function saysOf(result: Omit<CrTranscriptResult, 'says'>): string {
  const running = result.running ? ' (running)' : '';
  const what = result.activityType === null ? 'The attempt' : `${result.activityType}${running}`;
  const system = result.system ?? null;
  if (system !== null) {
    const ended =
      system.completedAt === null
        ? ` since ${result.startedAt ?? 'its start'}`
        : `, ended ${system.completedAt}`;
    const error = system.errorMessage === null ? '' : ` Its error: ${system.errorMessage}.`;
    const logs =
      system.logsUnavailable === null
        ? `${String(system.logLines.length)} log lines of its own at info so far, oldest first`
        : `its log lines could not be read: ${system.logsUnavailable}`;
    const more =
      system.next === null
        ? ''
        : ` More follow: cr_logs with \`activityRecordId: "${result.activityRecordId ?? ''}"\`, \`level: "info"\` and \`after: "${system.next}"\`.`;
    return `${what} is a system step: it runs no model and has no session. Status ${system.status}${ended}; ${logs}.${error}${more}`;
  }
  if (result.unreadable !== null) {
    return `${what}: its transcript cannot be read — ${UNREADABLE_WORDS[result.unreadable]}. Say nothing about what the agent did from this tool.`;
  }
  const idle =
    result.idleMs === null
      ? ''
      : `; it last wrote ${formatDuration(result.idleMs, { style: 'minutes' })} ago (${result.lastAt ?? ''})`;
  const shown =
    result.entries.length < result.total
      ? `, the newest ${String(result.entries.length)} returned`
      : '';
  return `${what}: ${String(result.total)} transcript entries, ${String(result.toolCalls)} tool calls, ${String(result.toolErrors)} errored${idle}${shown}.`;
}

export async function crTranscript(
  caller: ToolCaller,
  { changeRequestId, activityRecordId, limit }: z.infer<typeof crTranscriptInputSchema>,
): Promise<CrTranscriptResult> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
  const runScope = await currentRunScope(getRunHistory(), changeRequestId);
  const attempt = attemptOf(records, activityRecordId ?? null, runScope);
  if (attempt !== null && (await isSystemStep(attempt))) {
    return systemStep(changeRequestId, attempt);
  }
  const read = attempt === null ? null : await readAttemptTranscript(changeRequestId, attempt.id);
  if (attempt !== null && read !== null && read.unreadable !== 'no_session') {
    const scope = await getScopeContextResolver().resolve(changeRequestId);
    getLogger().info(
      {
        changeRequestId,
        action: 'read_cr_transcript',
        activityRecordId: attempt.id,
        clientId: scope.clientId,
        customerId: scope.customerId,
        repositoryId: scope.repositoryId,
        caller: actorId(caller),
        allowed: true,
      },
      'agent_trace.access',
    );
  }
  const entries = read?.entries ?? [];
  const unreadable: CrTranscriptUnreadable | null = read === null ? 'no_attempt' : read.unreadable;
  const lastAt = entries.findLast((e) => e.at !== null)?.at ?? null;
  const result: Omit<CrTranscriptResult, 'says'> = {
    changeRequestId,
    activityRecordId: attempt?.id ?? null,
    activityType: attempt?.activityType ?? null,
    running: attempt?.status === RUNNING,
    harness: read?.harness ?? null,
    sessionId: read?.sessionId ?? null,
    unreadable,
    startedAt: attempt?.startedAt?.toISOString() ?? null,
    lastAt,
    idleMs: lastAt === null ? null : Math.max(0, Date.now() - Date.parse(lastAt)),
    total: entries.length,
    toolCalls: entries.reduce((n, e) => n + e.toolCalls.length, 0),
    toolErrors: entries.reduce((n, e) => n + e.toolResults.filter((r) => r.isError).length, 0),
    entries: entries.slice(-limit).map((e) => ({
      at: e.at,
      role: e.role,
      text: e.text,
      toolCalls: [...e.toolCalls],
      toolResults: [...e.toolResults],
    })),
    system: null,
  };
  return { says: saysOf(result), ...result };
}

// A record whose agent row says it is the System (3.2): by the row's `type`, never by a missing
// session.
async function isSystemStep(attempt: ActivityRecordRow): Promise<boolean> {
  if (attempt.agentId === null) return false;
  const agent = await getAgentService().findById(attempt.agentId);
  return agent?.type === 'system';
}

// A system step: its status and its own log lines at info so far, read as `cr_logs`'
// `activityRecordId` read reads them (3.2).
async function systemStep(
  changeRequestId: string,
  attempt: ActivityRecordRow,
): Promise<CrTranscriptResult> {
  const logs = await crDiagnostics(changeRequestId, {
    activityRecordId: attempt.id,
    level: 'info',
    limit: DIAGNOSTICS_MAX_LINES,
  });
  const result: Omit<CrTranscriptResult, 'says'> = {
    changeRequestId,
    activityRecordId: attempt.id,
    activityType: attempt.activityType,
    running: attempt.status === RUNNING,
    harness: null,
    sessionId: null,
    unreadable: null,
    startedAt: attempt.startedAt?.toISOString() ?? null,
    lastAt: null,
    idleMs: null,
    total: 0,
    toolCalls: 0,
    toolErrors: 0,
    entries: [],
    system: {
      status: attempt.status,
      completedAt: attempt.completedAt?.toISOString() ?? null,
      errorMessage: attempt.errorMessage,
      logLines: logs.available ? logs.lines : [],
      logsUnavailable: logs.available ? null : logs.reason,
      next: logs.available && logs.next !== null ? crLogCursorText(logs.next) : null,
    },
  };
  return { says: saysOf(result), ...result };
}
