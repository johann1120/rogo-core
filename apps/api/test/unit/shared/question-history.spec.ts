import { expect, it, vi } from 'vitest';
import { getLogger } from '../../../src/logger.js';
import { historyEvent, withHistory } from '../../../src/shared/core/domain/question-history.js';

it('keeps the last started read in the correct overlapping sweep and parallel session', async () => {
  const info = vi.spyOn(getLogger(), 'info').mockReturnValue();
  try {
    const run = (sweepId: string) =>
      withHistory({ sweepId, questionId: 'q' + sweepId, customerId: 'tenant' }, async () => {
        historyEvent({ stage: 'question', operation: 'ask', result: 'started' });
        await Promise.all(
          ['one', 'two'].map((sessionId) =>
            withHistory({ sessionId }, async () => {
              const details = {
                stage: 'tool',
                operation: 'read',
                callId: sessionId + '-read',
                source: 'never logged',
              };
              historyEvent({ ...details, result: 'started' });
              await Promise.resolve();
              if (sweepId === 'a' || sessionId === 'one')
                historyEvent({ ...details, result: 'ok', bytes: 500 });
            }),
          ),
        );
        if (sweepId === 'a') historyEvent({ stage: 'question', operation: 'ask', result: 'ok' });
      });
    await Promise.all([run('a'), run('b')]);
    const rows = info.mock.calls.map(
      ([record]) => (record as { history: { sweepId: string; sequence: number } }).history,
    );
    expect(JSON.stringify(rows)).not.toContain('never logged');
    const bySweep = (id: string) => rows.filter((row) => row.sweepId === id);
    expect(bySweep('a').map((row) => row.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(bySweep('a').at(-1)).toMatchObject({ result: 'ok', questionId: 'qa' });
    expect(bySweep('b')).toMatchObject([
      { sequence: 1, stage: 'question' },
      { sequence: 2, sessionId: 'one', result: 'started' },
      { sequence: 3, sessionId: 'two', callId: 'two-read', result: 'started', questionId: 'qb' },
      { sequence: 4, sessionId: 'one', result: 'ok' },
    ]);
  } finally {
    info.mockRestore();
  }
});
