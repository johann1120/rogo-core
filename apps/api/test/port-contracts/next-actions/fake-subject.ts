// A toy subject for the next-actions core and its contract (_plans/next-actions.md 1.5): a "job"
// that waits parked, on a person, or on nothing. Its kinds cover every shape a real subject has:
// a command that keeps work (`resume`), one that drops some (`redo`, with a preview), one needing
// input (`grant`), a person-only one (`carry_on`) and a navigation offer (`open`). Its domain
// operation is faked behind a port: it carries the version to the mutation boundary and is
// idempotent by execution id.

import { z } from 'zod';

import type {
  ActionAudit,
  ExecuteInput,
  SubjectRegistration,
} from '../../../src/shared/core/next-actions/ports.js';
import type { SubjectFixture } from './subject.contract.js';

// An audit that records nothing, for a spec that reads only results.
export const silentAudit: ActionAudit = { acted: ignore, refused: ignore };
function ignore(): void {
  // nothing to record
  void 0;
}

export interface Job {
  id: string;
  phase: 'parked' | 'person' | 'idle';
  generation: number;
  commits: number;
}

export interface JobControl {
  send(id: string, kind: string, version: string, executionId: string): 'done' | 'stale';
}

export class FakeJobs implements JobControl {
  readonly jobs = new Map<string, Job>();
  private readonly executions = new Map<string, number>();
  private readonly seen = new Set<string>();

  add(job: Job): void {
    this.jobs.set(job.id, job);
  }

  versionOf(job: Job): string {
    return `${job.id}@${String(job.generation)}:${job.phase}`;
  }

  advance(id: string): void {
    const job = this.jobs.get(id);
    if (job !== undefined) this.jobs.set(id, { ...job, generation: job.generation + 1 });
  }

  effects(id: string, kind: string): number {
    return this.executions.get(`${id}:${kind}`) ?? 0;
  }

  send(id: string, kind: string, version: string, executionId: string): 'done' | 'stale' {
    if (this.seen.has(executionId)) return 'done';
    const job = this.jobs.get(id);
    if (job === undefined || this.versionOf(job) !== version) return 'stale';
    this.seen.add(executionId);
    const key = `${id}:${kind}`;
    this.executions.set(key, (this.executions.get(key) ?? 0) + 1);
    return 'done';
  }
}

export function jobSubject(jobs: FakeJobs): SubjectRegistration<Job> {
  const executor = (kind: string) => ({
    execute: ({ id, snapshot, executionId }: ExecuteInput<Job>) => {
      const sent = jobs.send(id, kind, snapshot.version, executionId);
      return Promise.resolve(
        sent === 'done'
          ? { status: 'done' as const, says: `${kind} sent.` }
          : { status: 'refused' as const, code: 'stale' as const, reason: 'It moved.' },
      );
    },
  });
  return {
    type: 'job',
    kinds: ['resume', 'redo', 'grant', 'carry_on', 'open'],
    reader: {
      read: (id) => {
        const job = jobs.jobs.get(id);
        if (job === undefined || job.phase === 'idle') return Promise.resolve(null);
        return Promise.resolve({ state: job, version: jobs.versionOf(job) });
      },
    },
    // A parked job: redo first, so keep-first has something to reorder.
    policy: (job) =>
      job.phase === 'parked' ? ['redo', 'resume', 'grant', 'open'] : ['carry_on', 'redo', 'open'],
    catalog: {
      resume: { mode: 'command', label: () => 'Resume', meaning: () => 'Runs the step again.' },
      redo: {
        mode: 'command',
        label: () => 'Redo',
        meaning: () => 'Starts the step over.',
        confirm: (job) => `Drop ${String(job.commits)} commits?`,
      },
      grant: {
        mode: 'command',
        label: () => 'Grant rounds',
        meaning: () => 'Gives the review more rounds.',
        args: {
          form: 'grant_rounds',
          schema: z.strictObject({ rounds: z.number().int().positive() }),
          initial: () => ({ rounds: 1 }),
        },
      },
      carry_on: {
        mode: 'command',
        label: () => 'Carry on',
        meaning: () => 'Hands the step back to its run.',
        personOnly: true,
      },
      open: {
        mode: 'navigate',
        label: () => 'Open',
        meaning: () => 'Opens the job.',
        href: (_job, id) => `/jobs/${id}`,
      },
    },
    consequence: (job, kind) =>
      kind === 'redo'
        ? {
            keeps: 'Keeps the brief.',
            drops: `Drops ${String(job.commits)} commits.`,
            preview: { href: `/jobs/${job.id}?act=redo`, label: 'preview' },
          }
        : { keeps: 'Keeps the branch.', drops: null },
    executors: {
      resume: executor('resume'),
      redo: executor('redo'),
      grant: executor('grant'),
      carry_on: executor('carry_on'),
      open: { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) },
    },
    auditSubject: () => ({}),
  };
}

export function jobFixture(): SubjectFixture<Job> & { jobs: FakeJobs } {
  const jobs = new FakeJobs();
  jobs.add({ id: 'j-parked', phase: 'parked', generation: 1, commits: 45 });
  jobs.add({ id: 'j-person', phase: 'person', generation: 1, commits: 3 });
  jobs.add({ id: 'j-idle', phase: 'idle', generation: 1, commits: 0 });
  return {
    jobs,
    registration: jobSubject(jobs),
    rows: [
      { name: 'parked', id: 'j-parked' },
      { name: 'waits on a person', id: 'j-person' },
    ],
    advance: (id) => {
      jobs.advance(id);
    },
    effects: (id, kind) => jobs.effects(id, kind),
  };
}
