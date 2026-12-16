// verified-review-cycle 3.1, 3.2, 3.4 — the claim verifier as a completion check: every claim of an
// accepted submission gets a verdict on the run's record; a claim the deterministic checks leave to
// reading (`order`) goes to the reading verifier through the workspace; a verdict stands while its
// inputs are unchanged; a refutation is told once, counter-evidence re-runs it, and a refutation
// that still stands offers the person's ask. No silent skip: every failure has its stated outcome.
// On a fake workspace (files in memory) and a fake verifier behind it.

import type { Claim } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import {
  CLAIM_VERIFIER_CHECK_ID,
  CLAIM_VERIFIER_MAX_ITEMS_PER_CALL,
  ClaimVerifierNoWorkspaceError,
  ClaimVerifierUnavailableError,
  claimDisputeHeld,
  claimVerifierCheckOf,
} from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import type {
  CompletionContext,
  CompletionWorkspace,
  WorkspaceClaimVerifyRequest,
} from '../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import { activityIoCompletionChecks } from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import { CompletionVerifier } from '../../../src/change-requests/core/structured-contract/completion/verifier.js';
import {
  CLAIM_NOT_VERIFIED,
  createValidationRecordStore,
  deliveredClaimVerdicts,
  type ValidationRecordStore,
  withClaimExchange,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import type {
  ClaimVerification,
  ClaimVerifierResult,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';

// The reading machinery, for a kind the bench admitted to reading (3.3): every kind is admitted
// here; the list and its routing are `claim-reading-admission.spec.ts`'s.
vi.mock(
  '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readingAdmitted: () => true,
  }),
);

const SUBJECT = 'src/trace/recordAgentTrace.ts';
const CALLEE = 'src/trace/requests.ts';

const ORDER: Claim = {
  id: 'k1',
  kind: 'order',
  statement: '`recordTurns` runs before `recordRequests`.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: ['recordTurns', 'recordRequests'],
};
const EXISTS: Claim = {
  id: 'k2',
  kind: 'exists',
  statement: '`recordAgentTrace` is declared in the trace module.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: true,
};

const CONTRACT = {
  activityType: 'detailed_design',
  reviewProtocol: { side: 'doer', claimsOf: (payload: { claims: Claim[] }) => payload.claims },
} as never;

function files(): Map<string, string> {
  return new Map([
    [
      SUBJECT,
      'export async function recordAgentTrace(run) {\n  await recordRequests(run);\n  await recordTurns(run);\n}\n',
    ],
    [CALLEE, 'export async function recordRequests() {}\n'],
  ]);
}

// The verifier's answer per claim id; the workspace records what it was asked.
type Answer = Partial<ClaimVerification> & Pick<ClaimVerification, 'verdict'>;

function workspaceOf(
  repo: Map<string, string>,
  answers: (
    request: WorkspaceClaimVerifyRequest,
  ) => ClaimVerifierResult | Promise<ClaimVerifierResult>,
  over: { [K in keyof CompletionWorkspace]?: CompletionWorkspace[K] | undefined } = {},
): { workspace: CompletionWorkspace; asked: WorkspaceClaimVerifyRequest[] } {
  const asked: WorkspaceClaimVerifyRequest[] = [];
  const workspace: CompletionWorkspace = {
    verification: () => Promise.reject(new Error('not used')),
    readFiles: (paths) =>
      Promise.resolve(
        paths.map((path) => {
          const content = repo.get(path);
          return content === undefined
            ? { path, content: null, notChecked: 'absent' as const }
            : { path, content };
        }),
      ),
    verifyClaims: async (request) => {
      asked.push(request);
      return await answers(request);
    },
  };
  // An override of `undefined` takes the method away: the workspace offers none.
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) Reflect.deleteProperty(workspace, key);
    else Reflect.set(workspace, key, value);
  }
  return { workspace, asked };
}

const VERIFIER = {
  agent: 'headless-codex-gpt-6-1-sol',
  model: 'codex/gpt-6.1',
  promptVersion: 'claim-verifier@1',
};

