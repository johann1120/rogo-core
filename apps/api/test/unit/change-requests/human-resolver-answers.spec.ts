// The answer wait (_plans/mvp-rework/05-asking-the-person.md, "Workflow edits"): `awaitAnswer`
// asks its marker, blocks as a verdict wait does, wakes on ITS ask's answer — buffered by ask
// identity, so an answer that arrived before the wait registered counts, and a stale one for
// another ask of the step key does not — consumes it and drops the step key's others; a redo
// throws out of it. `wf.condition` is stood in for: it resolves when its predicate holds now, and
// otherwise fails the spec (a real workflow would wait).

import { describe, expect, it, vi } from 'vitest';

vi.mock('@temporalio/workflow', () => ({
  condition: (predicate: () => boolean) =>
    predicate() ? Promise.resolve() : Promise.reject(new Error('would wait')),
  ApplicationFailure: class extends Error {
    constructor(
      message: string,
      readonly type: string,
    ) {
      super(message);
    }
  },
}));

const { buildHumanResolver, STEP_ASKS_PERSON_PATCH } = await import(
  '../../../src/change-requests/infrastructure/temporal/workflows/human-resolver.js'
);
const { RedoRequested } = await import(
  '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js'
);

const KEY = 'design--solution_architect/cycle-1';

function resolver(over: { patched?: boolean; redo?: boolean } = {}) {
  const answers = new Map<string, { stepKey: string; askId: string }>();
  const blocked: string[] = [];
  const patches: string[] = [];
  const human = buildHumanResolver({
    verdicts: new Map(),
    answers,
    patched: (id) => {
      patches.push(id);
      return over.patched ?? true;
    },
    phaseId: () => null,
    redoPending: () => over.redo ?? false,
    takeSessionCap: () => null,
    enterBlocked: () => {
      blocked.push('enter');
      return Promise.resolve();
    },
    exitBlocked: () => {
      blocked.push('exit');
      return Promise.resolve();
    },
    onResolved: () => Promise.resolve(),
  });
  return { human, answers, blocked, patches };
}

describe('awaitAnswer', () => {
  it('asks its marker, blocks, and consumes the answer to its own ask', async () => {
    const r = resolver();
    r.answers.set(`${KEY}/ask-1`, { stepKey: KEY, askId: 'ask-1' });
    await r.human.awaitAnswer?.(KEY, 'ask-1');
    expect(r.patches).toEqual([STEP_ASKS_PERSON_PATCH]);
    expect(r.blocked).toEqual(['enter', 'exit']);
    expect(r.answers.size).toBe(0);
  });

  it('a valid answer and a stale one, both before the wait: the valid one answers, the stale is dropped', async () => {
    const r = resolver();
    r.answers.set(`${KEY}/ask-2`, { stepKey: KEY, askId: 'ask-2' });
    r.answers.set(`${KEY}/ask-1`, { stepKey: KEY, askId: 'ask-1' });
    r.answers.set('other/cycle-1/ask-9', { stepKey: 'other/cycle-1', askId: 'ask-9' });
    await r.human.awaitAnswer?.(KEY, 'ask-2');
    // The step key's others go with it; another step's answer stays.
    expect([...r.answers.keys()]).toEqual(['other/cycle-1/ask-9']);
  });

  it('a stale answer alone does not answer this ask', async () => {
    const r = resolver();
    r.answers.set(`${KEY}/ask-1`, { stepKey: KEY, askId: 'ask-1' });
    await expect(r.human.awaitAnswer?.(KEY, 'ask-2')).rejects.toThrow('would wait');
  });

  it('a redo throws RedoRequested out of the wait', async () => {
    const r = resolver({ redo: true });
    await expect(r.human.awaitAnswer?.(KEY, 'ask-1')).rejects.toBeInstanceOf(RedoRequested);
    expect(r.blocked).toEqual(['enter', 'exit']);
  });

  it('without its marker it fails non-retryably, before blocking', async () => {
    const r = resolver({ patched: false });
    await expect(r.human.awaitAnswer?.(KEY, 'ask-1')).rejects.toThrow(/without its marker/);
    expect(r.blocked).toEqual([]);
  });
});
