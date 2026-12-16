// `tickets.waited@1` (rogo-admin `open_ticket`, as a fact about a finished run): a ticket waited on
// a person longer than THRESHOLD — until it was resolved, or until the record's moment if it
// never was.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, ticketFacts, ticketWaitMs } from './reads.js';

// A constant of this version: changing it is `tickets.waited@2`.
const THRESHOLD_MS = 24 * 3_600_000;

export const ticketsWaited: AuditCheck = {
  id: 'tickets.waited@1',
  title: 'No ticket waited on a person longer than 24 hours',
  severity: 'advisory',
  run(view) {
    let tickets = 0;
    const findings: FindingDraft[] = [];
    for (const attempt of view.attempts) {
      for (const ticket of attempt.tickets.map((t) => ticketFacts(t))) {
        tickets += 1;
        const waited = ticketWaitMs(ticket, view.asOf);
        if (waited === null || waited <= THRESHOLD_MS) continue;
        const hours = Math.round(waited / 3_600_000);
        const open = ticket.resolvedAt === null ? ', never resolved' : '';
        findings.push(
          findingOf('advisory', {
            category: 'ticket_waited',
            target: 'rogo_code',
            title: `A ${ticket.kind ?? 'person'} ticket on ${attempt.activityType} waited ${String(hours)} hours${open}`,
            step: ticket.activityType ?? attempt.activityType,
            key: ticket.kind ?? 'ticket',
            evidence: [
              attemptEvidence(attempt, `ticket ${ticket.id ?? '?'} waited ${String(waited)} ms`),
            ],
          }),
        );
      }
    }
    return resultOf(tickets > 0, findings, { thresholdMs: THRESHOLD_MS });
  },
};
