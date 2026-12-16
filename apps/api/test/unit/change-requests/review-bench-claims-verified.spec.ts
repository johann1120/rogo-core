// `pnpm review:bench -- --check claims-verified` (verified-review-cycle 3.7) on the synthetic corpus
// (review-bench-fixture/) with a fake verifier: registered as a check of claims that reads every
// claim too (`read_all`); the routed run sends only the claims the deterministic checks leave for
// reading, `read_all` sends every one; the score — catches, false flags, an unanswered claim apart,
// and a flip rate per claim kind. And the look-only copy the bench hands the verifier's run: a
// checkout of its own, what changed in it read, and removed.

// Its real-process cases are `review-bench-claims-verified.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).
/* eslint-disable security/detect-non-literal-fs-filename -- the temp folders the spec makes */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { VerifierWiring } from '../../../scripts/review-bench/checks/claims-verified.js';
import { claimsVerifiedCheckWith } from '../../../scripts/review-bench/checks/claims-verified.js';
import { loadCorpus, readDelivered } from '../../../scripts/review-bench/corpus.js';
import { findCheck, loadCheck } from '../../../scripts/review-bench/registry.js';
import { buildReport, renderMarkdown } from '../../../scripts/review-bench/report.js';
import { runBench } from '../../../scripts/review-bench/runner.js';
import { scoreBench } from '../../../scripts/review-bench/score.js';
import type { WorktreeSource } from '../../../scripts/review-bench/worktrees.js';
import type {
  ClaimVerifierRequest,
  ClaimVerifierResult,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'review-bench-fixture');

// The code the synthetic claims are about: `write` runs before `emit` (syn-dd1-k2 says so, and is
// labelled false — but only reading decides an order).
const SOURCE_A =
  "export function run(log) {\n  emit();\n  log.info({ id: 1 }, 'a.done');\n  log.info({}, 'a.start');\n  write();\n}\n";

let worktree: string;

beforeAll(async () => {
  worktree = await mkdtemp(path.join(os.tmpdir(), 'rogo-bench-verified-'));
  await mkdir(path.join(worktree, 'src'), { recursive: true });
  await writeFile(path.join(worktree, 'src/a.ts'), SOURCE_A);
});

afterAll(async () => {
  await rm(worktree, { recursive: true, force: true });
});

// Every design checked against the one folder above.
function source(): WorktreeSource {
  return {
    at: () => Promise.resolve(worktree),
    readAt: () => Promise.resolve(null),
    lastTouching: () => Promise.resolve(null),
    commitsBetween: () => Promise.resolve([]),
    changedFiles: () => Promise.resolve([]),
    close: () => Promise.resolve(),
  };
}

// A fake verifier: what it answers per claim id and call, and every request it was asked.
function fakeWire(
  answer: (claimId: string, call: number) => 'holds' | 'refuted' | 'undeterminable' | null,
): { wire: () => Promise<VerifierWiring>; asked: ClaimVerifierRequest[] } {
  const asked: ClaimVerifierRequest[] = [];
  const calls = new Map<string, number>();
  const verifier = {
    verify(request: ClaimVerifierRequest): Promise<ClaimVerifierResult> {
      asked.push(request);
      return Promise.resolve({
        ok: true,
        verifier: { agent: 'fake', model: 'fake/one', promptVersion: 'claim-verifier@1' },
        verifications: request.items.flatMap((item) => {
          const call = (calls.get(item.claimId) ?? 0) + 1;
          calls.set(item.claimId, call);
          const verdict = answer(item.claimId, call);
          return verdict === null
            ? []
            : [
                {
                  claimId: item.claimId,
                  verdict,
                  answer: 'emit',
                  premises: [],
                  evidence: [{ path: 'src/a.ts', line: 2 }],
                  filesRead: ['src/a.ts'],
                },
              ];
        }),
      });
    },
  };
  return {
    asked,
    wire: () =>
      Promise.resolve({
        verifier,
        takeUsage: () => null,
        close: () => Promise.resolve(),
      }),
  };
}

async function bench(wire: () => Promise<VerifierWiring>, runs: number) {
  const corpus = await loadCorpus(FIXTURE);
  const run = await runBench({
    check: claimsVerifiedCheckWith(wire, {
      budget: { turnsPerClaim: 3, msPerClaim: 1000 },
      attempts: 2,
      concurrency: 2,
    }),
    corpus,
    designs: corpus.designs,
    runs,
    source: source(),
    readDelivered: (design) => readDelivered(corpus.dir, design),
  });
  const score = scoreBench({
    run,
    designs: corpus.designs,
    findings: corpus.findings,
    doerClaims: new Map(),
  });
  return { corpus, run, score };
}

