// Every open intake of a customer, as the Dashboard shows it at Intake
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): change
// request intake's published read, over its store.
//
// - Yours is `asking` or `submitted`: questions to answer, or a proposal or a
//   verdict to act on. The Work Items pane holds the same rule
//   (`paneIntakes.ts`, `waitsForPerson`). The rest are moving.
// - A closed intake is not in flight; `openForCustomer` leaves it out.
// - `since` is when it took this status, from what the store records: the
//   waiting batch's asking for `asking`, the submitted version's for
//   `submitted`. Nothing records when an intake moved to `reading`,
//   `drafting` or `approving`, so those say when its row last changed.

import { type IntakeInFlightStatus, intakeInFlightStatusSchema } from '@rogo/api-schemas';
import { customerVisible } from '../../../shared/core/domain/access-scope.js';

import type { IntakeInFlight, IntakesInFlight } from '../ports/IntakesInFlight.port.js';

import { getIntakeStore } from './ports/IntakeStore.port.js';
import type { Intake, IntakeQuestion, ProposalVersion } from './types.js';

const YOURS: ReadonlySet<IntakeInFlightStatus> = new Set(['asking', 'submitted']);

function inFlightStatusOf(intake: Intake): IntakeInFlightStatus | null {
  const parsed = intakeInFlightStatusSchema.safeParse(intake.status);
  return parsed.success ? parsed.data : null;
}

// The intake's page: `/work-items/RQ-22/intake/1`. The number it last read
// the work item as: a Request made an Epic is still found by RQ-22.
function hrefOf(intake: Intake): string {
  return `/work-items/${encodeURIComponent(intake.workItemRef)}/intake/${String(intake.number)}`;
}

// When the latest of the batch was asked.
function askedAt(batch: readonly IntakeQuestion[]): Date | null {
  const times = batch.map((q) => q.askedAt.getTime());
  return times.length === 0 ? null : new Date(Math.max(...times));
}

// The change requests a submitted proposal proposes: none for a verdict
// that proposes none.
function proposedOf(version: ProposalVersion): number {
  const changeRequests = version.proposal['changeRequests'];
  return Array.isArray(changeRequests) ? changeRequests.length : 0;
}

async function inFlightOf(intake: Intake, status: IntakeInFlightStatus): Promise<IntakeInFlight> {
  const store = getIntakeStore();
  let since = intake.updatedAt;
  let questionsWaiting = 0;
  let proposes: number | null = null;
  if (status === 'asking') {
    const batch = (await store.waitingBatch(intake.id)) ?? [];
    questionsWaiting = batch.filter((q) => q.answer === null).length;
    since = askedAt(batch) ?? since;
  }
  if (status === 'submitted' && intake.submittedVersion !== null) {
    const submitted = await store.proposalAt(intake.id, intake.submittedVersion);
    if (submitted !== null) {
      proposes = proposedOf(submitted);
      since = submitted.createdAt;
    }
  }
  return {
    intakeId: intake.id,
    workItemId: intake.workItemId,
    number: intake.number,
    status,
    state: YOURS.has(status) ? 'yours' : 'moving',
    since: since.toISOString(),
    createdAt: intake.createdAt.toISOString(),
    questionsWaiting,
    proposes,
    href: hrefOf(intake),
  };
}

export class IntakesInFlightService implements IntakesInFlight {
  // In the order they were started.
  async open(customerId: string): Promise<IntakeInFlight[]> {
    const intakes = (await customerVisible(customerId))
      ? await getIntakeStore().openForCustomer(customerId)
      : [];
    return Promise.all(
      intakes.flatMap((intake) => {
        const status = inFlightStatusOf(intake);
        return status === null ? [] : [inFlightOf(intake, status)];
      }),
    );
  }
}
