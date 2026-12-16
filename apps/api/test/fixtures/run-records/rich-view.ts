// One run that touches every audit check (_plans/cr-retro/run-audit-service.md, phase 2): a
// solution architect that claimed its documents, a design review that attested one, a developer
// that failed and was retried on the same record, tickets, sessions on a subscription and on a
// billed route, gate events, a redo and gaps. The row checks' expectations and the determinism
// test read it.

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import {
  attemptOf,
  attestationOf,
  claimOf,
  deliveryOf,
  eventOf,
  sessionOf,
  ticketOf,
  viewOf,
} from './views.js';

const DELIVERED = deliveryOf([
  ['rule.a', 'blocking'],
  ['std.b', 'advisory'],
]);

export function richView(): RecordView {
  return viewOf({
    attempts: [
      attemptOf(
        {
          activityType: 'solution_architect',
          activityRecordId: 'sa-rec',
          documentsDelivered: DELIVERED,
          outputData: {
            documentConformance: [claimOf('rule.a'), claimOf('std.b', 'not_checked', 'advisory')],
          },
          timing: { contextMs: 1000, agentLoopMs: 500_000, deliverMs: 2000 },
          trigger: { trigger: 'first', stepId: 'default-cr-2', cycle: 1 },
          submitAttempts: 1,
          submitRejections: [],
          sessions: [sessionOf({ id: 'session-sa' })],
          tickets: [ticketOf()],
        },
        0,
        40,
      ),
      attemptOf(
        {
          activityType: 'design_review',
          activityRecordId: 'dr-rec',
          documentsDelivered: DELIVERED,
          outputData: {
            documentConformance: [],
            upstreamConformance: [attestationOf('solution_architect', 'rule.a')],
          },
          submitAttempts: 4,
          submitRejections: [
            { kind: 'schema', issues: [{ path: 'verdict', code: 'invalid_type' }] },
            { kind: 'schema', issues: [] },
            { kind: 'schema', issues: [] },
          ],
          sessions: [
            sessionOf({
              id: 'session-dr',
              provider: 'openrouter',
              model: 'gpt-x',
              harness: 'dsh',
              apiCostUsd: null,
              tokensInput: 500,
              tokensOutput: 100,
              startedAt: '2026-10-05T10:41:00.000Z',
              endedAt: '2026-10-05T10:45:00.000Z',
            }),
          ],
          modelRequests: [{ agentSessionId: 'session-dr', tokensCachedInput: 300 }],
        },
        41,
        5,
      ),
      attemptOf(
        {
          activityType: 'developer',
          activityRecordId: 'dev-rec',
          status: 'failed',
          errorMessage: 'the vendor failed',
          documentsDelivered: DELIVERED,
          trigger: { trigger: 'first' },
          sessions: [
            sessionOf({
              id: 'session-dev-1',
              harness: 'codex',
              model: 'gpt-5',
              apiCostUsd: null,
              metadata: {
                subscription: { harness: 'codex', model: 'gpt-5', link: 0, skipped: [] },
              },
            }),
          ],
        },
        50,
        5,
      ),
      attemptOf(
        {
          activityType: 'developer',
          activityRecordId: 'dev-rec',
          attemptNumber: 2,
          documentsDelivered: DELIVERED,
          trigger: { trigger: 'first' },
          sessions: [
            sessionOf({
              id: 'session-dev-2',
              harness: 'grok',
              model: 'grok-5',
              apiCostUsd: null,
              metadata: {
                subscription: {
                  harness: 'grok',
                  model: 'grok-5',
                  link: 1,
                  skipped: [],
                  failedOverFrom: {
                    link: 0,
                    harness: 'codex',
                    model: 'gpt-5',
                    errorClass: 'vendor_failed',
                  },
                },
              },
            }),
          ],
        },
        56,
        50,
      ),
    ],
    events: [
      eventOf('cr.gate.cycle.iterated', { producer: 'solution_architect', cycle: 1 }),
      eventOf('cr.gate.lens_skipped', {
        producer: 'solution_architect',
        cycle: 1,
        skipped: [{ activityType: 'design_review_cost', reason: 'no new paid service' }],
      }),
    ],
    redos: [{ number: 1, label: 'The implementation', requestedBy: 'auth0|ada' }],
    gaps: [
      { role: 'logs', kind: 'logs', reason: 'past_retention', expected: true },
      { role: 'code/dev-rec#2', kind: 'code', reason: 'unbundled', expected: false },
    ],
  });
}
