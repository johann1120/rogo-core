// The change request agent interface's signal tool (_plans/change-request-agent-interface.md,
// 5.8): `recent_signals`, for an agent that missed a hook — the signals the watch wrote, read back
// from the signal outbox through its port, newest first and bounded. Each is what its hook
// carried: ids, the state, the cause, the suggested tool and a pending approval's link. The outbox
// is shared with the work tracking interface; this tool lists its `cr.signal.*` rows only.
// `cr_wait` (_plans/agent-cr-wait-note-and-step-handoff.md, Phase 1) waits on one change request
// for its next signal or a move of its facts (`core/agent-interface/wait.ts`).

import type {
  CrWaitInput,
  CrWaitResult,
  CrWaitWoke,
  RecentSignal,
  RecentSignalsResult,
  recentSignalsInputSchema,
} from '@rogo/api-schemas';
import type { z } from 'zod';

import { getSignalOutbox } from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  CR_SIGNAL_PREFIX,
  type CrSignalRow,
  crSignalRow,
} from '../../core/agent-interface/cr-signal-rows.js';
import {
  abortableSleep,
  type CrWaitDeps,
  type CrWaitOutcome,
  crWaitMarker,
  crWaitSignals,
  waitForCr,
} from '../../core/agent-interface/wait.js';
import { crFactsNow } from './read-tools.js';

function wire(row: CrSignalRow): RecentSignal {
  return {
    id: row.id,
    type: row.type,
    changeRequestId: row.changeRequestId,
    customerId: row.customerId,
    at: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    data: row.data,
  };
}

function say(signals: readonly RecentSignal[], truncated: boolean): string {
  if (signals.length === 0) return 'No signal matches.';
  const n = signals.length;
  const lines = signals.map((s) => {
    const cause = s.data.causeKind === null ? '' : ` (${s.data.causeKind})`;
    const next = s.data.suggestedTool === null ? '' : `, next: ${s.data.suggestedTool}`;
    return `${s.type} on ${s.changeRequestId} at ${s.at}${cause}${next}`;
  });
  const more = truncated ? '; older ones match too' : '';
  return `${String(n)} ${n === 1 ? 'signal' : 'signals'}, newest first${more}: ${lines.join('; ')}.`;
}

export async function recentSignals(
  caller: ToolCaller,
  input: z.infer<typeof recentSignalsInputSchema>,
): Promise<RecentSignalsResult> {
  const customerId =
    caller.kind === 'system' ? input.customerId : (caller.customerId ?? input.customerId);
  if (caller.kind !== 'system' && customerId === undefined) {
    throw new HttpError(
      403,
      'NO_CUSTOMER',
      'Name a customer to read its change request signals.',
      undefined,
      { retriable: false },
    );
  }
  // One more than asked, to say whether more match.
  const rows = await getSignalOutbox().recent({
    limit: input.limit + 1,
    typePrefix: CR_SIGNAL_PREFIX,
    ...(customerId !== undefined && { customerId }),
    ...(input.changeRequestId !== undefined && { changeRequestId: input.changeRequestId }),
    ...(input.types !== undefined && { types: input.types }),
    ...(input.since !== undefined && { since: new Date(input.since) }),
  });
  const truncated = rows.length > input.limit;
  const signals = rows.slice(0, input.limit).map((row) => wire(crSignalRow(row)));
  return { says: say(signals, truncated), signals, truncated };
}

// The readers `waitForCr` polls, as the running api has them: the facts `explain_cr` keys, the CR
// store document's version, and the outbox's `cr.signal.*` rows of the change request.
export const portCrWaitDeps: CrWaitDeps = {
  facts: crFactsNow,
  marker: crWaitMarker,
  signals: crWaitSignals,
  now: () => Date.now(),
  sleep: abortableSleep,
};

const WOKE_WORDS: Readonly<Record<CrWaitWoke, string>> = {
  signal: 'A signal came',
  changed: 'It moved',
  timeout: 'Nothing new within the wait',
  aborted: 'The wait was cancelled',
};

function waitSays(outcome: CrWaitOutcome, signals: readonly RecentSignal[]): string {
  const head = WOKE_WORDS[outcome.woke];
  const told = signals.length === 0 ? '' : ` (${signals.map((signal) => signal.type).join(', ')})`;
  const now = outcome.facts === null ? ' It is not in flight.' : ` ${outcome.facts.says}`;
  return `${head}${told}.${now} Pass \`cursor\` to the next cr_wait to go on from here.`;
}

// `cr_wait` (1.4): reads under `cr.view` like `recent_signals`; the deps are a parameter for specs.
export async function crWait(
  _caller: ToolCaller,
  input: CrWaitInput,
  viewer: Viewer,
  signal?: AbortSignal,
  deps: CrWaitDeps = portCrWaitDeps,
): Promise<CrWaitResult> {
  const outcome = await waitForCr(
    deps,
    {
      changeRequestId: input.changeRequestId,
      ...(input.cursor !== undefined && {
        cursor: { at: new Date(input.cursor.at), seenIds: input.cursor.seenIds },
      }),
      timeoutMs: input.timeoutSeconds * 1000,
    },
    viewer,
    signal,
  );
  const signals = outcome.signals.map((row) => wire(row));
  return {
    woke: outcome.woke,
    says: waitSays(outcome, signals),
    signals,
    facts: outcome.facts,
    cursor: { at: outcome.cursor.at.toISOString(), seenIds: [...outcome.cursor.seenIds] },
  };
}

// The signal tools, as `tools.ts` lists them beside the read tools.
export const SIGNAL_TOOLS = {
  recent_signals: {
    description:
      'Change request signals — needs_you, stuck, failed, stranded, ready, ended, finished — newest first, with state, cause, suggested tool and any approval link. A person reads one customer; the operations System may omit customerId for its full feed. Filter by change request, type and since.',
    run: recentSignals,
  },
  cr_wait: {
    description:
      'The way to follow one change request from an agent: waits until there is news — a new signal (needs_you, stuck, failed, stranded, ready, ended, finished), or its cause, step or state moved — or the timeout (default 50 s, at most 290 s), and returns why it woke, the new signals, its facts now and a `cursor`. Pass the `cursor` back to the next call to go on where this one stopped; no signal is repeated or lost. A wait longer than 60 s needs the MCP client’s tool timeout raised (Codex `tool_timeout_sec`).',
    run: (caller: ToolCaller, input: CrWaitInput, viewer: Viewer, signal?: AbortSignal) =>
      crWait(caller, input, viewer, signal),
  },
} as const;
