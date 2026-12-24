// The design bench's CLI-side pieces (post-deploy-bench B.1, 0.4, 3.4), characterized: the
// `cr-test` arguments of a run and of a seed's run, a hard-stale seed removed and rebuilt (never
// forced), a usable one reused without a child, the child's verdict read into a typed result, the
// CLI's flags and exit codes, and the `ROGO-BENCH` lines a parent reads.

import { describe, expect, it } from 'vitest';
import {
  benchArgsRefusal,
  digestsOf,
  EXIT_OF_VERDICT,
  newRunId,
  parseDesignBenchArgs,
} from '../../../../scripts/design-bench/args.js';
import {
  driveArgs,
  profileArgs,
  seedArgs,
} from '../../../../scripts/design-bench/cr-test-child.js';
import {
  CrTestDriver,
  CrTestSeedKeeper,
  type SeedLibrary,
  type SeedListing,
} from '../../../../scripts/design-bench/drivers.js';
import type { SeedManifest } from '../../../../src/change-requests/core/seeds/manifest.js';
import {
  BENCH_LINE_PREFIX,
  benchEventsOf,
  benchLine,
  causeOf,
  lastVerdict,
} from '../../../../src/run-insights/core/bench/framework/protocol.js';

const GPT = {
  producer: 'codex-p',
  reviewer: 'codex-r',
  repin: ['solution_architect', 'detailed_design'],
  agents: { detailed_design_review_l3: 'claude-r' },
};

describe('the cr-test arguments', () => {
  it('a run: the seed, the stop point, the profile’s pair, repins and per-activity agents, the run id', () => {
    expect(
      driveArgs({
        scenario: 'rogo-mvp-test/x',
        from: 'design_triage',
        stopAfter: 'detailed_design',
        profile: GPT,
        benchRunId: 'bench-1',
      }),
    ).toEqual([
      '--scenario',
      'rogo-mvp-test/x',
      '--from',
      'design_triage',
      '--stop-after',
      'detailed_design',
      '--producer',
      'codex-p',
      '--reviewer',
      'codex-r',
      '--repin',
      'solution_architect',
      '--repin',
      'detailed_design',
      '--agent',
      'detailed_design_review_l3=claude-r',
      '--bench-run',
      'bench-1',
    ]);
  });

  it('no profile: today’s arguments and the run id alone', () => {
    expect(profileArgs(null)).toEqual([]);
    expect(
      driveArgs({
        scenario: 's/x',
        from: 'b',
        stopAfter: 'detailed_design',
        profile: null,
        benchRunId: 'r',
      }),
    ).toEqual([
      '--scenario',
      's/x',
      '--from',
      'b',
      '--stop-after',
      'detailed_design',
      '--bench-run',
      'r',
    ]);
  });

  it('a seed’s run: to the boundary, the woken steps, then the profile (so its intake runs on it)', () => {
    expect(
      seedArgs({
        scenario: 's/x',
        boundary: 'design_triage',
        wake: ['cr_intake'],
        profile: GPT,
        benchRunId: 'r',
      }),
    ).toEqual([
      '--scenario',
      's/x',
      '--until',
      'design_triage',
      '--repin',
      'cr_intake',
      '--producer',
      'codex-p',
      '--reviewer',
      'codex-r',
      '--repin',
      'solution_architect',
      '--repin',
      'detailed_design',
      '--agent',
      'detailed_design_review_l3=claude-r',
      '--bench-run',
      'r',
    ]);
  });
});

function ignore(_line: string): void {
  // The keeper's progress lines are not under test here.
}

function childSaying(verdict: Record<string, unknown> | null, calls: string[][] = []) {
  return (args: string[]) => {
    calls.push(args);
    const tail = verdict === null ? '' : JSON.stringify(verdict, null, 2);
    return Promise.resolve({
      code: 0,
      output: `12:00:00 status: (new) → designing\nCR-21 timing\n${tail}\n`,
    });
  };
}

describe('CrTestDriver', () => {
  const args = {
    scenario: 's/x',
    from: 'b',
    stopAfter: 'detailed_design',
    profile: null,
    benchRunId: 'r',
  };

  it('STOPPED with a CR id is a stopped run', async () => {
    const driver = new CrTestDriver(childSaying({ verdict: 'STOPPED', crId: 'c-1', crNumber: 21 }));
    expect(await driver.drive(args)).toEqual({ kind: 'stopped', crId: 'c-1', crNumber: 21 });
  });

  it('a FAIL carries its typed cause and step; no verdict is untyped', async () => {
    const typed = new CrTestDriver(
      childSaying({
        verdict: 'FAIL',
        reason: 'blocked',
        cause: 'subscription_unavailable',
        step: 'detailed_design',
        crId: 'c-2',
      }),
    );
    expect(await typed.drive(args)).toEqual({
      kind: 'failed',
      reason: 'FAIL — blocked',
      cause: 'subscription_unavailable',
      step: 'detailed_design',
      crId: 'c-2',
    });
    expect(await new CrTestDriver(childSaying(null)).drive(args)).toEqual({
      kind: 'failed',
      reason: 'no verdict',
    });
    // A cause the bench does not know is not trusted as one.
    const odd = await new CrTestDriver(childSaying({ verdict: 'FAIL', cause: 'weather' })).drive(
      args,
    );
    expect(odd).not.toHaveProperty('cause');
  });
});

