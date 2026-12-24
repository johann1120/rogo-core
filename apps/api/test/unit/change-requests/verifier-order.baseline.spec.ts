// developer-loop-speed-and-judge-convergence 0.2 — the BASELINE of `CompletionVerifier.finding`
// (`completion/verifier.ts` `finding`). The developer's I/O checks run in turn — its own
// `RepoChecksPassCheck` (`activities/developer/contract.ts` `ioCompletionChecks`), then its
// documents' scripts (`activityIoCompletionChecks`, `completion/ready-for-review.ts`) — the first
// finding is the one returned, and nothing after it is asked.
//
// The obligation judge, which ran last in this chain, is retired (verified-review-cycle 11.4): the
// chain is the two checks, in order. That a pure check finding first asks no I/O check, and that a
// throwing check is reported unavailable while the rest still run, is completion-checks.spec.ts's.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { WORK_REPORTED_CHECK_ID } from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import {
  type AsyncCompletionCheck,
  activityIoCompletionChecks,
  type CompletionContext,
  type CompletionFinding,
  CompletionVerifier,
  type CompletionWorkspace,
  DOCUMENT_SCRIPTS_CHECK_ID,
  listStructuredContracts,
  resetStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';

const REPO_CHECKS = 'developer.repo-checks-pass';
const SUBMIT = 'submit_file_changes';

function ctx(overrides: Partial<CompletionContext> = {}): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'developer',
    submitTool: SUBMIT,
    // An accepted submission: every base (pure) check passes, so the I/O checks are reached.
    submitted: {},
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted the change.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    ...overrides,
  };
}

function verificationOf(result: VerificationResult): CompletionWorkspace['verification'] {
  return () => Promise.resolve(result);
}

const FAILING: VerificationResult = {
  packageManager: 'pnpm',
  checks: [
    { command: 'pnpm lint', ok: false, exitCode: 1, outputTail: 'error  no-unused-vars' },
  ] as VerificationResult['checks'],
};

type Outcome = 'finds' | 'passes' | 'throws';

// The order the calls were made in, and one spy per check id.
interface Spies {
  readonly calls: string[];
  spy(id: string): ReturnType<typeof vi.fn>;
}

// A fake per id, in the order given, each recording its call and answering `outcomes[id]`.
function fakes(
  ids: readonly string[],
  outcomes: ReadonlyMap<string, Outcome>,
): { checks: AsyncCompletionCheck[]; spies: Spies } {
  const calls: string[] = [];
  const byId = new Map<string, ReturnType<typeof vi.fn>>();
  const checks = ids.map((id): AsyncCompletionCheck => {
    const spy = vi.fn((): Promise<CompletionFinding | null> => {
      calls.push(id);
      const outcome = outcomes.get(id) ?? 'passes';
      if (outcome === 'finds') return Promise.resolve({ checkId: id, message: `fix ${id}` });
      if (outcome === 'throws') return Promise.reject(new Error(`${id} could not run`));
      return Promise.resolve(null);
    });
    byId.set(id, spy);
    return { id, timeoutMs: null, check: spy };
  });
  const spy = (id: string): ReturnType<typeof vi.fn> => {
    const found = byId.get(id);
    if (found === undefined) throw new Error(`no fake for ${id}`);
    return found;
  };
  return { checks, spies: { calls, spy } };
}

const workspace: CompletionWorkspace = {
  verification: verificationOf({ packageManager: 'pnpm', checks: [] }),
};

describe('CompletionVerifier.finding — the developer’s I/O check order (baseline)', () => {
  let developer: StructuredContract;
  // The developer's I/O chain as the headless host composes it.
  let chain: string[];

  beforeEach(() => {
    resetStructuredContracts();
    registerActivityContracts();
    const found = listStructuredContracts().find((c) => c.activityType === 'developer');
    if (found === undefined) throw new Error('no developer contract');
    developer = found;
    chain = activityIoCompletionChecks(developer).map((check) => check.id);
  });
  afterEach(() => {
    resetStructuredContracts();
  });

  it('the chain is the reported work, the repo checks, then the document scripts — no judge', () => {
    expect(chain).toStrictEqual([WORK_REPORTED_CHECK_ID, REPO_CHECKS, DOCUMENT_SCRIPTS_CHECK_ID]);
    expect(activityIoCompletionChecks(developer)[1]).toBeInstanceOf(RepoChecksPassCheck);
  });

  it('repo checks find: their finding is returned, and the scripts are never asked', async () => {
    const { checks, spies } = fakes(chain, new Map<string, Outcome>([[REPO_CHECKS, 'finds']]));
    const verifier = new CompletionVerifier({ activity: { ioChecks: checks } });
    const finding = await verifier.finding(ctx(), workspace);
    expect(finding?.checkId).toBe(REPO_CHECKS);
    expect(spies.calls).toStrictEqual([WORK_REPORTED_CHECK_ID, REPO_CHECKS]);
    expect(spies.spy(DOCUMENT_SCRIPTS_CHECK_ID)).not.toHaveBeenCalled();
  });

  it('repo checks find while the scripts would too: the repo finding wins', async () => {
    const { checks, spies } = fakes(
      chain,
      new Map<string, Outcome>([
        [REPO_CHECKS, 'finds'],
        [DOCUMENT_SCRIPTS_CHECK_ID, 'finds'],
      ]),
    );
    const verifier = new CompletionVerifier({ activity: { ioChecks: checks } });
    expect((await verifier.finding(ctx(), workspace))?.checkId).toBe(REPO_CHECKS);
    expect(spies.spy(DOCUMENT_SCRIPTS_CHECK_ID)).not.toHaveBeenCalled();
  });

  it('repo checks pass, scripts find: the scripts’ finding is returned', async () => {
    const { checks, spies } = fakes(
      chain,
      new Map<string, Outcome>([[DOCUMENT_SCRIPTS_CHECK_ID, 'finds']]),
    );
    const verifier = new CompletionVerifier({ activity: { ioChecks: checks } });
    expect((await verifier.finding(ctx(), workspace))?.checkId).toBe(DOCUMENT_SCRIPTS_CHECK_ID);
    expect(spies.calls).toStrictEqual([
      WORK_REPORTED_CHECK_ID,
      REPO_CHECKS,
      DOCUMENT_SCRIPTS_CHECK_ID,
    ]);
  });

  it('every check passes: null, each asked once, in order', async () => {
    const { checks, spies } = fakes(chain, new Map());
    const verifier = new CompletionVerifier({ activity: { ioChecks: checks } });
    expect(await verifier.finding(ctx(), workspace)).toBeNull();
    expect(spies.calls).toStrictEqual(chain);
    for (const id of chain) expect(spies.spy(id)).toHaveBeenCalledTimes(1);
  });

  it('the real chain: a failing repo check is the finding, and no script is run', async () => {
    const verification = vi.fn(verificationOf(FAILING));
    const runScript = vi.fn();
    const readFiles = vi.fn();
    const real: CompletionWorkspace = { verification, runScript, readFiles };
    const verifier = new CompletionVerifier({
      activity: { ioChecks: activityIoCompletionChecks(developer) },
    });
    const finding = await verifier.finding(ctx(), real);
    expect(finding?.checkId).toBe(REPO_CHECKS);
    expect(finding?.message).toContain('pnpm lint (exit 1)');
    expect(verification).toHaveBeenCalledTimes(1);
    expect(runScript).not.toHaveBeenCalled();
    expect(readFiles).not.toHaveBeenCalled();
  });
});