function answering(by: Readonly<Record<string, Answer>>) {
  return (request: WorkspaceClaimVerifyRequest): ClaimVerifierResult => ({
    ok: true,
    verifier: VERIFIER,
    verifications: request.items.flatMap((item) => {
      const one = by[item.claimId];
      return one === undefined
        ? []
        : [
            {
              claimId: item.claimId,
              answer: 'recordRequests',
              premises: [],
              evidence: [{ path: SUBJECT, line: 2, found: 'await recordRequests(run)' }],
              filesRead: [SUBJECT, CALLEE],
              ...one,
            },
          ];
    }),
  });
}

function ctx(claims: Claim[], extra: Record<string, unknown> = {}): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'detailed_design',
    submitTool: 'mcp__rogo_detailed_design__submit_detailed_design',
    submitted: { claims, ...extra },
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    limits: { ...defaultHeadlessRunCaps(), claimVerifierAttempts: 2 },
  };
}

function setup(canAskPerson = false): {
  store: ValidationRecordStore;
  check: NonNullable<ReturnType<typeof claimVerifierCheckOf>>;
} {
  const store = createValidationRecordStore({ activityRecordId: 'ar-1', state: {} });
  const check = claimVerifierCheckOf(CONTRACT, { validation: store, canAskPerson });
  if (check === null) throw new Error('no check');
  return { store, check };
}

describe('which contracts take it', () => {
  it('a doer whose adapter states claims; nothing for any other — its I/O checks unchanged', () => {
    expect(claimVerifierCheckOf(CONTRACT)).not.toBeNull();
    expect(claimVerifierCheckOf({ activityType: 'developer' })).toBeNull();
    expect(
      claimVerifierCheckOf({ reviewProtocol: { side: 'doer' } as never, activityType: 'release' }),
    ).toBeNull();
    expect(activityIoCompletionChecks({ activityType: 'developer' })).toEqual([]);
    expect(activityIoCompletionChecks(CONTRACT).map((check) => check.id)).toEqual([
      CLAIM_VERIFIER_CHECK_ID,
    ]);
  });
});

describe('the verdict record', () => {
  it('settles a deterministic claim without the verifier, and sends `order` to reading', async () => {
    const { store, check } = setup();
    const { workspace, asked } = workspaceOf(
      files(),
      answering({ k1: { verdict: 'holds', answer: 'recordTurns' } }),
    );
    expect(await check.check(ctx([ORDER, EXISTS]), workspace)).toBeNull();
    expect(asked.map((request) => request.items.map((item) => item.claimId))).toEqual([['k1']]);
    const verdicts = store.read().claimVerdicts ?? [];
    expect(verdicts.map((v) => [v.claimId, v.method, v.verdict])).toEqual([
      ['k2', 'deterministic', 'holds'],
      ['k1', 'reading', 'holds'],
    ]);
    const reading = verdicts.find((v) => v.claimId === 'k1');
    expect(reading?.verifier).toEqual(VERIFIER);
    // Every file it read is an input: the subject and the callee it traced.
    expect(reading?.reads.map((read) => read.path)).toEqual([SUBJECT, CALLEE]);
    // The verifier is never handed the claim's statement.
    expect(JSON.stringify(asked[0]?.items)).not.toContain('runs before');
  });

  it('an unchanged digest is not verified again, and a reply changes nothing', async () => {
    const { check } = setup();
    const { workspace, asked } = workspaceOf(files(), answering({ k1: { verdict: 'holds' } }));
    await check.check(ctx([ORDER]), workspace);
    await check.check(ctx([ORDER]), workspace);
    await check.check(ctx([ORDER], { reply: 'It is right, I read it twice.' }), workspace);
    expect(asked).toHaveLength(1);
  });

  it('a change to a file the verifier read but the claim did not cite re-opens it', async () => {
    const { check } = setup();
    const repo = files();
    const { workspace, asked } = workspaceOf(repo, answering({ k1: { verdict: 'holds' } }));
    await check.check(ctx([ORDER]), workspace);
    repo.set(CALLEE, 'export async function recordRequests() { await recordTurns(); }\n');
    await check.check(ctx([ORDER]), workspace);
    expect(asked).toHaveLength(2);
  });

  it('every delivered claim has a current verdict: one never verified is `not_verified`', async () => {
    const { store, check } = setup();
    const { workspace } = workspaceOf(files(), answering({ k1: { verdict: 'holds' } }));
    await check.check(ctx([ORDER]), workspace);
    const changed = { ...ORDER, expected: ['recordRequests', 'recordTurns'] } as Claim;
    const delivered = deliveredClaimVerdicts(store.read(), [changed, EXISTS]);
    expect(delivered.map((v) => [v.claimId, v.verdict, v.reason])).toEqual([
      ['k1', 'undeterminable', CLAIM_NOT_VERIFIED],
      ['k2', 'undeterminable', CLAIM_NOT_VERIFIED],
    ]);
    expect(deliveredClaimVerdicts(store.read(), [ORDER])[0]).toMatchObject({
      claimId: 'k1',
      verdict: 'holds',
      method: 'reading',
    });
  });
});