const MANIFEST = {
  stamp: 'st',
  capturedAt: '2026-11-01T00:00:00Z',
  capturedFrom: { crNumber: 9 },
  repository: { baseSha: 'base', targetBranch: 'main' },
  tip: { sha: 'tip' },
  execution: { cr_intake: { agentId: 'a', harness: 'claude_code', model: 'opus' } },
} as unknown as SeedManifest;

function listing(
  cls: 'fresh' | 'soft' | 'hard',
  manifest: SeedManifest | null = MANIFEST,
): SeedListing {
  return {
    ref: { repo: 'rogo-mvp-test', scenario: 'x', step: 'design_triage' },
    manifest,
    classification: {
      class: cls,
      hard: cls === 'hard' ? ['prompt changed'] : [],
      soft: cls === 'soft' ? ['drift'] : [],
    },
  };
}

function library(sequence: SeedListing[][]): SeedLibrary & { removed: string[] } {
  let at = 0;
  const removed: string[] = [];
  return {
    removed,
    list() {
      const now = sequence[Math.min(at, sequence.length - 1)] ?? [];
      at += 1;
      return Promise.resolve(now);
    },
    remove(repo, scenario, step) {
      removed.push(`${repo}/${scenario}@${step}`);
      return Promise.resolve();
    },
  };
}

const ENSURE = {
  scenario: 'rogo-mvp-test/x',
  boundary: 'design_triage',
  wake: ['cr_intake'],
  profile: null,
  benchRunId: 'r',
};

describe('CrTestSeedKeeper', () => {
  it('reports an unregistered scenario repository before a CR exists', async () => {
    const reason = 'repository "rogo-mvp-test" not registered';
    const keeper = new CrTestSeedKeeper(
      childSaying({ verdict: 'FAIL', cause: 'configuration', reason }),
      library([[]]),
      ignore,
    );
    expect(await keeper.ensure(ENSURE)).toMatchObject({
      kind: 'failed',
      cause: 'configuration',
      reason: expect.stringContaining(reason),
    });
  });

  it('a fresh or soft seed is reused: no child, provenance not built by this run', async () => {
    for (const cls of ['fresh', 'soft'] as const) {
      const calls: string[][] = [];
      const lines: string[] = [];
      const keeper = new CrTestSeedKeeper(
        childSaying(null, calls),
        library([[listing(cls)]]),
        (l) => lines.push(l),
      );
      expect(await keeper.ensure(ENSURE)).toMatchObject({
        kind: 'ready',
        baseSha: 'base',
        tipSha: 'tip',
        provenance: { built: false, stamp: 'st', capturedFromCr: 9 },
      });
      expect(calls).toEqual([]);
      expect(lines[0]).toBe(`rogo-mvp-test/x@design_triage: seed ${cls}`);
    }
  });

  it('a hard-stale seed is removed, then rebuilt by a run to the boundary — never forced', async () => {
    const calls: string[][] = [];
    const lib = library([[listing('hard')], [listing('fresh')]]);
    const keeper = new CrTestSeedKeeper(childSaying({ verdict: 'CAPTURED' }, calls), lib, ignore);
    expect(await keeper.ensure(ENSURE)).toMatchObject({
      kind: 'ready',
      provenance: { built: true },
    });
    expect(lib.removed).toEqual(['rogo-mvp-test/x@design_triage']);
    expect(calls).toEqual([seedArgs(ENSURE)]);
    expect(calls[0]).not.toContain('--from');
  });

  it('a missing seed is built; a capture that fails says why, typed', async () => {
    const built = new CrTestSeedKeeper(
      childSaying({ verdict: 'CAPTURED' }),
      library([[], [listing('fresh')]]),
      ignore,
    );
    expect((await built.ensure(ENSURE)).kind).toBe('ready');
    const refused = new CrTestSeedKeeper(
      childSaying({
        verdict: 'FAIL',
        reason: 'the seed x@design_triage was not written',
        cause: 'seed_refused',
        step: 'design_triage',
      }),
      library([[]]),
      ignore,
    );
    expect(await refused.ensure(ENSURE)).toEqual({
      kind: 'failed',
      reason:
        'the seed rogo-mvp-test/x@design_triage was not captured: the seed x@design_triage was not written',
      cause: 'seed_refused',
      step: 'design_triage',
    });
  });

  it('a library the api would not serve is infrastructure; a seed with no manifest is configuration', async () => {
    const down: SeedLibrary = {
      list: () => Promise.reject(new Error('GET /dev/seeds → 502')),
      remove: () => Promise.resolve(),
    };
    expect(await new CrTestSeedKeeper(childSaying(null), down, ignore).ensure(ENSURE)).toEqual({
      kind: 'failed',
      reason: 'GET /dev/seeds → 502',
      cause: 'infrastructure',
    });
    const bare = new CrTestSeedKeeper(
      childSaying(null),
      library([[listing('fresh', null)]]),
      ignore,
    );
    expect(await bare.ensure(ENSURE)).toMatchObject({ kind: 'failed', cause: 'configuration' });
  });
});

