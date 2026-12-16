import type { StationId } from '@rogo/api-schemas';

export type ChangeEnding = 'open' | 'completed' | 'cancelled' | 'failed';
export type FinishedOutcome = 'done' | 'skipped' | 'failed';

export interface FinishedActivity {
  station: StationId;
  activityType: string;
  phaseNumber: number | null;
  outcome: FinishedOutcome;
  rounds: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export type RunningActivity = Omit<FinishedActivity, 'outcome' | 'finishedAt'>;

export interface ChangeHistory {
  startedAt: string | null;
  running: RunningActivity | null;
  ending: ChangeEnding;
  activities: FinishedActivity[];
}

export interface FinishedActivities {
  of(changeRequestIds: readonly string[]): Promise<Map<string, ChangeHistory>>;
}

let implementation: FinishedActivities | undefined;

export function registerFinishedActivities(port: FinishedActivities): void {
  implementation = port;
}

export function getFinishedActivities(): FinishedActivities {
  if (!implementation) throw new Error('FinishedActivities not wired');
  return implementation;
}

export function resetFinishedActivities(): void {
  implementation = undefined;
}
