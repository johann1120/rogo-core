// The one landing message (_plans/cr-lands-as-one-commit.md 2.3): `[CR-N] <title>`, the phases'
// one-line summaries, the pull request when there is one.

import { describe, expect, it } from 'vitest';

import {
  landingCommitMessage,
  landingPhaseSummaries,
  landingTitle,
} from '../../../src/change-requests/core/domain/landing-commit-message.js';

describe('landingTitle', () => {
  it('is `[CR-N] <title>` on one line', () => {
    expect(landingTitle(12, 'Payments can be refunded')).toBe('[CR-12] Payments can be refunded');
    expect(landingTitle(3, '  Two\n  lines ')).toBe('[CR-3] Two lines');
  });
});

describe('landingPhaseSummaries', () => {
  it('one line per phase that committed, in phase order', () => {
    expect(
      landingPhaseSummaries([
        { phaseNumber: 2, phaseName: 'Refund API', commitSha: 'b'.repeat(40) },
        { phaseNumber: 3, phaseName: 'Docs only, nothing committed', commitSha: null },
        { phaseNumber: 1, phaseName: 'Refund\nstorage', commitSha: 'a'.repeat(40) },
      ]),
    ).toEqual(['Phase 1: Refund storage', 'Phase 2: Refund API']);
  });

  it('none for no phases', () => {
    expect(landingPhaseSummaries([])).toEqual([]);
  });
});

describe('landingCommitMessage', () => {
  it('title, then the phases, then the pull request', () => {
    const message = landingCommitMessage({
      crNumber: 12,
      crTitle: 'Payments can be refunded',
      phaseSummaries: ['Phase 1: Refund storage', 'Phase 2: Refund API'],
      prUrl: 'https://github.com/acme/widgets/pull/7',
    });
    expect(message.title).toBe('[CR-12] Payments can be refunded');
    expect(message.body).toBe(
      '- Phase 1: Refund storage\n- Phase 2: Refund API\n\n' +
        'Pull request: https://github.com/acme/widgets/pull/7',
    );
    expect(message.text).toBe(`${message.title}\n\n${message.body}`);
  });

  it('no pull request on a host without one', () => {
    const message = landingCommitMessage({
      crNumber: 4,
      crTitle: 'Thing',
      phaseSummaries: ['Phase 1: One'],
      prUrl: null,
    });
    expect(message.text).toBe('[CR-4] Thing\n\n- Phase 1: One');
    expect(message.text).not.toContain('Pull request');
  });

  it('the pull request alone when no phase committed', () => {
    const message = landingCommitMessage({
      crNumber: 4,
      crTitle: 'Thing',
      phaseSummaries: [],
      prUrl: 'https://github.com/acme/widgets/pull/9',
    });
    expect(message.body).toBe('Pull request: https://github.com/acme/widgets/pull/9');
  });

  it('the title alone when there is nothing else, and blank or multi-line summaries kept to one line', () => {
    expect(
      landingCommitMessage({ crNumber: 1, crTitle: 'T', phaseSummaries: [], prUrl: null }),
    ).toEqual({ title: '[CR-1] T', body: '', text: '[CR-1] T' });
    expect(
      landingCommitMessage({
        crNumber: 1,
        crTitle: 'T',
        phaseSummaries: ['  ', 'Phase 1:\nsplit'],
        prUrl: null,
      }).body,
    ).toBe('- Phase 1: split');
  });
});
