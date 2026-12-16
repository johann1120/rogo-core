// The passed-down brief of one run (design-levels-adoption 8.1): the framework's reading of the
// note_downs that reach a doer (`doer-reviewer/passed-down.ts`) over the declared levels and the
// change request's stored verdicts. Every reviewer that notes down to the doer's level is read at
// its latest accepted verdict (the prior-output reader: a panel member's record never), through the
// registered contracts' adapters. Null when the activity is no level's doer, or no note reached it.
// Whether the doer's parent level ran: where the run's upstream is known by id
// (plan-review-on-the-shared-doer-reviewer-base 3.2), a parent its upstream does not name is a
// parent the table skipped (9.2); otherwise it is read as before — its doer's latest accepted
// output, none on record being a skipped parent. A skipped parent's notes then reach this doer.

import {
  noteDownSourcesOf,
  type PassedDown,
  passedDownOf,
  renderPassedDown,
} from '../doer-reviewer/passed-down.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { getPriorOutputReader, type IPriorOutputReader } from '../ports/PriorOutputReader.port.js';
import { protocolContractLookup } from '../structured-contract/protocol-lookup.js';
import { LEVELS } from './levels.js';

/** The "Passed down from <reviewer>" section for a run of `activityType`; null when none. */
export async function passedDownBriefFor(
  changeRequestId: string,
  activityType: string,
  reader: Pick<IPriorOutputReader, 'latestOutput'> = getPriorOutputReader(),
  upstream?: UpstreamReads,
): Promise<string | null> {
  const sources = noteDownSourcesOf(
    LEVELS,
    activityType,
    await parentSkipped(changeRequestId, activityType, reader, upstream),
  );
  if (sources.length === 0) return null;
  const passed: PassedDown[] = [];
  for (const source of sources) {
    const output = await reader.latestOutput(changeRequestId, source.reviewer);
    const entry = passedDownOf(source, output, protocolContractLookup);
    if (entry !== null) passed.push(entry);
  }
  return renderPassedDown(passed);
}

// Whether the level `activityType` delivers builds on a parent that did not run: it names a level
// for a skipped parent, and the parent is not in the run's upstream — or, for a run told none, the
// parent's doer has no accepted output on record.
async function parentSkipped(
  changeRequestId: string,
  activityType: string,
  reader: Pick<IPriorOutputReader, 'latestOutput'>,
  upstream: UpstreamReads | undefined,
): Promise<boolean> {
  const level = LEVELS.find((entry) => entry.doer === activityType);
  if (level?.parentWhenSkipped === undefined || level.parent === null) return false;
  const parent = LEVELS.find((entry) => entry.id === level.parent);
  if (parent === undefined) return false;
  if (upstream !== undefined) return !upstream.deliveries.has(parent.doer);
  return (await reader.latestOutput(changeRequestId, parent.doer)) === null;
}
