// A hosted session's events folded into captured turns
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b): one turn
// per prompt, closed by `idle`; its text and tool calls with their outcomes;
// the session's usage on the last turn only.

import { describe, expect, it } from 'vitest';

import { SessionTurnFold } from '../../../src/agent-execution/infrastructure/agents/sessions/session-turns.js';
import { sessionEvent } from '../../_helpers/session-events.js';

const NOW = '2026-09-27T12:00:00.000Z';

describe('SessionTurnFold', () => {
  it('folds each prompt into one turn, closed by idle, with the session usage on the last', () => {
    const fold = new SessionTurnFold(() => NOW);
    fold.observe(sessionEvent.started('prov-1'));
    fold.observe(sessionEvent.status('thinking'));
    fold.observe(sessionEvent.delta('Rea', 'a1'));
    fold.observe(sessionEvent.text('Reading the code.', 'a1'));
    fold.observe({
      kind: 'tool.started',
      actor: 'agent',
      refId: 'tu-1',
      toolName: 'Read',
      category: 'read',
      label: 'read src/a.ts',
      input: { file_path: 'src/a.ts' },
    });
    fold.observe({
      kind: 'tool.ended',
      actor: 'agent',
      refId: 'tu-1',
      outcome: 'ok',
      summary: '40 lines',
    });
    fold.observe({
      kind: 'tool.started',
      actor: 'agent',
      refId: 'tu-2',
      toolName: 'mcp__rogo_intake__update_proposal',
      category: 'exec',
      label: 'update the proposal',
    });
    fold.observe({ kind: 'tool.ended', actor: 'agent', refId: 'tu-2', outcome: 'error' });
    fold.observe(sessionEvent.status('idle'));
    fold.observe({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'session',
      inputTokens: 1200,
      outputTokens: 300,
      costUsd: 0.02,
    });
    fold.observe(sessionEvent.text('One question.', 'a2'));
    fold.observe(sessionEvent.status('idle'));
    fold.observe({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'session',
      inputTokens: 2000,
      outputTokens: 450,
      costUsd: 0.03,
    });

    const turns = fold.turns();

    expect(turns).toHaveLength(2);
    expect(turns[0]).toEqual({
      index: 1,
      text: 'Reading the code.',
      textBytes: 17,
      toolCalls: [
        {
          toolUseId: 'tu-1',
          name: 'Read',
          input: { file_path: 'src/a.ts' },
          resultSummary: '40 lines',
          isError: false,
        },
        { toolUseId: 'tu-2', name: 'mcp__rogo_intake__update_proposal', input: {}, isError: true },
      ],
      startedAt: NOW,
      endedAt: NOW,
    });
    expect(turns[0]?.usage).toBeUndefined();
    expect(turns[1]).toMatchObject({
      index: 2,
      text: 'One question.',
      usage: { inputTokens: 2000, outputTokens: 450, totalTokens: 2450 },
    });
    expect(fold.spent()).toEqual({
      usage: { inputTokens: 2000, outputTokens: 450, totalTokens: 2450 },
      costUsd: 0.03,
    });
  });

  it('keeps a turn still open when the session is parked mid-prompt', () => {
    const fold = new SessionTurnFold(() => NOW);
    fold.observe(sessionEvent.text('Half way.', 'a1'));

    expect(fold.turns()).toMatchObject([{ index: 1, text: 'Half way.' }]);
    expect(fold.spent()).toBeUndefined();
  });

  it('records nothing for a session that did no work', () => {
    const fold = new SessionTurnFold(() => NOW);
    fold.observe(sessionEvent.started('prov-1'));
    fold.observe(sessionEvent.status('idle'));

    expect(fold.turns()).toEqual([]);
  });
});
