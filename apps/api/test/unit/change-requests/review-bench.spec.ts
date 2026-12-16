// `pnpm review:bench`'s parts on a synthetic corpus (review-bench-fixture/) and a pure fake check
// (_plans/design-review-rework/verified-review-cycle.md 0.3): the corpus read in the README's
// format; the registry; a run recorded per design, a failed design recorded and the rest run; the
// score — caught by class, "no claim stated" apart from "missed", false flags per mode, the flip
// rate, the doer-claims mode with none stated; and the report's Scoreboard rows. The checks on
// today's mechanism are the operator's to run (`--check gate-today`, `--check judge-today`).

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type {
  BenchCheck,
  CheckedItem,
  DesignCheckResult,
  DesignInput,
} from '../../../scripts/review-bench/check.js';
import { stateless } from '../../../scripts/review-bench/check.js';
import type { BenchClaim, LoadedCorpus } from '../../../scripts/review-bench/corpus.js';
import {
  consistencyProblems,
  crDirOf,
  doerClaimsOf,
  loadCorpus,
  readDelivered,
} from '../../../scripts/review-bench/corpus.js';
import {
  CHECKS,
  findCheck,
  loadCheck,
  UnknownCheckError,
} from '../../../scripts/review-bench/registry.js';
import {
  buildReport,
  corpusTagOf,
  renderMarkdown,
  reportPaths,
  SCOREBOARD_ROWS,
} from '../../../scripts/review-bench/report.js';
import type { BenchRun, RunRecord } from '../../../scripts/review-bench/runner.js';
import { modesFor, runBench } from '../../../scripts/review-bench/runner.js';
import { flipsOf, scoreBench } from '../../../scripts/review-bench/score.js';
import type { WorktreeSource } from '../../../scripts/review-bench/worktrees.js';
import { parseBenchArgs, selectDesigns, UsageError } from '../../../scripts/review-bench.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'review-bench-fixture');

// A worktree source that checks nothing out: each SHA its own made-up folder, counted.
function fakeSource(failing: readonly string[] = []): WorktreeSource & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    at(sha) {
      asked.push(sha);
      return failing.includes(sha)
        ? Promise.reject(new Error(`commit ${sha} is not in the repo`))
        : Promise.resolve(`/scratch/${sha}`);
    },
    readAt: () => Promise.resolve(null),
    lastTouching: () => Promise.resolve(null),
    commitsBetween: () => Promise.resolve([]),
    changedFiles: () => Promise.resolve([]),
    close: () => Promise.resolve(),
  };
}

// A pure check that flags what `flags` says for the run it is in (counted per design it sees).
function fakeCheck(
  targets: BenchCheck['targets'],
  flags: (input: DesignInput, run: number) => { flagged: string[]; clear: string[] },
  usage: DesignCheckResult['usage'] = null,
): BenchCheck {
  const seen = new Map<string, number>();
  return {
    name: 'fake',
    description: 'a fake check',
    targets,
    open: () =>
      Promise.resolve(
        stateless((input) => {
          const key = `${input.claimSource ?? 'delivered'}:${input.design.id}`;
          const run = (seen.get(key) ?? 0) + 1;
          seen.set(key, run);
          const { flagged, clear } = flags(input, run);
          const kind: CheckedItem['kind'] = targets === 'obligations' ? 'obligation' : 'claim';
          return Promise.resolve({
            items: [
              ...flagged.map((id) => ({ kind, id, verdict: 'flagged' as const })),
              ...clear.map((id) => ({ kind, id, verdict: 'clear' as const })),
            ],
            refusals: [],
            usage,
            notes: [],
          });
        }),
      ),
  };
}

async function bench(
  check: BenchCheck,
  options: { runs?: number; failing?: string[]; corpus?: LoadedCorpus } = {},
): Promise<{ run: BenchRun; corpus: LoadedCorpus; source: ReturnType<typeof fakeSource> }> {
  const corpus = options.corpus ?? (await loadCorpus(FIXTURE));
  const source = fakeSource(options.failing);
  const run = await runBench({
    check,
    corpus,
    designs: corpus.designs,
    runs: options.runs ?? 1,
    source,
    readDelivered: (design) => readDelivered(corpus.dir, design),
  });
  return { run, corpus, source };
}