describe('the facts it checks on', () => {
  it('reads the judged context’s facts as the gate does, their files among the inputs', async () => {
    const { store, check } = setup();
    const setting = {
      id: 'k3',
      kind: 'setting',
      statement: 'The default is 300.',
      subject: { path: 'src/uses.ts', symbol: 'harnesses.x' },
      locators: [],
      expected: 300,
    } as Claim;
    const repo = new Map([
      ['src/uses.ts', 'read(X);\n'],
      ['src/settings/harnesses.ts', 'defineSetting({ key: "harnesses.x", default: 300 })\n'],
    ]);
    const claimFacts = {
      inputs: {
        files: new Map([['src/uses.ts', { read: 'ok', content: 'read(X);\n' }]]),
        settings: new Map([
          [
            'harnesses.x',
            {
              key: 'harnesses.x',
              default: 300,
              at: { path: 'src/settings/harnesses.ts', line: 1 },
            },
          ],
        ]),
      },
      needs: new Map([['k3', ['src/uses.ts']]]),
    };
    const { workspace, asked } = workspaceOf(repo, answering({}));
    const context = { ...ctx([setting]), gateContext: { claimFacts } };
    expect(await check.check(context, workspace)).toBeNull();
    expect(asked).toHaveLength(0);
    const [verdict] = store.read().claimVerdicts ?? [];
    expect(verdict).toMatchObject({ claimId: 'k3', method: 'deterministic', verdict: 'holds' });
    expect(verdict?.reads.map((read) => read.path)).toEqual([
      'src/settings/harnesses.ts',
      'src/uses.ts',
    ]);
  });

  it('resolves them through the workspace when the run’s context carries none', async () => {
    const { check } = setup();
    let resolved = 0;
    const { workspace } = workspaceOf(files(), answering({}), {
      resolveClaimFacts: (claims) => {
        resolved += claims.length;
        return Promise.resolve({ inputs: { files: new Map() }, needs: new Map() });
      },
    });
    await check.check(ctx([EXISTS]), workspace);
    expect(resolved).toBe(1);
  });
});

