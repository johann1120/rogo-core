'use client';

// The agent's turn-by-turn record for the latest run. The spine is
// `record.transcript` — the assistant's text and the NAME of each tool it
// called, in order. What each call touched lives in the captured trace
// (`agent_turns.tool_calls[]`, served by the agent-trace read surface), so the
// tab fetches that and prints each call's target next to its name
// (`toolCallSummary`), with a failed call marked.
//
// The trace only ever adds to a line: until it arrives, when the request
// fails, when it holds nothing (a run from before the trace, a run that
// recorded none), or when its calls do not line up one-for-one with the
// transcript's, the tab shows the transcript exactly as it is stored.

import { useEffect, useState } from 'react';
import { z } from 'zod';

import { useCr } from '@/change-requests/components/CrContext';
import type { ActivityRecordRow, TranscriptEntry } from '@/change-requests/lib/snapshotTypes';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import { correlatedFetch } from '@/shared/lib/correlation';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { type StoredToolCall, summarizeToolCall, type ToolCallSummary } from './toolCallSummary';

// The part of an `agent_turns` row (AgentTurnRow) this tab reads.
const storedTurnSchema = z.object({
  agentSessionId: z.string(),
  turnIndex: z.number(),
  startedAt: z.string(),
  toolCalls: z.array(
    z.object({
      name: z.string(),
      input: z.record(z.string(), z.unknown()),
      isError: z.boolean().optional(),
    }),
  ),
});

type StoredTurn = z.infer<typeof storedTurnSchema>;

const turnsResponseSchema = z.object({
  data: z.object({ turns: z.array(storedTurnSchema) }),
});

// `GET /api/change-requests/:crId/activities/:activityRecordId/tool-calls` —
// behind the user's own login (the `/api/debug/agent-trace` twin needs the
// machine health token, which a browser never holds). Every captured turn of
// one activity record, oldest first, with its tool calls' stored inputs.
async function fetchActivityTurns(
  apiUrl: string,
  accessToken: string,
  crId: string,
  activityRecordId: string,
  signal: AbortSignal,
): Promise<StoredTurn[]> {
  const res = await correlatedFetch(
    `${apiUrl}/api/change-requests/${encodeURIComponent(crId)}/activities/${encodeURIComponent(activityRecordId)}/tool-calls`,
    { headers: { authorization: `Bearer ${accessToken}` }, credentials: 'include', signal },
  );
  if (!res.ok) throw new Error(`agent trace failed (${String(res.status)})`);
  return turnsResponseSchema.parse(await res.json()).data.turns;
}

// The transcript is the LATEST session's (the snapshot reads the last of the
// record's sessions), while the trace holds every session of the record — so
// only the session that started last is lined up against it.
function latestSessionCalls(turns: readonly StoredTurn[]): StoredToolCall[] {
  const startOf = new Map<string, string>();
  for (const turn of turns) {
    const seen = startOf.get(turn.agentSessionId);
    if (seen === undefined || turn.startedAt < seen)
      startOf.set(turn.agentSessionId, turn.startedAt);
  }
  let latest: string | null = null;
  let latestStart = '';
  for (const [session, start] of startOf) {
    if (latest === null || start > latestStart) {
      latest = session;
      latestStart = start;
    }
  }
  return turns
    .filter((turn) => turn.agentSessionId === latest)
    .toSorted((a, b) => a.turnIndex - b.turnIndex)
    .flatMap((turn) => turn.toolCalls);
}

// Transcript index → the stored call it records. Only when the calls line up
// one-for-one, by name and in order, with the transcript's tool entries —
// otherwise nothing, and every line stays as stored.
function summariesByEntry(
  entries: readonly TranscriptEntry[],
  calls: readonly StoredToolCall[],
): ReadonlyMap<number, ToolCallSummary> {
  const toolEntries = entries.flatMap((entry, index) =>
    entry.type === 'tool_use' ? [{ entry, index }] : [],
  );
  if (toolEntries.length === 0 || toolEntries.length !== calls.length) return new Map();
  const summaries = new Map<number, ToolCallSummary>();
  for (const [i, { entry, index }] of toolEntries.entries()) {
    const call = calls.at(i);
    if (call === undefined || call.name !== entry.toolName) return new Map();
    summaries.set(index, summarizeToolCall(call));
  }
  return summaries;
}

// The latest run's stored calls for this record, or `null` while they are
// loading, when the request failed, or before the first answer. Refetched when
// the transcript gains tool entries — the trace is written when a run ends.
function useStoredCalls(
  activityRecordId: string | null,
  toolEntryCount: number,
): readonly StoredToolCall[] | null {
  const { crId, apiUrl, accessToken } = useCr();
  const [loaded, setLoaded] = useState<{
    readonly recordId: string;
    readonly calls: readonly StoredToolCall[];
  } | null>(null);

  useEffect(() => {
    if (activityRecordId === null || toolEntryCount === 0) return;
    const controller = new AbortController();
    fetchActivityTurns(apiUrl, accessToken, crId, activityRecordId, controller.signal)
      .then((turns) => {
        if (controller.signal.aborted) return;
        setLoaded({ recordId: activityRecordId, calls: latestSessionCalls(turns) });
      })
      .catch(() => {
        // No trace for this run (or no access to it): the transcript alone.
      });
    return () => {
      controller.abort();
    };
  }, [apiUrl, accessToken, crId, activityRecordId, toolEntryCount]);

  return loaded !== null && loaded.recordId === activityRecordId ? loaded.calls : null;
}

function ToolCallLine({
  toolName,
  summary,
}: {
  readonly toolName: string | undefined;
  readonly summary: ToolCallSummary | undefined;
}) {
  if (summary === undefined) {
    return <span className="font-mono text-xs text-info">⚙ {toolName}</span>;
  }
  return (
    <span
      className="flex min-w-0 items-center gap-2 font-mono text-xs"
      data-testid="transcript-tool-call"
    >
      <span className={summary.failed ? 'shrink-0 text-destructive' : 'shrink-0 text-info'}>
        ⚙ {summary.tool}
      </span>
      {summary.target !== null && (
        <span className="min-w-0 truncate text-foreground" title={summary.target}>
          {summary.target}
        </span>
      )}
      {summary.failed && (
        <Pill className="shrink-0 bg-destructive/15 text-destructive">failed</Pill>
      )}
    </span>
  );
}

export function TranscriptTab({ record }: { readonly record: ActivityRecordRow | null }) {
  const entries = record?.transcript ?? [];
  const toolEntryCount = entries.filter((e) => e.type === 'tool_use').length;
  const calls = useStoredCalls(record?.id ?? null, toolEntryCount);
  const summaries =
    calls === null ? new Map<number, ToolCallSummary>() : summariesByEntry(entries, calls);

  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">No transcript captured for this run.</p>;
  }
  return (
    <ol className="space-y-2 text-sm">
      {entries.map((e, i) => (
        <li key={`${String(e.turn)}-${String(i)}`} className="flex min-w-0 gap-2">
          <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
            {e.turn}
          </span>
          {e.type === 'tool_use' ? (
            <ToolCallLine toolName={e.toolName} summary={summaries.get(i)} />
          ) : (
            <Markdown source={e.text ?? ''} className={cn('gap-2', AGENT_VOICE)} />
          )}
        </li>
      ))}
    </ol>
  );
}