function score(run: BenchRun, corpus: LoadedCorpus, doer = new Map<string, BenchClaim[]>()) {
  return scoreBench({ run, designs: corpus.designs, findings: corpus.findings, doerClaims: doer });
}

// A design the check ran on, flagging the claims named.
function claimOutcome(designId: string, flagged: string[]) {
  return {
    designId,
    ok: true as const,
    wallMs: 5,
    result: {
      items: flagged.map((id) => ({ kind: 'claim' as const, id, verdict: 'flagged' as const })),
      refusals: [],
      usage: null,
      notes: [],
    },
  };
}

describe('review-bench corpus', () => {
  it("reads the README's format: designs, findings, labelled claims", async () => {
    const corpus = await loadCorpus(FIXTURE);
    expect(corpus.designs.map((design) => design.id)).toEqual(['syn-dd1', 'syn-dd2']);
    expect(corpus.findings).toHaveLength(4);
    expect(corpus.designs[0]?.claims.map((claim) => [claim.id, claim.label])).toEqual([
      ['syn-dd1-k1', false],
      ['syn-dd1-k2', false],
      ['syn-dd1-k3', true],
      ['syn-dd1-k4', true],
    ]);
    expect(corpus.problems).toEqual([]);
    expect(corpus.designs.map((design) => crDirOf(design))).toEqual([
      '_rogo/change-requests/CR-901-synthetic',
      '_rogo/change-requests/CR-902-synthetic',
    ]);
  });

  it('names what does not hold together, and still loads', async () => {
    const corpus = await loadCorpus(FIXTURE);
    const [finding] = corpus.findings;
    if (finding === undefined) throw new Error('the fixture has findings');
    expect(
      consistencyProblems(corpus.designs, [
        finding,
        finding,
        { ...finding, id: 'x-1', designId: 'nope' },
        { ...finding, id: 'x-2', claimIds: ['syn-dd1-k9'] },
      ]),
    ).toEqual([
      'finding syn1-r1-c1 is listed twice',
      'finding x-1 names design nope, which the index lacks',
      'finding x-2 names claim syn-dd1-k9, not in claims/syn-dd1.json',
    ]);
  });

  it('reads no doer claims off a delivery without them, and the well-shaped ones off one with them', () => {
    expect(doerClaimsOf({ depth: 'full' })).toEqual([]);
    const claim = {
      id: 'c1',
      kind: 'exists',
      statement: 's',
      subject: { path: 'src/a.ts' },
      locators: [],
      expected: true,
    };
    expect(doerClaimsOf({ claims: [claim, { id: 'bad' }] })).toEqual([claim]);
  });
});

describe('review-bench registry', () => {
  it('finds a check by name and names the known ones otherwise', () => {
    expect(findCheck('gate-today').name).toBe('gate-today');
    expect(() => findCheck('nope')).toThrow(UnknownCheckError);
    expect(() => findCheck('nope')).toThrow(
      /known: gate-today, gate-today-hld, claims-deterministic/,
    );
    expect(new Set(CHECKS.map((entry) => entry.name)).size).toBe(CHECKS.length);
  });

  it('adds a check by one entry, and refuses an entry whose module names another check', async () => {
    const fake = fakeCheck('obligations', () => ({ flagged: [], clear: [] }));
    const entries = [{ name: 'fake', description: 'd', load: () => Promise.resolve(fake) }];
    expect(await loadCheck(findCheck('fake', entries))).toBe(fake);
    await expect(
      loadCheck({ name: 'other', description: 'd', load: () => Promise.resolve(fake) }),
    ).rejects.toThrow(/loaded a check named 'fake'/);
  });

  it('loads claims-deterministic as a check of claims', async () => {
    const check = await loadCheck(findCheck('claims-deterministic'));
    expect(check.targets).toBe('claims');
  });

  // `judge-today` went with the obligation judge (verified-review-cycle 11.4).
  it("loads today's gate as a check of obligations; the judge's check is gone", async () => {
    const check = await loadCheck(findCheck('gate-today'));
    expect(check.targets).toBe('obligations');
    expect(() => findCheck('judge-today')).toThrow(UnknownCheckError);
  });

  // design-levels-adoption 0.5: the architect's gate has a score of its own.
  it("loads the high-level design's gate as a check of obligations of its own name", async () => {
    const check = await loadCheck(findCheck('gate-today-hld'));
    expect(check.name).toBe('gate-today-hld');
    expect(check.targets).toBe('obligations');
    expect(check.description).toMatch(/solution_architect/);
  });
});

