// The design bench's driver and seed keeper over `cr-test` (post-deploy-bench 0.2): the
// `ScenarioDriver` and `SeedKeeper` ports' script-side adapters. They spawn `scripts/cr-test.ts`, so
// they live beside the CLI, never under `src/`. Each answers a typed failure: the child's verdict
// carries its `cause`; an api the keeper could not reach is `infrastructure`.
//
// The seed a scenario's runs start from (`CrTestSeedKeeper`): there and not hard-stale, it is
// reused; else rebuilt by a fresh run to the boundary on the run's profile (a hard one removed first
// — the instantiation would refuse it, and the bench never forces it).
//
// Where a run stops (`CrTestDriver`, plan-review-on-the-shared-doer-reviewer-base 0.6): at a stop
// point `cr-test --stop-after` takes (`detailed_design`), the workflow parks there and the child
// cancels its own CR (`STOPPED`). Any other `stopAfter` is a seed boundary the workflow has no
// stop for (the planning suite's `plan_review`): the child runs with no stop, the driver follows
// its CR (`CrWatch`, the CR's snapshot) and, once the CR has passed the boundary, stops the child
// and cancels the CR — before any implementation is wanted. A failed drive's CR is cancelled by
// `cleanup`, once the run has measured it.

import { setTimeout as sleep } from 'node:timers/promises';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { SeedManifest } from '../../src/change-requests/core/seeds/manifest.js';
import type {
  DriveResult,
  ScenarioDriver,
  SeedKeeper,
  SeedResult,
  TypedFailure,
} from '../../src/run-insights/core/bench/framework/ports.js';
import {
  benchEventsOf,
  causeOf,
  lastVerdict,
} from '../../src/run-insights/core/bench/framework/protocol.js';
import { boundaryState, type CrProgress } from './boundary.js';
import { CR_TEST_STOP_POINTS, type CrTestRun, driveArgs, seedArgs } from './cr-test-child.js';

/** A run's CR as the driver follows it: its progress, and its cancel. */
export interface CrWatch {
  progress(crId: string): Promise<CrProgress>;
  cancel(crId: string): Promise<void>;
}

export interface CrTestDriverOptions {
  // How often a followed CR is looked at.
  pollMs?: number;
  log?: (line: string) => void;
  // The wait between looks; a spec's is immediate.
  wait?: (ms: number) => Promise<void>;
}

type DriveArgs = Parameters<ScenarioDriver['drive']>[0];

/** A child's verdict as a drive's result. */
function resultOf(output: string): DriveResult {
  const verdict = lastVerdict(output);
  if (verdict?.verdict === 'STOPPED' && verdict.crId !== undefined) {
    return { kind: 'stopped', crId: verdict.crId, crNumber: verdict.crNumber ?? 0 };
  }
  const why = verdict?.reason === undefined ? '' : ` — ${verdict.reason}`;
  const cause = causeOf(verdict);
  return {
    kind: 'failed',
    reason: `${verdict?.verdict ?? 'no verdict'}${why}`,
    ...(cause !== undefined && { cause }),
    ...(verdict?.step !== undefined && { step: verdict.step }),
    ...(verdict?.crId !== undefined && { crId: verdict.crId }),
  };
}

export class CrTestDriver implements ScenarioDriver {
  private readonly pollMs: number;
  private readonly log: ((line: string) => void) | undefined;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(
    private readonly run: CrTestRun,
    private readonly crs: CrWatch | null = null,
    options: CrTestDriverOptions = {},
  ) {
    this.pollMs = options.pollMs ?? 5000;
    this.log = options.log;
    this.wait = options.wait ?? ((ms) => sleep(ms));
  }

  async drive(args: DriveArgs): Promise<DriveResult> {
    if (CR_TEST_STOP_POINTS.has(args.stopAfter)) {
      const { output } = await this.run(driveArgs(args));
      return resultOf(output);
    }
    return this.driveToBoundary(args);
  }

