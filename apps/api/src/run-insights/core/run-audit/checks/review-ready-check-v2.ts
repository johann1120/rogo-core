// `review.ready_check@2` (`audit@6`, in-session-doer-validation 10.4): never fails. `@1`'s rows —
// every item a run's "ready for review?" turn answered, against later disputes — split by which
// of the doer's in-session checks caught the item, in the order they run in the session:
//
//   gate         a refused submit named the obligation: the obligation ids on its gate findings
//                (`submitRejections[].obligationIds`, 1.6). A record written before refusals
//                carried them leaves a gate catch UNKNOWN (`caughtByGate: null`) — never guessed:
//                a `gate` refusal without the field makes every obligation of that run unknown to
//                the gate but those another refusal named. A `schema` refusal names no obligation
//   ready_check  the ready-for-review turn answered it `changed`
//   judge        the independent judge's `contradicts` or `unsupported` was told to the doer, in
//                any round (`validationRecord`; the delivered summary on a record without it). A
//                call a bound dropped is kept apart (`judgeDropped`): the doer never heard it. A
//                call a revise carried from its base (`carriedFrom`, obligation-list-review-and-
//                scoped-revision 3.3) was the base run's catch, never this run's
//
// One row per run × item any of the three caught or the ready turn answered: the ready turn's
// items in its order (obligations, threads `T<n>`, anything else), then the obligations only the
// gate or the judge caught. The gate and the judge read obligations only: on a thread or another
// ref their flags are null. `caughtBy` is the first that caught it — `gate`, `ready_check`,
// `judge` — `none` when none did, `unknown` for an obligation whose gate catches are unknown (the
// gate runs first, so which caught it first cannot be said; the later checks' flags still can). `disputedLater` and `disputedBy` are `@1`'s: a later
// reviewer of the same scope disputed the item anyway. The metrics say what each check caught,
// how much of it held, what none caught and a reviewer did, and how many runs left the gate's
// catches unknown. `@1` stays registered for the sets before `audit@6`, unchanged.

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import { type AuditCheck, resultOf } from './audit-check.js';
import { type ActivityRun, activityRuns, rowsOf, textOf } from './reads.js';
import {
  disputedBy,
  isReviewer,
  kindOf,
  laterRuns,
  type RefKind,
  readyCheckOf,
} from './review-ready-check.js';
import { isCarried, judgeRecordOf, judgeSummaryOf, wasTold } from './validation-reads.js';

export type Catcher = 'gate' | 'ready_check' | 'judge' | 'none' | 'unknown';

interface GateCatches {
  ids: Set<string>;
  // Every gate refusal of the run carried its obligation ids.
  known: boolean;
}

function stringsIn(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : null;
}

/** The obligations the run's refused submits named, and whether every gate refusal named its. */
export function gateCatchesOf(attempt: AttemptView): GateCatches {
  const ids = new Set<string>();
  let known = true;
  for (const rejection of rowsOf(attempt.submitRejections)) {
    const named = stringsIn(new Map(Object.entries(rejection)).get('obligationIds'));
    if (named !== null) {
      for (const id of named) ids.add(id);
    } else if (textOf(rejection, 'kind') !== 'schema') {
      known = false;
    }
  }
  return { ids, known };
}

interface JudgeCatches {
  told: Set<string>;
  dropped: Set<string>;
}

function judgeCatchesOf(attempt: AttemptView): JudgeCatches {
  const record = judgeRecordOf(attempt);
  // The record's results are the run's own; the summary's carried calls are left out the same way.
  const results =
    record?.results ??
    [...(judgeSummaryOf(attempt)?.answers.values() ?? [])].filter((entry) => !isCarried(entry));
  const told = new Set<string>();
  const dropped = new Set<string>();
  for (const entry of results) {
    if (wasTold(entry)) told.add(entry.obligationId);
    else if (entry.result === 'dropped') dropped.add(entry.obligationId);
  }
  return { told, dropped };
}

interface Item {
  ref: string;
  kind: RefKind;
  // The ready turn's answer; null when it did not ask about the item.
  outcome: string | null;
}

// The ready turn's items in order, then each obligation only the gate or the judge caught.
function itemsOf(run: ActivityRun, gate: GateCatches, judge: JudgeCatches): Item[] {
  const items: Item[] = readyCheckOf(run.last).map((item) => ({ ...item }));
  const seen = new Set(items.map((item) => item.ref));
  for (const ref of [...gate.ids, ...judge.told, ...judge.dropped]) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    items.push({ ref, kind: kindOf(ref), outcome: null });
  }
  return items;
}