describe('review-bench run and score — a check of obligations', () => {
  it('scores caught by class, keeps a finding naming no obligation apart from a miss, and counts false flags', async () => {
    const check = fakeCheck(
      'obligations',
      (input) =>
        input.design.id === 'syn-dd1'
          ? { flagged: ['doc.a#1', 'doc.z#9'], clear: ['doc.a#2'] }
          : { flagged: [], clear: [] },
      { inputTokens: 100, outputTokens: 20, costUsd: 0.01, calls: 2 },
    );
    const { run, corpus, source } = await bench(check);
    expect(source.asked).toEqual([
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    ]);
    const result = score(run, corpus);
    const [only] = result.perRun;
    expect(only?.findings.map((finding) => [finding.findingId, finding.status])).toEqual([
      ['syn1-r1-c1', 'caught'],
      ['syn1-r1-c2', 'missed'],
      ['syn1-r1-c3', 'no_target'],
      ['syn2-r2-c1', 'not_reached'],
    ]);
    expect(only?.byClass).toEqual({
      M: { caught: 1, of: 1 },
      V: { caught: 0, of: 1 },
      K: { caught: 0, of: 1 },
      X: { caught: 0, of: 0 },
      D: { caught: 0, of: 1 },
    });
    expect(only?.falseFlags).toEqual([{ designId: 'syn-dd1', kind: 'obligation', id: 'doc.z#9' }]);
    expect(only?.usage).toEqual({ inputTokens: 200, outputTokens: 40, costUsd: 0.02, calls: 4 });
    expect(result.modes[0]?.perDesign.tokens).toBe(120);
  });

  it('records a design that cannot be run and runs the rest', async () => {
    const check = fakeCheck('obligations', () => ({ flagged: ['doc.a#1'], clear: [] }));
    const { run, corpus } = await bench(check, {
      failing: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
    });
    const [only] = score(run, corpus).perRun;
    expect(only?.designsRun).toBe(1);
    expect(only?.designsFailed).toEqual([
      {
        designId: 'syn-dd2',
        error: 'commit bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb is not in the repo',
      },
    ]);
    expect(only?.findings.find((finding) => finding.findingId === 'syn2-r2-c1')?.status).toBe(
      'not_run',
    );
  });

  it('measures the flip rate across runs: an item whose verdict changes, or that goes absent', async () => {
    const check = fakeCheck('obligations', (input, run) =>
      input.design.id === 'syn-dd1'
        ? {
            flagged: run === 2 ? ['doc.a#1', 'doc.a#2'] : ['doc.a#1'],
            clear: run === 2 ? [] : ['doc.a#2'],
          }
        : { flagged: [], clear: run === 3 ? [] : ['doc.b#1'] },
    );
    const { run, corpus } = await bench(check, { runs: 3 });
    const flip = score(run, corpus).modes[0]?.flip;
    expect(flip).toMatchObject({ runs: 3, items: 3, flipped: 2 });
    expect(flip?.rate).toBeCloseTo(2 / 3);
    expect(flip?.flippedItems.map((item) => [item.id, item.calls])).toEqual([
      ['doc.a#2', ['clear', 'flagged', 'clear']],
      ['doc.b#1', ['clear', 'clear', 'absent']],
    ]);
    expect(score(run, corpus).modes[0]?.caught).toMatchObject({ min: 1, max: 2 });
  });

  it('has no flip rate from one run', () => {
    const records: RunRecord[] = [
      {
        run: 1,
        mode: 'delivered',
        designs: [
          {
            designId: 'syn-dd1',
            ok: true,
            wallMs: 1,
            result: { items: [], refusals: [], usage: null, notes: [] },
          },
        ],
      },
    ];
    expect(flipsOf('delivered', records)).toMatchObject({ items: 0, rate: null });
  });
});

