import type { ReadinessOutcome } from '../platform/core/domain/system-status.js';
import type { IReadinessCheck } from '../platform/core/ports/ReadinessCheck.port.js';
import type {
  TicketTriageFailure,
  TicketTriageFailures,
} from '../product/core/ports/TicketTriageFailures.port.js';
import { isSetupFault } from '../product/core/tickets/triage-failures.js';

const NAMED = 10;

function named(failures: readonly TicketTriageFailure[]): string {
  const shown = failures
    .slice(0, NAMED)
    .map((failure) => `ticket ${failure.ticketId} (${failure.lastFailure})`)
    .join(', ');
  const more = failures.length > NAMED ? ` and ${String(failures.length - NAMED)} more` : '';
  return `${shown}${more}`;
}

export class TicketTriageFailuresCheck implements IReadinessCheck {
  readonly id = 'product.ticket_triage';
  readonly title = 'Ticket triage reads its code and has not given up on a ticket';
  readonly blocking = false;

  constructor(private readonly failures: Pick<TicketTriageFailures, 'all'>) {}

  async run(): Promise<ReadinessOutcome> {
    const failures = await this.failures.all();
    const held = failures.filter(
      (failure) => failure.givenUpAt === null && isSetupFault(failure.lastFailure),
    );
    const given = failures.filter((failure) => failure.givenUpAt !== null);
    if (held.length === 0 && given.length === 0) return { passed: true };
    const parts = [
      ...(held.length === 0
        ? []
        : [
            `Triage holds ${String(held.length)} ticket(s) because a mapped repository's code cannot be read: ${named(held)}. Fix the repository's clone or target branch; every pass tries again and nothing is written until it reads.`,
          ]),
      ...(given.length === 0
        ? []
        : [
            `Triage gave up on ${String(given.length)} ticket(s): ${named(given)}. ticket_board_show lists them; set a ticket back to Not Started or run it with ticket_board_preview and ticket_board_run.`,
          ]),
    ];
    return { passed: false, detail: parts.join(' ') };
  }
}
