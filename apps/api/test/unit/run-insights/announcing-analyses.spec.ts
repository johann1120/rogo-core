// `run_analysis.answered` (_plans/cr-retro/improvement-bot.md, 2.1): the store wrapper announces
// the end of an analysis a System asked, once, and nothing for any other asker or a second end.

import { randomUUID } from 'node:crypto';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { announcingSystemAnswers } from '../../../src/run-insights/core/run-analysis/announcing-analyses.js';
import type { Asker } from '../../../src/run-insights/core/run-analysis/domain/asker.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';

const logger = pino({ level: 'silent' });
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';

function setup(publish?: (event: WorkflowEvent) => Promise<void>) {
  const published: WorkflowEvent[] = [];
  const store = announcingSystemAnswers(
    new InMemoryAnalysisStore(),
    {
      publish:
        publish ??
        ((event) => {
          published.push(event);
          return Promise.resolve();
        }),
    },
    logger,
  );
  const ask = (asker: Asker, changeRequestId: string | null = randomUUID()) =>
    store.create({
      id: randomUUID(),
      asker,
      customerId: CUSTOMER,
      changeRequestId,
      conversationId: null,
      scopeRequest: { recordIds: [randomUUID()] },
      recordIds: [],
      analyst: 'model',
      checks: null,
      kind: 'run_question@1',
      question: 'why?',
      state: 'queued',
    });
  return { store, published, ask };
}

const answered = {
  state: 'answered' as const,
  answerText: 'because',
  answer: null,
  evidence: null,
};

describe('announcingSystemAnswers', () => {
  it('announces a System’s analysis once, when it ends', async () => {
    const { store, published, ask } = setup();
    const analysis = await ask({ kind: 'system', systemId: 'sys-1', customerId: CUSTOMER });
    await store.markRunning(analysis.id);
    expect(published).toHaveLength(0);
    expect(await store.end(analysis.id, answered)).toBe(true);
    expect(await store.end(analysis.id, answered)).toBe(false);
    expect(published).toEqual([
      expect.objectContaining({
        type: 'run_analysis.answered',
        changeRequestId: analysis.changeRequestId,
        eventId: `run-analysis:${analysis.id}`,
        data: {
          analysisId: analysis.id,
          systemId: 'sys-1',
          customerId: CUSTOMER,
          state: 'answered',
          kind: 'run_question@1',
        },
      }),
    ]);
  });

  it('announces a failed one too', async () => {
    const { store, published, ask } = setup();
    const analysis = await ask({ kind: 'system', systemId: 'sys-1', customerId: CUSTOMER });
    await store.end(analysis.id, { state: 'failed', error: 'no slot' });
    expect(published.map((e) => (e.data as { state: string }).state)).toEqual(['failed']);
  });

  it('announces nothing for a person, a service or an analysis of no change request', async () => {
    const { store, published, ask } = setup();
    for (const asked of [
      await ask({ kind: 'person', sub: 'auth0|p', customerId: CUSTOMER }),
      await ask({ kind: 'service', name: 'run-audit' }),
      await ask({ kind: 'system', systemId: 'sys-1', customerId: CUSTOMER }, null),
    ]) {
      await store.end(asked.id, answered);
    }
    expect(published).toHaveLength(0);
  });

  it('a failed publish never fails the end', async () => {
    const { store, ask } = setup(() => Promise.reject(new Error('redis down')));
    const analysis = await ask({ kind: 'system', systemId: 'sys-1', customerId: CUSTOMER });
    await expect(store.end(analysis.id, answered)).resolves.toBe(true);
    expect((await store.get(analysis.id))?.state).toBe('answered');
  });
});
