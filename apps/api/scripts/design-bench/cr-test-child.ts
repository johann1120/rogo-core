// The bench's `cr-test` children (post-deploy-bench 0.2, 3.4): each run of a scenario, and each
// seed it builds, is a `scripts/cr-test.ts` child with this node and tsx's loader — no command
// looked up on the PATH. Its output streams through to the bench's own (so its `ROGO-BENCH` lines
// reach whoever runs the bench as they are printed) and is kept for its verdict. Every live child
// is known, so a cancelled bench stops its own children and nothing else.
//
// The argument lists are pure (`driveArgs`, `seedArgs`, `profileArgs`) and pinned by
// `design-bench-adapters.spec.ts`.

import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import type { DriveProfile } from '../../src/run-insights/core/bench/framework/ports.js';

/**
 * How a caller follows a child as it runs (0.6): each complete output line as it is printed, and a
 * signal that stops the child (SIGTERM) — a driver that watches the CR and has what it came for.
 */
export interface CrTestFollow {
  onLine?: (line: string) => void;
  stop?: AbortSignal;
}

export type CrTestRun = (
  args: string[],
  follow?: CrTestFollow,
) => Promise<{ code: number; output: string }>;

/** The `cr-test` flags of a model profile; none for the default (each scenario's own pair). */
export function profileArgs(profile: DriveProfile | null): string[] {
  if (profile === null) return [];
  return [
    ...(profile.producer === null ? [] : ['--producer', profile.producer]),
    ...(profile.reviewer === null ? [] : ['--reviewer', profile.reviewer]),
    ...profile.repin.flatMap((activity) => ['--repin', activity]),
    ...Object.entries(profile.agents).flatMap(([activity, agent]) => [
      '--agent',
      `${activity}=${agent}`,
    ]),
  ];
}

// The stop points `cr-test --stop-after` takes (`cr-test/args.ts`): the workflow's own stop. Any
// other `stopAfter` is a seed boundary the driver watches the CR pass (`CrTestDriver`).
export const CR_TEST_STOP_POINTS: ReadonlySet<string> = new Set(['detailed_design']);

/**
 * One run: from the seed at `from`, stopped after `stopAfter` — by the workflow's stop point when
 * `cr-test` takes it, else with no stop (the driver ends the run once its CR passed `stopAfter`).
 */
export function driveArgs(args: {
  scenario: string;
  from: string;
  stopAfter: string;
  profile: DriveProfile | null;
  benchRunId: string;
}): string[] {
  return [
    '--scenario',
    args.scenario,
    '--from',
    args.from,
    ...(CR_TEST_STOP_POINTS.has(args.stopAfter) ? ['--stop-after', args.stopAfter] : []),
    ...profileArgs(args.profile),
    '--bench-run',
    args.benchRunId,
  ];
}

/** A seed's run: fresh to `boundary`, its seed captured; the woken steps, then the profile. */
export function seedArgs(args: {
  scenario: string;
  boundary: string;
  wake: readonly string[];
  profile: DriveProfile | null;
  benchRunId: string;
}): string[] {
  return [
    '--scenario',
    args.scenario,
    '--until',
    args.boundary,
    ...args.wake.flatMap((activity) => ['--repin', activity]),
    ...profileArgs(args.profile),
    '--bench-run',
    args.benchRunId,
  ];
}

const live = new Set<ChildProcess>();

/** Stops every live child (a cancelled or interrupted bench); answers how many it signalled. */
export function stopChildren(signal: NodeJS.Signals = 'SIGTERM'): number {
  for (const child of live) child.kill(signal);
  return live.size;
}

export function crTestChild(log: (line: string) => void): CrTestRun {
  const apiDir = path.join(import.meta.dirname, '../..');
  return (args, follow) => {
    log(`cr-test ${args.join(' ')}`);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/cr-test.ts', ...args], {
        cwd: apiDir,
        env: process.env,
      });
      live.add(child);
      const stop = (): void => {
        child.kill('SIGTERM');
      };
      if (follow?.stop?.aborted === true) stop();
      follow?.stop?.addEventListener('abort', stop, { once: true });
      let output = '';
      let pending = '';
      const take = (chunk: Buffer): void => {
        const text = chunk.toString();
        output += text;
        process.stdout.write(text);
        if (follow?.onLine === undefined) return;
        const lines = (pending + text).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) follow.onLine(line);
      };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      child.on('error', (error) => {
        live.delete(child);
        reject(error);
      });
      child.on('close', (code) => {
        live.delete(child);
        follow?.stop?.removeEventListener('abort', stop);
        if (pending !== '') follow?.onLine?.(pending);
        resolve({ code: code ?? 1, output });
      });
    });
  };
}