  async cleanup(crId: string): Promise<void> {
    if (this.crs === null) return;
    await this.crs.cancel(crId);
    this.log?.(`${crId}: cancelled after it was measured`);
  }

  // No stop point: the child runs on, its CR followed until it passed `stopAfter`.
  private async driveToBoundary(args: DriveArgs): Promise<DriveResult> {
    const crs = this.crs;
    if (crs === null) {
      return {
        kind: 'failed',
        reason: `stopping after ${args.stopAfter} needs the CR followed: no CR watch`,
        cause: 'configuration',
      };
    }
    const stop = new AbortController();
    const followed: { cr: { crId: string; crNumber: number } | null; watching: Promise<string> } = {
      cr: null,
      watching: Promise.resolve('not followed'),
    };
    let running = true;
    const onLine = (line: string): void => {
      if (followed.cr !== null) return;
      const event = benchEventsOf(line).at(0);
      if (event?.event !== 'cr') return;
      followed.cr = { crId: event.crId, crNumber: event.crNumber };
      followed.watching = this.follow(event.crId, args.stopAfter, stop, () => running);
    };
    const { output } = await this.run(driveArgs(args), { onLine, stop: stop.signal });
    running = false;
    const outcome = await followed.watching;
    const { cr } = followed;
    if (cr !== null && outcome === 'passed') {
      await this.cancelPassed(cr.crId);
      return { kind: 'stopped', crId: cr.crId, crNumber: cr.crNumber };
    }
    if (cr !== null && outcome.startsWith('unknown')) {
      await this.cancelPassed(cr.crId);
      return {
        kind: 'failed',
        reason: `${args.stopAfter}: ${outcome.slice('unknown: '.length)}`,
        cause: 'configuration',
        crId: cr.crId,
      };
    }
    const result = resultOf(output);
    // Ran to its end without the follower seeing the boundary go by: it passed it.
    if (lastVerdict(output)?.verdict === 'PASS' && cr !== null) {
      return { kind: 'stopped', crId: cr.crId, crNumber: cr.crNumber };
    }
    return result;
  }

  // Looks at the CR until it passed the boundary (the child is then stopped), ended, or the child
  // exited; answers `passed`, `ended`, `exited` or `unknown: <why>`.
  private async follow(
    crId: string,
    boundary: string,
    stop: AbortController,
    running: () => boolean,
  ): Promise<string> {
    const crs = this.crs;
    if (crs === null) return 'exited';
    while (running()) {
      await this.wait(this.pollMs);
      let progress: CrProgress;
      try {
        progress = await crs.progress(crId);
      } catch (error) {
        this.log?.(`${crId}: progress not read (transient?) — ${errorMessage(error)}`);
        continue;
      }
      const at = boundaryState(progress, boundary);
      if (at.state === 'passed') {
        this.log?.(`${crId}: passed ${boundary} (status ${progress.status}) — stopping its run`);
        stop.abort();
        return 'passed';
      }
      if (at.state === 'unknown') {
        stop.abort();
        return `unknown: ${at.why}`;
      }
      if (at.state === 'ended') return 'ended';
    }
    return 'exited';
  }

  // The CR passed its stop: nothing past it is wanted, so it is cancelled now, retried — a CR left
  // running would implement and spend.
  private async cancelPassed(crId: string): Promise<void> {
    const crs = this.crs;
    if (crs === null) return;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await crs.cancel(crId);
        this.log?.(`${crId}: cancelled at its stop`);
        return;
      } catch (error) {
        this.log?.(`${crId}: cancel ${String(attempt)}/3 failed — ${errorMessage(error)}`);
        if (attempt < 3) await this.wait(this.pollMs);
      }
    }
    this.log?.(`${crId}: NOT CANCELLED — cancel it by hand (POST /change-requests/${crId}/cancel)`);
  }
}

