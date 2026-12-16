// Who sat on a producer's panel (_plans/mvp-rework/09-design-panel.md, "Independence"): the agent
// rows a reviewer at L2+ must not be, beside the producer that ran last.
//
// A panel producer's latest record is not enough. A design's gate revises it with the
// consolidator alone (`reviseBy: 'consolidator'`), and that record names no members — yet the
// design the reviewer reads was synthesised from the cycle-1 members' work. And the consolidator's
// own assignment may have changed between cycles. So the panel is the UNION of every successful
// consolidator record of the producing type since the step's latest redo — the run the reviewer
// reviews — their agents and the members each one names (`inputData.panel.memberRecordIds`), each
// member's agent read off its own record (`inputData.execution.agentId`). A redo starts the
// producer over: what sat on the panel before it wrote nothing the reviewer now reads.
//
// Pure: the producing type's records in, the seats out. The executor reads the records.

import { isRecord } from '@rogo/api-schemas/primitives';

// One record of the producing type, in this change request and phase, as the reader selects it.
export interface ProducerRecordRow {
  id: string;
  status: string;
  createdAt: Date;
  inputData: unknown;
  // Why the attempt ran (`ActivityRecord.trigger`): `{ trigger: 'first' | 'send_back' | 'resume' |
  // 'redo', … }`; null on a record from before it.
  trigger: unknown;
}

// One seat of the producer's panel: the agent row, and where it sat (`consolidator`, `m1`, …).
export interface ProducerPanelSeat {
  agentId: string;
  seat: string;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function panelOf(inputData: unknown): Record<string, unknown> | null {
  return objectOf(objectOf(inputData)?.['panel']);
}

function executionAgentOf(inputData: unknown): string | null {
  const agentId = objectOf(objectOf(inputData)?.['execution'])?.['agentId'];
  return typeof agentId === 'string' && agentId !== '' ? agentId : null;
}

function isRedo(row: ProducerRecordRow): boolean {
  return objectOf(row.trigger)?.['trigger'] === 'redo';
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/**
 * Every seat of the producer's panel since the step's latest redo, each (agent, seat) once, in
 * the order the records ran. Empty when the producer never ran as a panel since then — a single
 * producer's independence is the executor's single-producer check, unchanged.
 */
export function producerPanelSeats(records: readonly ProducerRecordRow[]): ProducerPanelSeat[] {
  const byId = new Map(records.map((row) => [row.id, row]));
  const redoAt = records
    .filter((row) => isRedo(row))
    .reduce<number | null>(
      (latest, row) => Math.max(latest ?? Number.NEGATIVE_INFINITY, row.createdAt.getTime()),
      null,
    );
  const consolidators = records
    .filter(
      (row) =>
        row.status === 'success' &&
        panelOf(row.inputData)?.['role'] === 'consolidator' &&
        (redoAt === null || row.createdAt.getTime() >= redoAt),
    )
    .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const seats: ProducerPanelSeat[] = [];
  const seen = new Set<string>();
  const add = (agentId: string | null, seat: string): void => {
    if (agentId === null || seen.has(`${agentId}\u0000${seat}`)) return;
    seen.add(`${agentId}\u0000${seat}`);
    seats.push({ agentId, seat });
  };
  for (const consolidator of consolidators) {
    add(executionAgentOf(consolidator.inputData), 'consolidator');
    for (const memberId of stringsOf(panelOf(consolidator.inputData)?.['memberRecordIds'])) {
      const member = byId.get(memberId);
      if (member === undefined) continue;
      const key = panelOf(member.inputData)?.['key'];
      add(executionAgentOf(member.inputData), typeof key === 'string' ? key : 'a member');
    }
  }
  return seats;
}