describe('claims-verified in the registry', () => {
  it('is a check of claims that also reads every claim', async () => {
    const check = await loadCheck(findCheck('claims-verified'));
    expect(check.targets).toBe('claims');
    expect(check.readsEvery).toBe(true);
  });
});

describe('claims-verified — routing and score, on a fake verifier', () => {
  it('routed: only the claims left for reading are asked; read_all: every one', async () => {
    const { wire, asked } = fakeWire((claimId) => (claimId === 'syn-dd1-k2' ? 'refuted' : 'holds'));
    const { run, score } = await bench(wire, 1);
    expect(run.modes).toEqual(['labelled', 'read_all']);
    const [routed, all] = run.records;
    // The routed run asked the order claim alone (needs_reading); read_all asked all six, a
    // design's claims in one batch.
    expect(asked.map((request) => request.items.map((item) => item.claimId))).toEqual([
      ['syn-dd1-k2'],
      ['syn-dd1-k1', 'syn-dd1-k2', 'syn-dd1-k3', 'syn-dd1-k4'],
      ['syn-dd2-k1', 'syn-dd2-k2'],
    ]);
    // The verifier never sees a claim's statement; it reads in a look-only copy of the worktree.
    expect(JSON.stringify(asked.map((request) => request.items))).not.toContain('runs before');
    expect(asked[0]?.workspace.cwd).toBe(worktree);
    expect(asked[0]?.workspace.lookOnlyCopy).toBeDefined();

    const routedK2 = routed?.designs[0]?.ok === true ? routed.designs[0].result.items : [];
    expect(routedK2.find((item) => item.id === 'syn-dd1-k2')).toMatchObject({
      verdict: 'flagged',
      call: 'read:refuted',
    });
    // A claim the deterministic check decided is scored as it decided it, not read.
    expect(routedK2.find((item) => item.id === 'syn-dd1-k3')?.call).not.toMatch(/^read:/);
    const allItems = all?.designs[0]?.ok === true ? all.designs[0].result.items : [];
    expect(allItems.every((item) => item.call?.startsWith('read:'))).toBe(true);

    // The V finding on the order claim is caught by reading in both modes.
    for (const mode of score.modes) {
      expect(mode.byClass.V).toMatchObject({ min: 1, max: 1, of: 1 });
    }
  });

  it('read_all: a true claim refuted is a false flag of its kind; a flip is per kind', async () => {
    // syn-dd1-k3 (exists, labelled true) is refuted on its second reading only.
    const { wire } = fakeWire((claimId, call) => {
      if (claimId === 'syn-dd1-k2') return 'refuted';
      if (claimId === 'syn-dd1-k3') return call % 2 === 0 ? 'refuted' : 'holds';
      return 'holds';
    });
    const { run, score, corpus } = await bench(wire, 2);
    const readAll = score.modes.find((mode) => mode.mode === 'read_all');
    const exists = readAll?.kinds?.find((kind) => kind.kind === 'exists');
    const order = readAll?.kinds?.find((kind) => kind.kind === 'order');
    expect(exists).toMatchObject({
      claims: 1,
      labelledTrue: 1,
      trueFlagged: { min: 0, max: 1 },
      flip: { items: 1, flipped: 1, rate: 1 },
    });
    expect(order).toMatchObject({
      labelledFalse: 1,
      falseFlagged: { min: 1, max: 1 },
      flip: { flipped: 0, rate: 0 },
    });
    const markdown = renderMarkdown(
      buildReport({
        description: 'claims-verified',
        date: '2026-11-04',
        designFilter: null,
        corpus,
        run,
        score,
      }),
    );
    expect(markdown).toContain('## Per claim kind (read_all)');
    expect(markdown).toMatch(/\| exists \| 1 \(1 \/ 0\) \| 0–1 \|/);
  });

  it('a claim left unanswered after every attempt is not checked, and said so', async () => {
    const { wire, asked } = fakeWire((claimId) => (claimId === 'syn-dd1-k2' ? null : 'holds'));
    const { run } = await bench(wire, 1);
    const routed = run.records[0]?.designs[0];
    const item =
      routed?.ok === true ? routed.result.items.find((one) => one.id === 'syn-dd1-k2') : undefined;
    expect(item).toMatchObject({ verdict: 'not_checked', call: 'unavailable:omitted' });
    // Asked twice in the routed run: the second attempt asks what the first left out.
    const routedAsks = asked.filter(
      (request) => request.items.length === 1 && request.items[0]?.claimId === 'syn-dd1-k2',
    );
    expect(routedAsks.length).toBeGreaterThanOrEqual(2);
    expect(routed?.ok === true ? routed.result.notes.join('\n') : '').toMatch(
      /left syn-dd1-k2 out/,
    );
  });
});