describe('review-bench run and score — a check of claims', () => {
  it('runs on the labelled claims only while no delivery carries a doer claim, and says so', async () => {
    expect(modesFor({ targets: 'obligations' }, [{ count: 3 }])).toEqual({
      modes: ['delivered'],
      skippedModes: [],
    });
    expect(modesFor({ targets: 'claims' }, [{ count: 0 }, { count: 2 }]).modes).toEqual([
      'labelled',
      'doer',
    ]);
    const check = fakeCheck('claims', (input) => ({
      flagged: input.design.id === 'syn-dd1' ? ['syn-dd1-k1', 'syn-dd1-k3'] : [],
      clear: input.claims
        .map((claim) => claim.id)
        .filter((id) => id !== 'syn-dd1-k1' && id !== 'syn-dd1-k3'),
    }));
    const { run, corpus } = await bench(check);
    expect(run.modes).toEqual(['labelled']);
    expect(run.skippedModes).toEqual([
      {
        mode: 'doer',
        reason: 'no delivery carries a doer-written claim (0 in 2 deliveries; Phase 1 adds them)',
      },
    ]);
    const [labelled] = score(run, corpus).perRun;
    expect(labelled?.findings.map((finding) => [finding.findingId, finding.status])).toEqual([
      ['syn1-r1-c1', 'caught'],
      ['syn1-r1-c2', 'missed'],
      // An omission: no claim was stated, which no check of claims can refute.
      ['syn1-r1-c3', 'no_target'],
      ['syn2-r2-c1', 'missed'],
    ]);
    expect(labelled?.falseFlags.map((flag) => flag.id)).toEqual(['syn-dd1-k3']);
    expect(labelled?.labelledCorrect).toBe(3);
    const report = buildReport({
      description: 'A fake check',
      date: '2026-11-04',
      designFilter: null,
      corpus,
      run,
      score: score(run, corpus),
    });
    expect(report.scoreboard[0]?.value).toContain('doer: no delivery carries a doer-written claim');
    expect(report.scoreboard[1]?.value).toContain('labelled: 1 of 3 labelled-correct');
  });

  it('scores the claims a doer wrote by their subject: caught, not stated, and unlabelled flags', async () => {
    const corpus = await loadCorpus(FIXTURE);
    const doer: BenchClaim[] = [
      // Matches the false labelled syn-dd1-k1 (fields, src/a.ts, a.done).
      {
        id: 'd1',
        kind: 'fields',
        statement: 's',
        subject: { path: 'src/a.ts', symbol: 'a.done' },
        locators: [],
        expected: ['id'],
      },
      // Matches the true labelled syn-dd1-k3.
      {
        id: 'd2',
        kind: 'exists',
        statement: 's',
        subject: { path: 'src/a.ts', symbol: 'a.start' },
        locators: [],
        expected: true,
      },
      // Matches no labelled claim.
      {
        id: 'd3',
        kind: 'area',
        statement: 's',
        subject: { path: 'src/b.ts' },
        locators: [],
        expected: 'api',
      },
    ];
    const run: BenchRun = {
      check: 'fake',
      targets: 'claims',
      runs: 1,
      modes: ['doer'],
      skippedModes: [],
      doerClaims: [
        { designId: 'syn-dd1', count: 3 },
        { designId: 'syn-dd2', count: 0 },
      ],
      records: [
        {
          run: 1,
          mode: 'doer',
          designs: [claimOutcome('syn-dd1', ['d1', 'd2', 'd3']), claimOutcome('syn-dd2', [])],
        },
      ],
      startedAt: '2026-11-04T00:00:00.000Z',
      finishedAt: '2026-11-04T00:00:01.000Z',
    };
    const [doerScore] = score(run, corpus, new Map([['syn-dd1', doer]])).perRun;
    expect(doerScore?.findings.map((finding) => [finding.findingId, finding.status])).toEqual([
      ['syn1-r1-c1', 'caught'],
      // syn-dd1-k2 is an `order` claim on src/a.ts; the doer stated none.
      ['syn1-r1-c2', 'not_stated'],
      ['syn1-r1-c3', 'no_target'],
      ['syn2-r2-c1', 'not_stated'],
    ]);
    expect(doerScore?.falseFlags.map((flag) => flag.id)).toEqual(['d2']);
    expect(doerScore?.unlabelledFlags).toBe(1);
  });
});

