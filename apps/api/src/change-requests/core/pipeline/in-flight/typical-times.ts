// How long each activity type typically takes, for "slow"
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "Typical step
// times"). A step's time against its own history, not a fixed number: the 85th
// percentile of its records that finished in the last 30 days, with at least
// 20 of them. Without enough history nothing is said.
//
// Held in memory and refreshed hourly in the api; a restart reads it once on
// start. The worker keeps an empty one: nothing it reads asks for "slow".

import { getLogger } from '../../../../logger.js';

import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import type { PipelineFactsReader } from './facts.js';

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const PERCENTILE = 0.85;
const MIN_RUNS = 20;
const REFRESH_MS = 60 * 60 * 1000;

export class TypicalTimes {
  private current: Record<string, number> = {};

  constructor(
    private readonly reader: Pick<PipelineFactsReader, 'typicalDurations'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async refresh(): Promise<void> {
    const durations = await this.reader.typicalDurations({
      since: new Date(this.now().getTime() - WINDOW_MS),
      percentile: PERCENTILE,
      minRuns: MIN_RUNS,
    });
    this.current = Object.fromEntries(
      [...durations].flatMap(([type, ms]) => (ms >= 1 ? [[type, Math.round(ms)]] : [])),
    );
  }

  // Per activity type, its typical time in ms.
  get(): Record<string, number> {
    return this.current;
  }
}

// Once now, then hourly, in the shape of the functional area refresh. A
// failed read keeps the last one.
export function startTypicalTimesRefresh(
  times: TypicalTimes,
  intervalMs: number = REFRESH_MS,
): () => void {
  const sweep = startSweep({
    name: 'typical_times',
    intervalMs,
    initial: true,
    overlap: 'allow',
    shutdown: 'drain',
    work: () =>
      times.refresh().catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'in_flight.typical_times.refresh_failed');
      }),
  });
  getLogger().info({ intervalMs }, 'in_flight.typical_times.refresh_started');
  return () => {
    sweep.stop();
  };
}
