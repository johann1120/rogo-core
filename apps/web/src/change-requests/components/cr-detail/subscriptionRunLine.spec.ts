// The Execution line of a chained run (subscription-fallback D11): which link ran,
// and why the ones before it did not; and what a look-only run wrote in its copy.

import { describe, expect, it } from 'vitest';

import { subscriptionRunLine } from './ActivityDetailPanel';

describe('subscriptionRunLine', () => {
  it('says nothing for a run on no chain, or on its main link that wrote nothing', () => {
    expect(subscriptionRunLine()).toBeNull();
    expect(subscriptionRunLine({ ranOn: 'Claude Code', link: 0, passedOver: [] })).toBeNull();
  });

  // codex-look-only-steps.md, Q1: on any link, the main included.
  it('names what a look-only run changed in its copy, thrown away', () => {
    const write = { paths: ['a.ts', 'b.ts'], indexMoved: false, headMoved: false };
    expect(
      subscriptionRunLine({ ranOn: 'Codex', link: 0, passedOver: [], lookOnlyWrite: write }),
    ).toBe('Codex changed 2 files on a look-only step; thrown away');
    expect(
      subscriptionRunLine({
        ranOn: 'Codex',
        link: 0,
        passedOver: [],
        lookOnlyWrite: { paths: ['a.ts'], indexMoved: true, headMoved: true },
      }),
    ).toBe(
      'Codex changed 1 file, staged and committed or moved a branch on a look-only step; thrown away',
    );
    expect(
      subscriptionRunLine({
        ranOn: 'Codex',
        link: 1,
        passedOver: [{ harness: 'Claude Code', why: 'busy: no free slot' }],
        lookOnlyWrite: write,
      }),
    ).toBe(
      'ran on Codex — Claude Code: busy: no free slot; Codex changed 2 files on a look-only step; thrown away',
    );
  });

  it('names the link a run failed over to, and why', () => {
    expect(
      subscriptionRunLine({
        ranOn: 'Codex',
        link: 1,
        passedOver: [{ harness: 'Claude Code', why: 'exhausted' }],
      }),
    ).toBe('ran on Codex — Claude Code: exhausted');
  });

  it('names a link passed over at the start, with what was left', () => {
    expect(
      subscriptionRunLine({
        ranOn: 'Codex',
        link: 1,
        passedOver: [{ harness: 'Claude Code', why: 'low usage: 7% left' }],
      }),
    ).toBe('ran on Codex — Claude Code: low usage: 7% left');
  });
});
