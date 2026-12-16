// `record_decision` takes several decisions in one call (pipeline-efficiency
// #17b). CR-3's intake spent 10 calls in 5 requests recording decisions one at
// a time. The single form every run before it used still works.

import type { RecordDecisionInput, SessionEventBody } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { AssessmentSessionState } from '../../../src/change-requests/core/intake/assessment/state.js';
import { buildAssessmentDialogueTools } from '../../../src/change-requests/core/intake/assessment/tools.js';

function decision(id: string, over: Partial<RecordDecisionInput> = {}): RecordDecisionInput {
  return {
    id,
    decision: `What ${id} settles`,
    chosen: 'the root README',
    reason: 'only one exists',
    source: 'code',
    ...over,
  };
}

function harness(): {
  state: AssessmentSessionState;
  tool: SessionToolDefinition;
  ctx: SessionToolContext;
  emitted: SessionEventBody[];
  writes: () => number;
} {
  const state = new AssessmentSessionState();
  let writes = 0;
  const [, tool] = buildAssessmentDialogueTools(state, () => {
    writes += 1;
    return Promise.resolve();
  });
  if (tool?.name !== 'record_decision') throw new Error('record_decision missing');
  const emitted: SessionEventBody[] = [];
  const ctx = {
    callId: 'call-1',
    emitEvent: (event: SessionEventBody) => {
      emitted.push(event);
    },
  } as unknown as SessionToolContext;
  return { state, tool, ctx, emitted, writes: () => writes };
}

describe('record_decision — one call, many decisions', () => {
  it('records a batch in one call: one durable write, one event per decision', async () => {
    const { state, tool, ctx, emitted, writes } = harness();

    const result = await tool.handler(
      { decisions: [decision('d1'), decision('d2', { source: 'default' })] },
      ctx,
    );

    expect(result).toEqual({ recorded: true, ids: ['d1', 'd2'], total: 2 });
    expect(state.decisions().map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(writes()).toBe(1);
    expect(emitted.map((e) => ('refId' in e ? e.refId : undefined))).toEqual(['d1', 'd2']);
    expect(emitted.every((e) => e.kind === 'decision.recorded')).toBe(true);
  });

  it('still takes one decision as its own fields', async () => {
    const { state, tool, ctx, emitted } = harness();

    const result = await tool.handler({ ...decision('d1') }, ctx);

    expect(result).toEqual({ recorded: true, total: 1 });
    expect(state.decisions().map((d) => d.id)).toEqual(['d1']);
    expect(emitted).toHaveLength(1);
  });

  it('marks every question a batch answers as answered', async () => {
    const { state, tool, ctx } = harness();
    state.recordAsked({
      id: 'q1',
      question: 'Which README?',
      location: 'README.md',
      suggested: 'root',
    });
    state.recordAsked({ id: 'q2', question: 'Which branch?', location: 'main', suggested: 'main' });

    await tool.handler(
      {
        decisions: [
          decision('d1', { source: 'owner', questionId: 'q1' }),
          decision('d2', { source: 'owner', questionId: 'q2' }),
        ],
      },
      ctx,
    );

    expect(state.hasAnsweredQuestion('q1')).toBe(true);
    expect(state.hasAnsweredQuestion('q2')).toBe(true);
  });

  it('refuses a call that mixes the two forms, naming the stray fields', async () => {
    const { state, tool, ctx, writes } = harness();

    await expect(
      tool.handler({ decisions: [decision('d1')], id: 'd2', chosen: 'x' }, ctx),
    ).rejects.toThrow(/not both — id, chosen sit beside decisions/);
    expect(state.decisions()).toEqual([]);
    expect(writes()).toBe(0);
  });

  it('refuses a batch with an invalid entry and records none of it', async () => {
    const { state, tool, ctx, writes } = harness();

    await expect(
      tool.handler({ decisions: [decision('d1'), { id: 'd2', decision: 'half' }] }, ctx),
    ).rejects.toThrow(/record_decision input invalid/);
    expect(state.decisions()).toEqual([]);
    expect(writes()).toBe(0);
  });

  it('refuses a single form missing a field, and says both forms exist', async () => {
    const { tool, ctx } = harness();
    await expect(tool.handler({ id: 'd1', decision: 'half' }, ctx)).rejects.toThrow(
      /decisions: \[\.\.\.\]/,
    );
  });

  // The host validates a call against the registered shape before the
  // handler runs, so both forms have to get through it.
  it('registers a shape both forms pass', () => {
    const { tool } = harness();
    const registered = z.object(tool.inputSchema);
    expect(registered.safeParse({ decisions: [decision('d1'), decision('d2')] }).success).toBe(
      true,
    );
    expect(registered.safeParse(decision('d1')).success).toBe(true);
    const doc = z.toJSONSchema(registered, { io: 'input' }) as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    expect(Object.keys(doc.properties)).toContain('decisions');
    expect(Object.keys(doc.properties)).toContain('source');
    expect(doc.required ?? []).toEqual([]);
  });
});
