// One bench run: a check over every corpus design, N times, in each claim mode its targets call
// for. What it records is raw — each design's verdicts, usage and wall clock, or why it could not
// be run; `score.ts` reads it. A design that cannot be run (its commit missing, its files bad, the
// check throwing) is recorded failed and the run goes on: one broken entry never hides the rest.

import { errorMessage } from '@rogo/api-schemas/primitives';

import type { BenchCheck, ClaimSource, DesignCheckResult, DesignInput } from './check.js';
import type { BenchClaim, Delivered, LoadedCorpus, LoadedDesign } from './corpus.js';
import { doerClaimsOf } from './corpus.js';
import type { WorktreeSource } from './worktrees.js';

// `delivered`: a check of obligations, run on the delivery as it is. `labelled` / `doer`: a check
// of claims, run on the claims of that source. `read_all`: a check that reads claims, run on the
// labelled claims with every one sent to reading (`BenchCheck.readsEvery`).
export type BenchMode = 'delivered' | ClaimSource | 'read_all';

export type DesignOutcome =
  | { designId: string; ok: true; wallMs: number; result: DesignCheckResult }
  | { designId: string; ok: false; wallMs: number; error: string };

export interface RunRecord {
  run: number;
  mode: BenchMode;
  designs: DesignOutcome[];
}

export interface BenchRun {
  check: string;
  targets: BenchCheck['targets'];
  runs: number;
  modes: BenchMode[];
  // Modes a check of claims was not run in, and why (no delivery carries a doer claim).
  skippedModes: { mode: BenchMode; reason: string }[];
  // Doer-written claims per design, as delivered — 0 everywhere until Phase 1.
  doerClaims: { designId: string; count: number }[];
  records: RunRecord[];
  startedAt: string;
  finishedAt: string;
}

export interface BenchOptions {
  check: BenchCheck;
  corpus: LoadedCorpus;
  designs: readonly LoadedDesign[];
  runs: number;
  source: WorktreeSource;
  readDelivered: (design: LoadedDesign) => Promise<Delivered>;
  log?: (line: string) => void;
  signal?: AbortSignal;
}

export async function runBench(options: BenchOptions): Promise<BenchRun> {
  const { check, designs, runs, source } = options;
  const log = (line: string): void => {
    options.log?.(line);
  };
  const startedAt = new Date().toISOString();
  const delivered = new Map<string, Promise<Delivered>>();
  const deliveredOf = (design: LoadedDesign): Promise<Delivered> => {
    let read = delivered.get(design.id);
    if (read === undefined) {
      read = options.readDelivered(design);
      delivered.set(design.id, read);
    }
    return read;
  };
  const doerClaims = await Promise.all(
    designs.map(async (design) => ({
      designId: design.id,
      count: await deliveredOf(design).then(
        (files) => doerClaimsOf(files.result).length,
        () => 0,
      ),
    })),
  );
  const { modes, skippedModes } = modesFor(check, doerClaims);
  const records: RunRecord[] = [];
  const opened = await check.open();
  try {
    for (let run = 1; run <= runs; run += 1) {
      for (const mode of modes) {
        const outcomes: DesignOutcome[] = [];
        for (const design of designs) {
          if (options.signal?.aborted === true) throw new Error('review-bench: interrupted');
          const outcome = await runOne(opened.run, design, mode, {
            source,
            deliveredOf,
            ...(options.signal !== undefined && { signal: options.signal }),
          });
          log(outcomeLine(check.name, run, runs, mode, outcome));
          outcomes.push(outcome);
        }
        records.push({ run, mode, designs: outcomes });
      }
    }
  } finally {
    await opened.close();
  }
  return {
    check: check.name,
    targets: check.targets,
    runs,
    modes,
    skippedModes,
    doerClaims,
    records,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

/**
 * The modes a check runs in: one for obligations; for claims, each source that has claims — and
 * `read_all` after them for a check that reads every claim.
 */
export function modesFor(
  check: Pick<BenchCheck, 'targets' | 'readsEvery'>,
  doerClaims: readonly { count: number }[],
): { modes: BenchMode[]; skippedModes: BenchRun['skippedModes'] } {
  if (check.targets === 'obligations') return { modes: ['delivered'], skippedModes: [] };
  const readAll: BenchMode[] = check.readsEvery === true ? ['read_all'] : [];
  const stated = doerClaims.reduce((sum, design) => sum + design.count, 0);
  if (stated > 0) return { modes: ['labelled', 'doer', ...readAll], skippedModes: [] };
  return {
    modes: ['labelled', ...readAll],
    skippedModes: [
      {
        mode: 'doer',
        reason: `no delivery carries a doer-written claim (0 in ${String(doerClaims.length)} deliveries; Phase 1 adds them)`,
      },
    ],
  };
}

async function runOne(
  run: (input: DesignInput) => Promise<DesignCheckResult>,
  design: LoadedDesign,
  mode: BenchMode,
  deps: {
    source: WorktreeSource;
    deliveredOf(design: LoadedDesign): Promise<Delivered>;
    signal?: AbortSignal;
  },
): Promise<DesignOutcome> {
  const started = Date.now();
  try {
    const files = await deps.deliveredOf(design);
    const worktree = await deps.source.at(design.baseSha);
    const input: DesignInput = {
      design,
      worktree,
      designMarkdown: files.designMarkdown,
      result: files.result,
      claims: claimsFor(mode, design, files),
      claimSource: claimSourceOf(mode),
      readEvery: mode === 'read_all',
      readAtCommit: (relPath) => deps.source.readAt(design.commit, relPath),
      history: deps.source,
      ...(deps.signal !== undefined && { signal: deps.signal }),
    };
    // Timed from here: the check's own work, not the checkout it shares with other designs.
    const checkStarted = Date.now();
    const result = await run(input);
    return { designId: design.id, ok: true, wallMs: Date.now() - checkStarted, result };
  } catch (error) {
    return {
      designId: design.id,
      ok: false,
      wallMs: Date.now() - started,
      error: errorMessage(error),
    };
  }
}

function claimSourceOf(mode: BenchMode): ClaimSource | null {
  if (mode === 'delivered') return null;
  return mode === 'read_all' ? 'labelled' : mode;
}

function claimsFor(mode: BenchMode, design: LoadedDesign, files: Delivered): BenchClaim[] {
  if (mode === 'labelled' || mode === 'read_all') return design.claims;
  if (mode === 'doer') return doerClaimsOf(files.result);
  return [];
}

function outcomeLine(
  check: string,
  run: number,
  runs: number,
  mode: BenchMode,
  outcome: DesignOutcome,
): string {
  const at = `${check} run ${String(run)}/${String(runs)} ${mode} ${outcome.designId}`;
  if (!outcome.ok) return `${at}: FAILED — ${outcome.error}`;
  const flagged = outcome.result.items.filter((item) => item.verdict === 'flagged').length;
  return `${at}: ${String(outcome.result.items.length)} item(s), ${String(flagged)} flagged, ${String(outcome.wallMs)} ms`;
}
