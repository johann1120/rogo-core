// @vitest-environment jsdom

// The hook every aid runs on: it asks when told (or after a pause in the
// trigger), a new question aborts the one in flight and its late answer is
// dropped, a failure leaves nothing, and dismiss hides it and stops asking.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AidFetcher, type AidOptions, useAid } from './useAid';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

interface Draft {
  readonly title: string;
  readonly description: string;
}

interface Question {
  readonly draft: Draft;
  readonly signal: AbortSignal;
  readonly answer: (suggestions: string[]) => Promise<void>;
  readonly fail: () => Promise<void>;
}

// Settle a question inside `act`, so the state it sets is flushed.
async function settleWith(settle: () => void): Promise<void> {
  await act(async () => {
    settle();
    await Promise.resolve();
  });
}

// A question the test answers or fails when it chooses.
function question(
  draft: Draft,
  signal: AbortSignal,
  resolve: (suggestions: readonly string[]) => void,
  reject: (error: Error) => void,
): Question {
  return {
    draft,
    signal,
    answer: (suggestions) =>
      settleWith(() => {
        resolve(suggestions);
      }),
    fail: () =>
      settleWith(() => {
        reject(new Error('model failed'));
      }),
  };
}

// A fetcher whose every question waits until the test answers it.
function controlledFetcher() {
  const questions: Question[] = [];
  const fetcher = vi.fn<AidFetcher<Draft, string>>(
    (draft, signal) =>
      new Promise<readonly string[]>((resolve, reject) => {
        questions.push(question(draft, signal, resolve, reject));
      }),
  );
  const nth = (index: number): Question => {
    const found = questions.at(index);
    if (found === undefined) throw new Error(`no question ${String(index)}`);
    return found;
  };
  return { fetcher, question: nth, questions };
}

const DRAFT: Draft = { title: 'Reopen a closed change request', description: '' };

const typed = (description: string): Draft => ({ ...DRAFT, description });

function setup(options?: AidOptions, draft: Draft = DRAFT) {
  const controlled = controlledFetcher();
  const hook = renderHook(
    ({ current, opts }: { current: Draft; opts: AidOptions | undefined }) =>
      useAid(controlled.fetcher, current, opts),
    { initialProps: { current: draft, opts: options } },
  );
  return { ...controlled, hook };
}

describe('useAid', () => {
  it('is idle until asked, thinks while asked, and is ready with an answer', async () => {
    const { hook, fetcher, question } = setup();
    expect(hook.result.current.state).toBe('idle');
    expect(fetcher).not.toHaveBeenCalled();

    act(() => {
      hook.result.current.run(DRAFT);
    });
    expect(hook.result.current.state).toBe('thinking');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(DRAFT, expect.any(AbortSignal));

    await question(0).answer(['RQ-22']);
    expect(hook.result.current.state).toBe('ready');
    expect(hook.result.current.suggestions).toEqual(['RQ-22']);
  });

  it('aborts the question in flight when a new one starts, and drops its late answer', async () => {
    const { hook, question } = setup();
    act(() => {
      hook.result.current.run({ title: 'first', description: '' });
    });
    act(() => {
      hook.result.current.run({ title: 'second', description: '' });
    });
    expect(question(0).signal.aborted).toBe(true);
    expect(question(1).signal.aborted).toBe(false);

    await question(1).answer(['from the second']);
    await question(0).answer(['from the first']);
    expect(hook.result.current.suggestions).toEqual(['from the second']);
  });

  it('keeps the suggestions it has while a newer question is in flight', async () => {
    const { hook, question } = setup();
    act(() => {
      hook.result.current.run(DRAFT);
    });
    await question(0).answer(['B-17']);
    act(() => {
      hook.result.current.run(DRAFT);
    });
    expect(hook.result.current.state).toBe('ready');
    expect(hook.result.current.suggestions).toEqual(['B-17']);
    await question(1).answer(['RQ-22']);
    expect(hook.result.current.suggestions).toEqual(['RQ-22']);
  });

  it('leaves no suggestions when the question fails, even after an earlier answer', async () => {
    const { hook, question } = setup();
    act(() => {
      hook.result.current.run(DRAFT);
    });
    await question(0).answer(['B-17']);
    act(() => {
      hook.result.current.run(DRAFT);
    });
    await question(1).fail();
    expect(hook.result.current.state).toBe('idle');
    expect(hook.result.current.suggestions).toEqual([]);
  });

  it('is idle again after an empty answer', async () => {
    const { hook, question } = setup();
    act(() => {
      hook.result.current.run(DRAFT);
    });
    await question(0).answer([]);
    expect(hook.result.current.state).toBe('idle');
  });

  it('asks nothing while disabled', () => {
    const { hook, fetcher } = setup({ enabled: false });
    act(() => {
      hook.result.current.run(DRAFT);
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('idle');
  });

  it('dismiss hides the answer, aborts what is in flight and stops asking', async () => {
    const { hook, fetcher, question } = setup();
    act(() => {
      hook.result.current.run(DRAFT);
    });
    await question(0).answer(['B-17']);
    act(() => {
      hook.result.current.run(DRAFT);
    });
    act(() => {
      hook.result.current.dismiss();
    });
    expect(question(1).signal.aborted).toBe(true);
    expect(hook.result.current.state).toBe('idle');
    expect(hook.result.current.suggestions).toEqual([]);

    act(() => {
      hook.result.current.run(DRAFT);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(hook.result.current.state).toBe('idle');
  });

  it('aborts the question in flight when the form goes away', () => {
    const { hook, question } = setup();
    act(() => {
      hook.result.current.run(DRAFT);
    });
    hook.unmount();
    expect(question(0).signal.aborted).toBe(true);
  });

  it('asks after a pause in the trigger, with the draft as it is then', () => {
    vi.useFakeTimers();
    const { hook, fetcher, questions } = setup({ trigger: '' }, typed(''));
    // The value it starts with asks nothing.
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(fetcher).not.toHaveBeenCalled();

    hook.rerender({ current: typed('A'), opts: { trigger: 'A' } });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    // Typing again restarts the pause.
    hook.rerender({ current: typed('A closed'), opts: { trigger: 'A closed' } });
    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(fetcher).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(questions[0]?.draft.description).toBe('A closed');
  });

  it('asks nothing when the pause ends while disabled', () => {
    vi.useFakeTimers();
    const { hook, fetcher } = setup({ trigger: '' });
    hook.rerender({ current: DRAFT, opts: { trigger: 'typed', enabled: false } });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
