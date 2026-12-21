import type { ReadinessOutcome } from '../platform/core/domain/system-status.js';
import type { IReadinessCheck } from '../platform/core/ports/ReadinessCheck.port.js';
import type { TicketTriageFailures } from '../product/core/ports/TicketTriageFailures.port.js';

const NAMED = 10;

export class TicketTriageFailuresCheck implements IReadinessCheck {
  readonly id = 'product.ticket_triage';
  readonly title = 'Ticket triage has not given up on a ticket';
  readonly blocking = false;

  constructor(private readonly failures: Pick<TicketTriageFailures, 'givenUp'>) {}

  async run(): Promise<ReadinessOutcome> {
    const given = await this.failures.givenUp();
    if (given.length === 0) return { passed: true };
    const named = given
      .slice(0, NAMED)
      .map((failure) => `ticket ${failure.ticketId} (${failure.lastFailure})`)
      .join(', ');
    const more = given.length > NAMED ? ` and ${String(given.length - NAMED)} more` : '';
    return {
      passed: false,
      detail: `Triage gave up on ${String(given.length)} ticket(s): ${named}${more}. ticket_board_show lists them; set a ticket back to Not Started or run it with ticket_board_preview and ticket_board_run.`,
    };
  }
}