describe('a refuted claim (3.4)', () => {
  it('is told once, with what to do: change, remove, or counter-evidence', async () => {
    const { store, check } = setup();
    const { workspace } = workspaceOf(
      files(),
      answering({ k1: { verdict: 'refuted', answer: 'recordRequests' } }),
    );
    const finding = await check.check(ctx([ORDER]), workspace);
    expect(finding?.checkId).toBe(CLAIM_VERIFIER_CHECK_ID);
    expect(finding?.message).toContain('`k1`');
    expect(finding?.message).toContain('counterEvidence');
    expect(finding?.message).not.toContain('ask_person');
    const round = finding?.claimRound ?? 0;
    await store.update((record) => withClaimExchange(record, round, 'sent'));
    expect(await check.check(ctx([ORDER]), workspace)).toBeNull();
    // Delivered refuted, with the verifier's evidence, when the doer does nothing.
    expect(deliveredClaimVerdicts(store.read(), [ORDER])[0]).toMatchObject({
      verdict: 'refuted',
      evidence: [{ path: SUBJECT, line: 2 }],
    });
  });

  it('counter-evidence re-runs the verifier with the claim, its subject and the places', async () => {
    const { store, check } = setup(true);
    const { workspace, asked } = workspaceOf(files(), answering({ k1: { verdict: 'refuted' } }));
    const first = await check.check(ctx([ORDER]), workspace);
    await store.update((record) => withClaimExchange(record, first?.claimRound ?? 0, 'sent'));
    const challenged = { ...ORDER, counterEvidence: [`${SUBJECT}:3`] } as Claim;
    const second = await check.check(ctx([challenged]), workspace);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.items[0]?.counterEvidence).toMatchObject({
      statement: ORDER.statement,
      locators: [`${SUBJECT}:3`],
      previous: { evidence: [{ path: SUBJECT, line: 2 }] },
    });
    // It still refutes: it stands, and the run may ask the person with both evidence sets.
    expect(second?.message).toContain('still finds');
    expect(second?.message).toContain('ask_person');
    expect(claimDisputeHeld(store.read(), [challenged])).toEqual([]);
    await store.update((record) => withClaimExchange(record, second?.claimRound ?? 0, 'sent'));
    expect(claimDisputeHeld(store.read(), [challenged]).map(({ claim }) => claim.id)).toEqual([
      'k1',
    ]);
    // Changed or removed, nothing is held any more.
    expect(claimDisputeHeld(store.read(), [])).toEqual([]);
    expect(claimDisputeHeld(store.read(), [ORDER])).toEqual([]);
  });

  it('a refutation that stands where the run cannot ask is delivered refuted, said so', async () => {
    const { store, check } = setup(false);
    const { workspace } = workspaceOf(files(), answering({ k1: { verdict: 'refuted' } }));
    const challenged = { ...ORDER, counterEvidence: [`${SUBJECT}:3`] } as Claim;
    const finding = await check.check(ctx([challenged]), workspace);
    expect(finding?.message).toContain('delivered refuted');
    await store.update((record) => withClaimExchange(record, finding?.claimRound ?? 0, 'sent'));
    expect(claimDisputeHeld(store.read(), [challenged])).toEqual([]);
  });

  it('exhausted follow-ups: a finding the host dropped is not told again; the verdict is delivered', async () => {
    const { store, check } = setup();
    const { workspace } = workspaceOf(files(), answering({ k1: { verdict: 'refuted' } }));
    const finding = await check.check(ctx([ORDER]), workspace);
    await store.update((record) => withClaimExchange(record, finding?.claimRound ?? 0, 'dropped'));
    expect(await check.check(ctx([ORDER]), workspace)).toBeNull();
    expect(store.read().claimVerdicts?.at(-1)).toMatchObject({
      verdict: 'refuted',
      exchange: 'dropped',
    });
    expect(deliveredClaimVerdicts(store.read(), [ORDER])[0]?.verdict).toBe('refuted');
  });
});