function gateFlag(item: Item, gate: GateCatches): boolean | null {
  if (item.kind !== 'obligation') return null;
  if (gate.ids.has(item.ref)) return true;
  return gate.known ? false : null;
}

function firstCatcher(
  item: Item,
  byGate: boolean | null,
  byReadyCheck: boolean,
  byJudge: boolean,
): Catcher {
  if (byGate === true) return 'gate';
  if (byGate === null && item.kind === 'obligation') return 'unknown';
  if (byReadyCheck) return 'ready_check';
  if (byJudge) return 'judge';
  return 'none';
}

function rowsOfRun(run: ActivityRun, runs: readonly ActivityRun[]): CheckRow[] {
  const gate = gateCatchesOf(run.last);
  const judge = judgeCatchesOf(run.last);
  const items = itemsOf(run, gate, judge);
  if (items.length === 0) return [];
  const later = laterRuns(run, runs);
  const role = isReviewer(run.last) ? 'reviewer' : 'doer';
  return items.map((item): CheckRow => {
    const obligation = item.kind === 'obligation';
    const byGate = gateFlag(item, gate);
    const byReadyCheck = item.outcome === 'changed';
    const byJudge = obligation && judge.told.has(item.ref);
    const comparable = item.kind !== 'other';
    const by = comparable ? disputedBy(item, run, later) : null;
    return {
      attemptId: run.last.key,
      activityType: run.activityType,
      role,
      ref: item.ref,
      kind: item.kind,
      outcome: item.outcome,
      caughtByGate: byGate,
      caughtByReadyCheck: byReadyCheck,
      caughtByJudge: obligation ? byJudge : null,
      judgeDropped: obligation ? judge.dropped.has(item.ref) : null,
      caughtBy: firstCatcher(item, byGate, byReadyCheck, byJudge),
      disputedLater: comparable ? by !== null : null,
      disputedBy: by,
    };
  });
}

export const reviewReadyCheckV2: AuditCheck = {
  id: 'review.ready_check@2',
  title: "What each run's gate, ready-for-review turn and judge caught, against later disputes",
  severity: 'advisory',
  run(view: RecordView) {
    const runs = activityRuns(view);
    const rows: CheckRow[] = [];
    let withRows = 0;
    let gateUnknownRuns = 0;
    for (const run of runs) {
      if (!gateCatchesOf(run.last).known) gateUnknownRuns += 1;
      const own = rowsOfRun(run, runs);
      if (own.length === 0) continue;
      withRows += 1;
      rows.push(...own);
    }
    const count = (match: (row: CheckRow) => boolean): number =>
      rows.filter((row) => match(row)).length;
    const caught = (row: CheckRow): boolean =>
      row['caughtByGate'] === true ||
      row['caughtByReadyCheck'] === true ||
      row['caughtByJudge'] === true;
    const result = resultOf(rows.length > 0 || gateUnknownRuns > 0, [], {
      runs: withRows,
      items: rows.length,
      confirmed: count((row) => row['outcome'] === 'confirmed'),
      changed: count((row) => row['outcome'] === 'changed'),
      gate: count((row) => row['caughtByGate'] === true),
      readyCheck: count((row) => row['caughtByReadyCheck'] === true),
      judge: count((row) => row['caughtByJudge'] === true),
      judgeDropped: count((row) => row['judgeDropped'] === true),
      firstGate: count((row) => row['caughtBy'] === 'gate'),
      firstReadyCheck: count((row) => row['caughtBy'] === 'ready_check'),
      firstJudge: count((row) => row['caughtBy'] === 'judge'),
      none: count((row) => row['caughtBy'] === 'none'),
      unknown: count((row) => row['caughtBy'] === 'unknown'),
      gateUnknownItems: count(
        (row) => row['kind'] === 'obligation' && row['caughtByGate'] === null,
      ),
      gateUnknownRuns,
      caughtHeld: count((row) => caught(row) && row['disputedLater'] === false),
      caughtDisputedLater: count((row) => caught(row) && row['disputedLater'] === true),
      missedDisputedLater: count(
        (row) => row['caughtBy'] === 'none' && row['disputedLater'] === true,
      ),
      changedDisputedLater: count(
        (row) => row['outcome'] === 'changed' && row['disputedLater'] === true,
      ),
      changedHeld: count((row) => row['outcome'] === 'changed' && row['disputedLater'] === false),
      confirmedDisputedLater: count(
        (row) => row['outcome'] === 'confirmed' && row['disputedLater'] === true,
      ),
    });
    return { ...result, rows };
  },
};
