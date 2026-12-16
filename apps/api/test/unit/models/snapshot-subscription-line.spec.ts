// The CR page's session footer for a chained run (subscription-fallback D11): the
// step's own session, never the failed-over attempt filed after it, and the line
// naming the link that ran and why the ones before it did not.

import { describe, expect, it } from 'vitest';
import { harnessDisplayName } from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  isFailedOverAttempt,
  stepSession,
  subscriptionLineFromMetadata,
} from '../../../src/change-requests/core/domain/snapshot.js';

const STEP = {
  id: 'step',
  metadata: {
    subscription: {
      link: 1,
      harness: 'codex',
      model: 'gpt-6.1-sol',
      family: 'openai',
      skipped: [
        { harness: 'grok', model: 'grok-4.6', reason: 'low_usage', detail: 'low usage: 7% left' },
      ],
      failedOverFrom: {
        link: 0,
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        errorClass: 'exhausted',
      },
    },
  },
};
const ATTEMPT = {
  id: 'attempt',
  metadata: {
    subscription: { link: 0, harness: 'claude_code', errorClass: 'exhausted', failedOver: true },
  },
};

describe('the step session of a chained run', () => {
  it('is the latest that is not a failed-over attempt', () => {
    expect(isFailedOverAttempt(ATTEMPT.metadata)).toBe(true);
    expect(isFailedOverAttempt(STEP.metadata)).toBe(false);
    expect(stepSession([STEP, ATTEMPT])?.id).toBe('step');
    expect(stepSession([ATTEMPT])?.id).toBe('attempt');
    expect(stepSession<typeof STEP>([])).toBeUndefined();
  });

  it('carries the link that ran and every link passed over, by name', () => {
    expect(subscriptionLineFromMetadata(STEP.metadata, harnessDisplayName)).toEqual({
      ranOn: 'Codex',
      link: 1,
      passedOver: [
        { harness: 'Grok', why: 'low usage: 7% left' },
        { harness: 'Claude Code', why: 'exhausted' },
      ],
    });
  });

  it('is absent for a run on no chain or a malformed record', () => {
    expect(subscriptionLineFromMetadata({ transcript: [] }, harnessDisplayName)).toBeUndefined();
    expect(subscriptionLineFromMetadata(null, harnessDisplayName)).toBeUndefined();
    expect(
      subscriptionLineFromMetadata({ subscription: { link: 'x' } }, harnessDisplayName),
    ).toBeUndefined();
  });

  // codex-look-only-steps.md, Q1: what a look-only run changed in its copy, on link 0 too.
  it('carries what a look-only run wrote in its copy of the worktree', () => {
    expect(
      subscriptionLineFromMetadata(
        {
          subscription: {
            link: 0,
            harness: 'codex',
            model: 'gpt-6.1-sol',
            family: 'openai',
            skipped: [],
            lookOnlyWrite: { paths: ['src/a.ts', 7], indexMoved: true, headMoved: 'no' },
          },
        },
        harnessDisplayName,
      ),
    ).toEqual({
      ranOn: 'Codex',
      link: 0,
      passedOver: [],
      lookOnlyWrite: { paths: ['src/a.ts'], indexMoved: true, headMoved: false },
    });
  });

  it('names a harness no longer declared by its id', () => {
    expect(harnessDisplayName('retired_harness')).toBe('retired_harness');
  });
});