describe('no silent skip: each failure has its outcome', () => {
  it('a verifier that times out is asked again, then fails the step — never passed over', async () => {
    const { store, check } = setup();
    const { workspace, asked } = workspaceOf(files(), () => ({
      ok: false,
      reason: 'timeout',
      detail: 'ran past its budget',
    }));
    const error = await check.check(ctx([ORDER]), workspace).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClaimVerifierUnavailableError);
    expect((error as ClaimVerifierUnavailableError).reason).toBe('timeout');
    expect(asked).toHaveLength(2);
    expect(store.read().claimVerdicts ?? []).toEqual([]);
    // Through the completion verifier, too: thrown on, never logged as unavailable and skipped.
    const verifier = new CompletionVerifier({ activity: { ioChecks: [check] } });
    await expect(verifier.finding(ctx([ORDER]), workspace)).rejects.toBeInstanceOf(
      ClaimVerifierUnavailableError,
    );
  });

  it('malformed answers, and a claim left out every time, fail the step after the attempts', async () => {
    const { check } = setup();
    const invalid = workspaceOf(files(), () => ({
      ok: false,
      reason: 'invalid',
      detail: 'schema',
    }));
    await expect(check.check(ctx([ORDER]), invalid.workspace)).rejects.toMatchObject({
      name: 'ClaimVerifierUnavailableError',
      reason: 'invalid',
    });
    const omitted = workspaceOf(files(), answering({}));
    await expect(setup().check.check(ctx([ORDER]), omitted.workspace)).rejects.toMatchObject({
      reason: 'omitted',
      claimIds: ['k1'],
    });
  });

  it('a second run answers what the first left out', async () => {
    const { store, check } = setup();
    let runs = 0;
    const { workspace } = workspaceOf(files(), (request) => {
      runs += 1;
      return runs === 1
        ? { ok: false, reason: 'budget' }
        : answering({ k1: { verdict: 'holds' } })(request);
    });
    expect(await check.check(ctx([ORDER]), workspace)).toBeNull();
    expect(store.read().claimVerdicts?.map((v) => v.verdict)).toEqual(['holds']);
  });

  it('no verifier in the workspace fails the step; a panel member’s run verifies nothing, said so', async () => {
    const { check } = setup();
    const none = workspaceOf(files(), answering({}), { verifyClaims: undefined });
    await expect(check.check(ctx([ORDER]), none.workspace)).rejects.toBeInstanceOf(
      ClaimVerifierNoWorkspaceError,
    );
    const noReads = workspaceOf(files(), answering({}), { readFiles: undefined });
    await expect(check.check(ctx([ORDER]), noReads.workspace)).rejects.toMatchObject({
      missing: 'reads',
    });
    const { store, check: member } = setup();
    const panel = workspaceOf(files(), answering({}), {
      verifyClaims: undefined,
      claimVerification: 'panel_member',
    });
    expect(await member.check(ctx([ORDER]), panel.workspace)).toBeNull();
    expect(deliveredClaimVerdicts(store.read(), [ORDER])[0]?.reason).toBe(CLAIM_NOT_VERIFIED);
  });

  it('a worktree read that throws is no pass: the claim is still asked, and unanswered fails', async () => {
    const { check } = setup();
    const throwing = workspaceOf(files(), answering({}), {
      readFiles: () => {
        throw new Error('disk gone');
      },
    });
    // A failed read leaves the files unreadable — then the verifier is still asked, never skipped.
    await expect(check.check(ctx([ORDER]), throwing.workspace)).rejects.toBeInstanceOf(
      ClaimVerifierUnavailableError,
    );
  });

  it('batches: at most CLAIM_VERIFIER_MAX_ITEMS_PER_CALL claims a run, with the per-claim budget', async () => {
    const { check } = setup();
    const many = Array.from(
      { length: CLAIM_VERIFIER_MAX_ITEMS_PER_CALL + 1 },
      (_, i): Claim => ({ ...ORDER, id: `k${String(i + 1)}` }),
    );
    const by = Object.fromEntries(many.map((claim) => [claim.id, { verdict: 'holds' as const }]));
    const { workspace, asked } = workspaceOf(files(), answering(by));
    await check.check(ctx(many), workspace);
    expect(asked.map((request) => request.items.length)).toEqual([
      CLAIM_VERIFIER_MAX_ITEMS_PER_CALL,
      1,
    ]);
    const caps = defaultHeadlessRunCaps();
    expect(asked[0]?.budget).toEqual({
      turnsPerClaim: caps.claimVerifierTurnsPerClaim,
      msPerClaim: caps.claimVerifierMsPerClaim,
    });
  });
});
