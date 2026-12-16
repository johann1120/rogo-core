// The registry refuses at boot what could offer something nothing can send
// (_plans/next-actions.md 1.4): a declared kind with no catalog entry or no executor, an entry or
// executor for a kind not declared, a kind declared twice, a type registered twice.

import { describe, expect, it } from 'vitest';

import { FakeJobs, jobSubject } from '../../../../test/port-contracts/next-actions/fake-subject.js';
import { defineSubject, NextActionsRegistry, NextActionsRegistryError } from './registry.js';

const job = () => jobSubject(new FakeJobs());

describe('NextActionsRegistry', () => {
  it('takes a whole subject and finds it by type', () => {
    const registry = new NextActionsRegistry([defineSubject(job())]);
    expect(registry.get('job')?.type).toBe('job');
    expect(registry.get('nope')).toBeNull();
    expect(registry.types()).toEqual(['job']);
  });

  it('refuses a declared kind with no catalog entry', () => {
    const subject = job();
    const catalog = Object.fromEntries(
      Object.entries(subject.catalog).filter(([kind]) => kind !== 'resume'),
    );
    expect(() => new NextActionsRegistry([defineSubject({ ...subject, catalog })])).toThrow(
      /resume has no catalog entry/,
    );
  });

  it('refuses a declared kind with no executor', () => {
    const subject = job();
    const executors = Object.fromEntries(
      Object.entries(subject.executors).filter(([kind]) => kind !== 'redo'),
    );
    expect(() => new NextActionsRegistry([defineSubject({ ...subject, executors })])).toThrow(
      /redo has no executor/,
    );
  });

  it('refuses an entry for a kind it does not declare, a kind twice, a type twice', () => {
    const subject = job();
    const kinds = subject.kinds.filter((k) => k !== 'open');
    expect(() => new NextActionsRegistry([defineSubject({ ...subject, kinds })])).toThrow(
      /open is not one of its kinds/,
    );
    expect(
      () =>
        new NextActionsRegistry([defineSubject({ ...subject, kinds: [...subject.kinds, 'redo'] })]),
    ).toThrow(NextActionsRegistryError);
    expect(() => new NextActionsRegistry([defineSubject(job()), defineSubject(job())])).toThrow(
      /registered twice/,
    );
  });
});
