// Target chat's form bridge (02-base-conversation U4) over real BroadcastChannels in one process:
// the form's side and the pop-out's side each open their own channel on the conversation's name,
// as two windows do. Pinned: a `context-request` is answered with the form's state and descriptor
// as they are at that moment; an `apply` reaches the form's own write path; with no form answering
// within the wait the pop-out hears null (the closed-form note); another conversation's form never
// answers; a stopped form answers no more.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { answerFormBridge, requestFormContext, sendFormApply } from './formBridge';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function form(initial: { state: unknown; descriptor?: unknown }) {
  const now = { ...initial };
  const apply = vi.fn();
  stops.push(answerFormBridge('c1', { context: () => now, apply }));
  return { now, apply };
}

describe('formBridge', () => {
  it("answers a context request with the form's state and descriptor now", async () => {
    const held = form({ state: { title: '' }, descriptor: { version: 3 } });
    held.now.state = { title: 'Typed, not saved' };
    await expect(requestFormContext('c1')).resolves.toEqual({
      state: { title: 'Typed, not saved' },
      descriptor: { version: 3 },
    });
  });

  it("an accepted proposal reaches the form's own apply", async () => {
    const held = form({ state: {} });
    const applied = sendFormApply('c1', 'p1', { title: 'Switch the fallback' });
    await vi.waitFor(() => {
      expect(held.apply).toHaveBeenCalledWith({ title: 'Switch the fallback' });
    });
    await applied;
  });

  it('waits for an asynchronous page apply, and propagates an upload refusal', async () => {
    let finish: (() => void) | undefined;
    const apply = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    stops.push(answerFormBridge('async', { context: () => ({ state: {} }), apply }));
    let done = false;
    const accepted = sendFormApply('async', 'p1', { mockup: {} }).then(() => {
      done = true;
    });
    await vi.waitFor(() => {
      expect(apply).toHaveBeenCalledTimes(1);
    });
    expect(done).toBe(false);
    finish?.();
    await accepted;
    stops.push(
      answerFormBridge('refused', {
        context: () => ({ state: {} }),
        apply: () => Promise.reject(new Error('Upload refused')),
      }),
    );
    await expect(sendFormApply('refused', 'p2', {})).rejects.toThrow('Upload refused');
    await expect(sendFormApply('closed', 'p3', {}, 25)).rejects.toThrow('did not finish');
  });

  it('no form within the wait: null', async () => {
    await expect(requestFormContext('c1', 50)).resolves.toBeNull();
  });

  it("another conversation's form does not answer; a stopped one answers no more", async () => {
    stops.push(answerFormBridge('c2', { context: () => ({ state: 'other' }), apply: vi.fn() }));
    await expect(requestFormContext('c1', 50)).resolves.toBeNull();
    const stop = answerFormBridge('c1', { context: () => ({ state: 'mine' }), apply: vi.fn() });
    await expect(requestFormContext('c1', 200)).resolves.toEqual({ state: 'mine' });
    stop();
    await expect(requestFormContext('c1', 50)).resolves.toBeNull();
  });
});
