// The rounds a step's asks sit in (`AskRounds`, ask-person-for.ts), read from run history in one
// read: the current run's placed records give the asking attempt's round and every ask's record's
// round (the store lists the current run's asks only). Undefined where no run history is wired —
// the budget is then the step key's, as before rounds.

import { findRunHistory, type IRunHistory } from '../../ports/RunHistory.port.js';

import type { AskRounds } from './ask-person-for.js';

export async function askRoundsOf(
  changeRequestId: string,
  activityRecordId: string,
  history: Pick<IRunHistory, 'currentRunRecords'> | undefined = findRunHistory(),
): Promise<AskRounds | undefined> {
  if (history === undefined) return undefined;
  const placed = await history.currentRunRecords(changeRequestId);
  const rounds = new Map(placed.map((record) => [record.id, record.roundId]));
  return {
    roundId: rounds.get(activityRecordId) ?? null,
    roundOf: (recordId) => rounds.get(recordId) ?? null,
  };
}
