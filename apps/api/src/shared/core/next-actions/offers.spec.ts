// A subject's offers (_plans/next-actions.md 1.2): keep-first, the first that keeps work primary,
// worded by the catalog, with args, confirm and navigation; a policy that offers an undeclared kind
// is a bug, thrown.

import { describe, expect, it } from 'vitest';

import { FakeJobs, jobSubject } from '../../../../test/port-contracts/next-actions/fake-subject.js';
import { buildOffers, keepFirst, OfferPolicyError } from './offers.js';

const jobs = new FakeJobs();
const subject = jobSubject(jobs);
const parked = { id: 'j', phase: 'parked' as const, generation: 1, commits: 45 };

describe('buildOffers', () => {
  it('orders keep-first and makes the first that keeps work primary', () => {
    const offers = buildOffers(subject, 'j', { state: parked, version: 'v' });
    expect(offers.map((o) => o.kind)).toEqual(['resume', 'grant', 'open', 'redo']);
    expect(offers.map((o) => o.primary)).toEqual([true, false, false, false]);
    expect(offers.at(-1)?.consequence.drops).toBe('Drops 45 commits.');
  });

  it('carries args, confirm, navigation and the subject version', () => {
    const offers = buildOffers(subject, 'j', { state: parked, version: 'v' });
    const byKind = Object.fromEntries(offers.map((o) => [o.kind, o]));
    expect(byKind['grant']).toMatchObject({
      mode: 'command',
      args: { form: 'grant_rounds', initial: { rounds: 1 } },
    });
    expect(byKind['redo']).toMatchObject({ confirm: 'Drop 45 commits?' });
    expect(byKind['open']).toMatchObject({ mode: 'navigate', href: '/jobs/j', external: false });
    expect(byKind['resume']?.subject).toEqual({ type: 'job', id: 'j', version: 'v' });
  });

  it('throws on a policy that offers an undeclared kind', () => {
    const bad = { ...subject, policy: () => ['explode'] };
    expect(() => buildOffers(bad, 'j', { state: parked, version: 'v' })).toThrow(OfferPolicyError);
  });
});

describe('keepFirst', () => {
  it('has no primary when every offer drops work', () => {
    const offers = buildOffers({ ...subject, policy: () => ['redo'] }, 'j', {
      state: parked,
      version: 'v',
    });
    expect(keepFirst(offers).map((o) => o.primary)).toEqual([false]);
  });
});
