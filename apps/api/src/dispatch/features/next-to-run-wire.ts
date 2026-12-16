// `next_to_run`'s answer on the wire (_plans/dispatcher-keeps-work-moving.md 4.1): the service's
// result (`NextToRun.port.ts`) as the route, the tool and the in-flight page carry it — its history
// entries' dates as ISO strings, and only what a reader needs of each entry (the claim keys,
// fingerprints and detail stay in the store and `pnpm logs cr <id>`).

import type { ActionHistoryEntry, NextToRunResult as NextToRunWire } from '@rogo/api-schemas';

import type { HistoryEntry } from '../core/ports/ActionHistory.port.js';
import type { NextToRunResult } from '../core/ports/NextToRun.port.js';

function entryWire(entry: HistoryEntry): ActionHistoryEntry {
  return {
    id: entry.id,
    service: entry.service,
    mode: entry.mode,
    action: entry.action,
    outcome: entry.outcome,
    reason: entry.reason,
    by: entry.by,
    at: entry.at.toISOString(),
    next: entry.next,
  };
}

export function nextToRunWire(result: NextToRunResult): NextToRunWire {
  return {
    customerId: result.customerId,
    mode: result.mode,
    candidates: result.candidates.map((candidate) => ({
      changeRequestId: candidate.changeRequestId,
      display: candidate.display,
      state: candidate.state,
      blockers: candidate.blockers.map((blocker) => ({ ...blocker })),
      action: { ...candidate.action },
      approvalNeeded: candidate.approvalNeeded,
      why: candidate.why,
      history: candidate.history.map((entry) => entryWire(entry)),
    })),
    chosen: result.chosen,
    awaitingApproval: result.awaitingApproval,
    summary: result.summary,
    acted: result.acted === null ? null : { ...result.acted },
    heldBy: result.heldBy,
  };
}
