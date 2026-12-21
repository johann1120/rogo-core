// The work tracking agent interface's signal tool (_plans/work-tracking-agent-interface.md, 4.7):
// `recent_work_signals`, for an agent that missed a hook — the `work.signal.*` the watch and the
// proposals wrote, read back from the signal outbox through its port, newest first and bounded.
// Each is what its hook carried, with its cause key and a sentence. The outbox is shared with the
// change request interface; this tool lists its `work.signal.*` rows only.

import {
  type RecentWorkSignal,
  type RecentWorkSignalsResult,
  recentWorkSignalsInputSchema,
  type WorkSignalData,
  workSignalTypeSchema,
} from '@rogo/api-schemas';
import type { ZodRawShape, z } from 'zod';

import {
  getSignalOutbox,
  type SignalRow,
} from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { WORK_SIGNAL_PREFIX } from '../../core/agent-interface/watch.js';

// What a row's data says it was about, in a few words.
function sayOne(type: RecentWorkSignal['type'], data: Record<string, unknown>): string {
  const item = typeof data['workItemNumber'] === 'string' ? data['workItemNumber'] : null;
  const next = typeof data['suggestedTool'] === 'string' ? `, next: ${data['suggestedTool']}` : '';
  switch (type) {
    case 'work.signal.ready_to_close': {
      const uncovered = Number(data['uncoveredCount'] ?? 0);
      const lines = uncovered === 0 ? '' : `, ${String(uncovered)} “Done when” lines uncovered`;
      return `${item ?? 'A work item'} is ready to close${lines}${next}`;
    }
    case 'work.signal.plan_moved': {
      const cr =
        typeof data['changeRequestNumber'] === 'string'
          ? data['changeRequestNumber']
          : 'a change request';
      return `${item ?? 'An Epic'}'s plan version ${String(data['planVersion'])} moved ${cr} after it started${next}`;
    }
    case 'work.signal.stale': {
      return `${item ?? 'A work item'} is In Progress and quiet for ${String(data['days'])} days since ${String(data['quietSince'])}${next}`;
    }
    case 'work.signal.proposal_decided': {
      const filed = item === null ? '' : `, filed as ${item}`;
      return `A proposal (${String(data['proposalKey'])}) was ${String(data['decision'])}${filed}`;
    }
    case 'work.signal.proposal_created': {
      return `A proposal (${String(data['proposalKey'])}) was made`;
    }
  }
}

// One outbox row as the tool lists it; null for a row of no work signal type.
function wire(row: SignalRow): RecentWorkSignal | null {
  const type = workSignalTypeSchema.safeParse(row.type);
  if (!type.success || row.subject.kind === 'change_request') return null;
  return {
    id: row.id,
    type: type.data,
    causeKey: row.causeKey,
    subject: { kind: row.subject.kind, id: row.subject.id },
    changeRequestId: row.changeRequestId,
    customerId: row.customerId,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    data: row.data as WorkSignalData,
    says: `${sayOne(type.data, row.data)}.`,
  };
}

function say(signals: readonly RecentWorkSignal[], truncated: boolean): string {
  if (signals.length === 0) return 'No work signal matches.';
  const n = signals.length;
  const lines = signals.map((s) => `${s.type} at ${s.createdAt}: ${s.says}`);
  const more = truncated ? '; older ones match too' : '';
  return `${String(n)} ${n === 1 ? 'work signal' : 'work signals'}, newest first${more}: ${lines.join(' ')}`;
}

export async function recentWorkSignals(
  _caller: ToolCaller,
  input: z.infer<typeof recentWorkSignalsInputSchema>,
): Promise<RecentWorkSignalsResult> {
  // One more than asked, to say whether more match.
  const rows = await getSignalOutbox().recent({
    limit: input.limit + 1,
    typePrefix: WORK_SIGNAL_PREFIX,
    customerId: input.customerId,
    ...(input.workItemId !== undefined && {
      subject: { kind: 'work_item' as const, id: input.workItemId },
    }),
    ...(input.types !== undefined && { types: input.types }),
    ...(input.since !== undefined && { since: new Date(input.since) }),
  });
  const truncated = rows.length > input.limit;
  const signals = rows.slice(0, input.limit).flatMap((row) => {
    const signal = wire(row);
    return signal === null ? [] : [signal];
  });
  return { says: say(signals, truncated), signals, truncated };
}

// The tool's entry, as the tool table (`tools.ts`) lists it: its arguments parsed by its schema
// before it runs.
export const RECENT_WORK_SIGNALS_TOOL = {
  name: 'recent_work_signals',
  description:
    'One customer’s work signals — ready_to_close, plan_moved, stale, proposal_decided — newest first, for a person or operations System. Name customerId; filter by work item, type and since. Each has its cause key, state, suggested tool and any approval link.',
  inputShape: recentWorkSignalsInputSchema.shape as ZodRawShape,
  run: (caller: ToolCaller, args: unknown): Promise<RecentWorkSignalsResult> =>
    recentWorkSignals(caller, recentWorkSignalsInputSchema.parse(args ?? {})),
} as const;
