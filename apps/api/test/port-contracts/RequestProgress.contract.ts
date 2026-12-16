import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  ProgressRequest,
  RequestProgress,
} from '../../src/dispatch/core/ports/RequestProgress.port.js';

export function describeRequestProgress(name: string, setup: () => RequestProgress) {
  describe(`RequestProgress — ${name}`, () => {
    it.each([
      'you',
      'delivery',
    ] as const)('keeps the question for %s consistent across list and workflow', async (question) => {
      const progress = setup();
      const customer = randomUUID();
      const request: ProgressRequest = {
        id: randomUUID(),
        kind: 'request',
        state: 'in_progress',
        title: 'Export',
        changedAt: '2026-12-15T12:00:00.000Z',
        changeRequestIds: [randomUUID()],
        question,
      };
      const row = (await progress.statusOf(customer, [request])).get(request.id);
      expect(row?.waitingOn).toBe(question);
      const workflow = await progress.workflowOf(customer, request);
      expect(workflow.changes).toMatchObject([
        {
          startedAt: null,
          status: { waitingOn: question, label: row?.label, sentence: row?.sentence },
        },
      ]);
      expect(workflow.changes[0]?.stations.map((s) => s.id)).toEqual(
        progress.stations().map((s) => s.id),
      );
    });
  });
}