describe('review-bench report', () => {
  it("writes exactly the plan's bench rows, and names a partial run apart", async () => {
    const check = fakeCheck('obligations', () => ({ flagged: ['doc.a#1'], clear: [] }));
    const { run, corpus } = await bench(check);
    const report = buildReport({
      description: 'A fake check',
      date: '2026-11-04',
      designFilter: null,
      corpus,
      run,
      score: score(run, corpus),
    });
    expect(report.scoreboard.map((row) => row.metric)).toEqual([
      SCOREBOARD_ROWS.caught,
      SCOREBOARD_ROWS.falseFlags,
      SCOREBOARD_ROWS.flip,
      SCOREBOARD_ROWS.cost,
    ]);
    expect(report.scoreboard.map((row) => row.value)).toEqual([
      // doc.a#2 and doc.b#1 are never judged; doc.a#1 on syn-dd2 is a flag no finding there names.
      '1 of 4 (M 1/1 · V 0/1 · K 0/1 · X 0/0 · D 0/1) — not reached 2, names no obligation 1',
      'n/a (judges obligations, not claims); 1 flag(s) on obligations no finding names',
      'n/a: 1 run (needs --runs 2 or more)',
      expect.stringMatching(/^no model call; \d+\.\d s$/),
    ]);
    const markdown = renderMarkdown(report);
    const tableRows = markdown.split('\n').filter((line) => line.startsWith('| Bench:'));
    expect(tableRows.map((line) => line.split(' | ')[0]?.slice(2))).toEqual(
      Object.values(SCOREBOARD_ROWS),
    );
    expect(markdown).toContain('Doer-written claims: 0 in 2 deliveries — none is stated today');
    expect(reportPaths('/out', 'gate-today', '2026-11-04', null).json).toBe(
      '/out/gate-today/2026-11-04.json',
    );
    expect(reportPaths('/out', 'judge-today', '2026-11-04', ['cr15-dd1']).md).toBe(
      '/out/judge-today/2026-11-04--cr15-dd1.md',
    );
    // Another corpus than the fixture's (`--corpus`) writes beside, never over, the fixture's.
    expect(reportPaths('/out', 'claims-deterministic', '2026-11-05', null, 'hld').json).toBe(
      '/out/claims-deterministic-hld/2026-11-05.json',
    );
    expect(corpusTagOf('/f/review-bench', '/f/review-bench')).toBeNull();
    expect(corpusTagOf('/f/review-bench-release-plan', '/f/review-bench')).toBe('release-plan');
    expect(corpusTagOf('/elsewhere/mine/', '/f/review-bench')).toBe('mine');
  });
});

describe('review-bench arguments', () => {
  it("reads the flags after pnpm's `--`, with the env as fallback", () => {
    const args = parseBenchArgs(
      ['--', '--check', 'judge-today', '--runs', '5', '--design', 'a,b', '--design', 'c'],
      { ROGO_BENCH_REPO: '/mirror.git', ROGO_BENCH_OUT: '/staging' },
    );
    expect(args).toMatchObject({
      check: 'judge-today',
      runs: 5,
      designs: ['a', 'b', 'c'],
      repo: '/mirror.git',
      out: '/staging',
    });
    expect(
      parseBenchArgs(['--check', 'gate-today', '--out', '/mine'], { ROGO_BENCH_OUT: '/x' }).out,
    ).toBe('/mine');
  });

  it('refuses a missing check, a bad run count, a stray flag and an unknown design', async () => {
    expect(() => parseBenchArgs([])).toThrow(UsageError);
    expect(() => parseBenchArgs(['--check', 'x', '--runs', '0'])).toThrow(/--runs/);
    expect(() => parseBenchArgs(['--check', 'x', '--bogus'])).toThrow(UsageError);
    const corpus = await loadCorpus(FIXTURE);
    expect(selectDesigns(corpus, ['syn-dd2']).map((design) => design.id)).toEqual(['syn-dd2']);
    expect(() => selectDesigns(corpus, ['nope'])).toThrow(/no corpus design nope/);
  });
});
