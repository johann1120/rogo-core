import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  ProgressRequest,
  RequestProgress,
} from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';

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
      const row = (await progress.statusOf(customer, [request], EVERYONE)).get(request.id);
      expect(row?.waitingOn).toBe(question);
      const workflow = await progress.workflowOf(customer, request, EVERYONE);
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

    it('answers every asked request with its functional areas, empty when none', async () => {
      const progress = setup();
      const request: ProgressRequest = {
        id: randomUUID(),
        kind: 'request',
        state: 'todo',
        title: 'Import',
        changedAt: '2026-12-15T12:00:00.000Z',
        changeRequestIds: [],
      };
      const found = await progress.functionalAreasOf(randomUUID(), [request], EVERYONE);
      expect(found.get(request.id)).toEqual([]);
    });
  });
}