/** One seed as `GET /dev/seeds` lists it. */
export interface SeedListing {
  ref: { repo: string; scenario: string; step: string };
  manifest: SeedManifest | null;
  classification: { class: 'fresh' | 'soft' | 'hard'; hard: string[]; soft: string[] };
}

/** The seed library, as the api serves it (`/dev/seeds`). */
export interface SeedLibrary {
  list(): Promise<SeedListing[]>;
  remove(repo: string, scenario: string, step: string): Promise<void>;
}

function ready(listing: SeedListing & { manifest: SeedManifest }, built: boolean): SeedResult {
  const { manifest } = listing;
  return {
    kind: 'ready',
    provenance: {
      scenario: `${listing.ref.repo}/${listing.ref.scenario}`,
      boundary: listing.ref.step,
      stamp: manifest.stamp,
      capturedAt: manifest.capturedAt,
      capturedFromCr: manifest.capturedFrom.crNumber,
      built,
      execution: manifest.execution,
    },
    baseSha: manifest.repository.baseSha,
    tipSha: manifest.tip.sha,
    targetBranch: manifest.repository.targetBranch,
  };
}

export class CrTestSeedKeeper implements SeedKeeper {
  constructor(
    private readonly run: CrTestRun,
    private readonly library: SeedLibrary,
    private readonly log: (line: string) => void,
  ) {}

  async ensure(args: Parameters<SeedKeeper['ensure']>[0]): Promise<SeedResult> {
    try {
      return await this.ensureOrThrow(args);
    } catch (error) {
      // The library could not be read or written: the stack, not the change.
      return { kind: 'failed', reason: errorMessage(error), cause: 'infrastructure' };
    }
  }

  private async find(repo: string, name: string, step: string) {
    const library = await this.library.list();
    return library.find(
      (s) => s.ref.repo === repo && s.ref.scenario === name && s.ref.step === step,
    );
  }

  private async ensureOrThrow(args: Parameters<SeedKeeper['ensure']>[0]): Promise<SeedResult> {
    const { scenario, boundary } = args;
    const [repo, name] = scenario.split('/');
    if (repo === undefined || name === undefined) {
      return {
        kind: 'failed',
        reason: `scenario ${scenario}: <repo>/<name>`,
        cause: 'configuration',
      };
    }
    const seed = await this.find(repo, name, boundary);
    if (seed !== undefined && seed.classification.class !== 'hard') {
      if (seed.manifest === null) {
        return failed(`${scenario}@${boundary}: seed has no manifest`, 'configuration');
      }
      this.log(`${scenario}@${boundary}: seed ${seed.classification.class}`);
      for (const line of seed.classification.soft) this.log(`  soft: ${line}`);
      return ready({ ...seed, manifest: seed.manifest }, false);
    }
    if (seed === undefined) {
      this.log(`${scenario}@${boundary}: no seed — captured by a run to the boundary`);
    } else {
      const why = seed.classification.hard.join('; ');
      this.log(`${scenario}@${boundary}: hard-stale (${why}) — rebuilt`);
      await this.library.remove(repo, name, boundary);
    }
    const { output } = await this.run(seedArgs(args));
    const verdict = lastVerdict(output);
    if (verdict?.verdict !== 'CAPTURED') {
      const cause = causeOf(verdict);
      return {
        kind: 'failed',
        reason: `the seed ${scenario}@${boundary} was not captured: ${verdict?.reason ?? 'no verdict'}`,
        ...(cause !== undefined && { cause }),
        ...(verdict?.step !== undefined && { step: verdict.step }),
      };
    }
    const captured = await this.find(repo, name, boundary);
    if (captured?.manifest == null || captured.classification.class === 'hard') {
      return failed(
        `${scenario}@${boundary}: captured seed has no usable manifest`,
        'infrastructure',
      );
    }
    return ready({ ...captured, manifest: captured.manifest }, true);
  }
}

function failed(reason: string, cause: TypedFailure['cause']): TypedFailure {
  return { kind: 'failed', reason, ...(cause !== undefined && { cause }) };
}