function refusal(argv: string[]): string | null {
  const { values, positionals } = parseDesignBenchArgs(argv);
  return benchArgsRefusal(values, positionals);
}

describe('design:bench flags and exit codes', () => {
  it('today’s flags: --label, --runs, --scenario, --models, --out; --compare takes two labels', () => {
    expect(
      refusal([
        '--',
        '--label',
        'x',
        '--runs',
        '3',
        '--scenario',
        'a/b',
        '--models',
        'gpt',
        '--out',
        '/o',
      ]),
    ).toBeNull();
    expect(refusal(['--compare', 'a', 'b'])).toBeNull();
    expect(refusal(['--compare', 'a'])).toBe('--compare takes two labels: --compare <a> <b>');
    expect(refusal([])).toBe('--label <name> names the run (or --compare <a> <b>)');
    expect(refusal(['--label', 'x', '--runs', '0'])).toBe('--runs takes a positive integer');
    expect(refusal(['--label', 'x', '--runs', '2x'])).toBe('--runs takes a positive integer');
  });

  it('the run’s own: --stack, --run-id, --sha, --build-id, --digest, --working-tree, --reference', () => {
    expect(
      refusal([
        '--label',
        'x',
        '--stack',
        'develop',
        '--run-id',
        'bench-1',
        '--sha',
        'abc',
        '--build-id',
        'b-1',
        '--digest',
        'api=sha256:1',
        '--digest',
        'worker=sha256:2',
        '--working-tree',
        't',
        '--reference',
        'nightly',
      ]),
    ).toBeNull();
    expect(refusal(['--label', 'x', '--stack', 'prod'])).toBe(
      '--stack takes local or develop, not prod',
    );
    expect(refusal(['--label', 'x', '--run-id', '../x'])).toMatch(/--run-id takes/);
    expect(refusal(['--label', 'x', '--digest', 'db=1'])).toMatch(
      /--digest takes api\|web\|worker/,
    );
    expect(digestsOf(['api=sha256:1', 'web=sha256:2'])).toEqual({
      digests: { api: 'sha256:1', web: 'sha256:2' },
    });
  });

  it('a run id is bench-<UTC stamp>-<4 hex>; the exit code follows the verdict', () => {
    expect(newRunId(new Date('2026-11-08T10:11:12.345Z'), () => 0.5)).toBe(
      'bench-20261108T101112-8000',
    );
    expect(EXIT_OF_VERDICT).toEqual({ green: 0, red: 1, skipped: 3, error: 4 });
  });
});

describe('the ROGO-BENCH lines (a parent’s protocol)', () => {
  it('one line per event at the first column, read back in order; anything else ignored', () => {
    const lines = [
      benchLine({ event: 'run', runId: 'r', suite: 'design', stack: 'develop', label: 'l' }),
      '12:00:00 design-bench: cr-test --scenario x',
      benchLine({ event: 'cr', runId: 'r', scenario: 's/x', crId: 'c', crNumber: 5 }),
      `${BENCH_LINE_PREFIX}{not json`,
      `${BENCH_LINE_PREFIX}{"event":"verdict","runId":"r","verdict":"blue","decidedBy":"x","reason":"y"}`,
      `  ${benchLine({ event: 'intake', runId: 'r', scenario: 's/x', intakeId: 'i' })}`,
      benchLine({ event: 'intake', runId: 'r', scenario: 's/x', intakeId: 'i' }),
      benchLine({
        event: 'report',
        runId: 'r',
        json: '/d/bench/r/report.json',
        markdown: '/d/bench/r/report.md',
      }),
      benchLine({ event: 'verdict', runId: 'r', verdict: 'red', decidedBy: 'rule:x', reason: 'y' }),
    ].join('\n');
    expect(benchEventsOf(lines).map((e) => e.event)).toEqual([
      'run',
      'cr',
      'intake',
      'report',
      'verdict',
    ]);
    expect(lines.split('\n')[0]).toBe(
      'ROGO-BENCH {"event":"run","runId":"r","suite":"design","stack":"develop","label":"l"}',
    );
  });

  it('a child’s verdict is the JSON block it printed last; its cause is read only when known', () => {
    const output = [
      'CR-21 timing',
      '{ not json',
      '{',
      '  "verdict": "FAIL",',
      '  "cause": "regression"',
      '}',
      '',
    ].join('\n');
    expect(lastVerdict(output)).toEqual({ verdict: 'FAIL', cause: 'regression' });
    expect(causeOf(lastVerdict(output))).toBe('regression');
    expect(causeOf({ cause: 'weather' })).toBeUndefined();
    expect(causeOf(null)).toBeUndefined();
  });
});
