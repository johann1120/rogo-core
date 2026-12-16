// The gate comment ledger in the prompt (_plans/jev/jev-pilots-implementation.md 7.3): at a
// reviewer's history build from round 2 on, once `gate_comment_addressed` acts, the ledger rows of
// the exact delivery the reviewer reviews are read back, and each item judged NOT addressed above
// its threshold is listed under "Still open from earlier rounds" (`core/gate-history/still-open.ts`).
// Built and left off: with the purpose not listed in ROGO_DECIDE_ACT (or no threshold anywhere)
// `ledgerActs()` is false, the builder never calls this, and the section is today's byte for byte.
//
//   - The rows: one per item of the round's plan, by its subject — the delivery's identity (change
//     request, gate step, phase, round, delivering commit) and the item's key — so a row of
//     another delivery is never read.
//   - The wait: the rows answered already are read at once; for the rest — this build's own ask,
//     or a parallel reviewer's — it waits, polling, for at most DECIDE_TIMEOUT_MS from its start.
//     What is still missing then is left out.
//   - The judgement, per row: answered, at the purpose's current question version, its mode `act`
//     for the model that answered (`resolveMode`: a fallback with no threshold of its own never
//     acts), and P(not addressed) = 1 − P(yes) at or above that model's threshold for `addressed`.
//
// Never throws: a read that fails or hangs ends the wait with what it had.

import { setTimeout as sleep } from 'node:timers/promises';

import { getLogger } from '../../../../logger.js';
import type { StillOpenItem } from '../../gate-history/still-open.js';
import { decideMayAct, decideTimeoutMs, effectiveModeOf } from '../decide.js';
import {
  GATE_LEDGER_PURPOSE,
  type LedgerAt,
  type LedgerPlan,
  ledgerSubjects,
} from '../gate-ledger/ledger.js';
import { ADDRESSED } from '../gate-ledger/questions.js';
import { type DecisionRow, getDecisionLog } from '../ports/DecisionLog.port.js';
import { actThresholdFor, decidePurpose } from '../purposes.js';

import { ActTimeout, bounded } from './bounded.js';

// A read that ran out its bound is the wait ending (debug); any other failure is said at warn.
function noteFailure(error: unknown, msg: string): void {
  if (error instanceof ActTimeout) getLogger().debug({ err: error }, msg);
  else getLogger().warn({ err: error }, msg);
}

// How often the rows still missing are read again while the wait lasts.
export const STILL_OPEN_POLL_MS = 100;

// The ledger's ask a build started: the round's plan, and its answers settling.
export interface LedgerAsk {
  readonly plan: LedgerPlan;
  readonly answered: Promise<unknown>;
}

// Whether a reviewer's build reads the ledger back at all.
export function ledgerActs(): boolean {
  return decideMayAct(GATE_LEDGER_PURPOSE);
}

// The row's item, when it is judged still open.
function judged(item: LedgerPlan['items'][number], row: DecisionRow): StillOpenItem | null {
  const purpose = decidePurpose(GATE_LEDGER_PURPOSE);
  if (row.outcome !== 'ok' || row.model === null) return null;
  if (row.questionVersion !== purpose.questionVersion) return null;
  if (effectiveModeOf(GATE_LEDGER_PURPOSE, row.model) !== 'act') return null;
  const threshold = actThresholdFor(purpose, row.model, ADDRESSED);
  if (threshold === null) return null;
  const answer = new Map(Object.entries(row.answers ?? {})).get(ADDRESSED);
  if (answer?.kind !== 'noul') return null;
  const pOpen = 1 - answer.pYes;
  if (pOpen < threshold) return null;
  return {
    text: item.text,
    at: item.at,
    weight: item.weight,
    reviewer: item.reviewer,
    raisedIn: item.raisedIn,
    pOpen,
  };
}

// The rows of the plan's subjects completed by `deadline`, by the item's place in the plan.
async function completedRows(
  at: LedgerAt,
  plan: LedgerPlan,
  deadline: number,
  answered: Promise<unknown>,
): Promise<Map<number, DecisionRow>> {
  const subjects = ledgerSubjects(at, plan);
  const done = new Map<number, DecisionRow>();
  // Set by the ask's answers settling; read at each poll.
  const ask = { settled: false };
  const woken = answered.then(
    () => {
      ask.settled = true;
    },
    // silent-catch-ok: only wakes the poll; the ask's failure is read where its answers are awaited
    () => {
      ask.settled = true;
    },
  );
  for (;;) {
    const missing = subjects.flatMap((s, i) => (done.has(i) ? [] : [{ i, subject: s.subject }]));
    const left = deadline - Date.now();
    if (missing.length === 0 || left <= 0) break;
    try {
      const rows = await bounded(
        Promise.all(
          missing.map(({ subject }) => getDecisionLog().bySubject(GATE_LEDGER_PURPOSE, subject)),
        ),
        left,
      );
      for (const [k, row] of rows.entries()) {
        const place = missing.at(k)?.i;
        if (place !== undefined && row !== null && row.outcome !== 'pending') done.set(place, row);
      }
    } catch (error) {
      noteFailure(error, 'gate_ledger.still_open.rows_unread');
      break;
    }
    const wait = Math.min(STILL_OPEN_POLL_MS, deadline - Date.now());
    if (done.size === subjects.length || wait <= 0) break;
    await (ask.settled ? sleep(wait) : Promise.race([sleep(wait), woken]));
  }
  return done;
}

// The items still open against the delivery the ledger's ask names; empty when none is judged so,
// or when the ask never started (no route, no items) within DECIDE_TIMEOUT_MS.
export async function stillOpenWithin(
  asked: Promise<LedgerAsk | null>,
  at: LedgerAt,
): Promise<StillOpenItem[]> {
  const deadline = Date.now() + decideTimeoutMs();
  let ask: LedgerAsk | null;
  try {
    ask = await bounded(asked, deadline - Date.now());
  } catch (error) {
    noteFailure(error, 'gate_ledger.still_open.ask_unsettled');
    return [];
  }
  if (ask === null) return [];
  const { plan } = ask;
  const rows = await completedRows(at, plan, deadline, ask.answered);
  return plan.items.flatMap((item, i) => {
    const row = rows.get(i);
    const open = row === undefined ? null : judged(item, row);
    return open === null ? [] : [open];
  });
}
