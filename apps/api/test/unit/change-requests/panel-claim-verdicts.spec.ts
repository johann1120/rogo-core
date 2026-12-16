// verified-review-cycle 9.1, 9.2 — a detailed-design panel with one writer: the consolidator sees
// every member's citations, and a claim its members state differently is verified before it writes,
// the verdict in its brief.
//
//   9.1  each member's citations are rendered under it — its existing files' `citations` and its
//        `documentConformance` answers (row and item locators, reasons) — bounded per member and
//        per line, what is left out counted;
//   9.2  `verifyDisagreedClaims`: each member's version of every disagreed group is put to the one
//        verifier — deterministic first (no verifier asked), reading for an admitted kind, not
//        admitted otherwise; a claim the members agree on, or one member alone states, is not
//        asked; a verifier that cannot answer (unavailable after every attempt, none in the
//        workspace, no workspace) leaves each version `not verified` with its reason, never a pass;
//        the brief (`panelMembersSection`) shows each version's verdict under it, and a version
//        with none as `not verified`;
//        through the executor's seam (`withDisagreedClaimVerdicts`) on a real worktree folder: the
//        consolidator's user message carries the verdict; a member's run and a panel without
//        disagreement are left as they were.
//
// On a fake workspace (files in memory, a fake verifier behind it), and for the seam on a temporary
// worktree with a fake `IClaimVerifier` registered.

/* eslint-disable security/detect-non-literal-fs-filename -- paths in a temp tree the spec made */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Claim } from '@rogo/api-schemas';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import {
  CITATION_ANSWER_LINES_SHOWN,
  CITATION_FILE_LINES_SHOWN,
  CITATION_LINE_MAX,
  detailedDesignConsolidateMode,
} from '../../../src/change-requests/core/activities/detailed-design/consolidate.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type {
  PanelClaimVerdict,
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import type {
  CompletionWorkspace,
  WorkspaceClaimVerifyRequest,
} from '../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import {
  type DisagreedClaimsRun,
  disagreedClaimsOf,
  memberOutputOf,
  panelMemberClaims,
  panelMembersSection,
  verifyDisagreedClaims,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { buildUserMessage } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { withDisagreedClaimVerdicts } from '../../../src/change-requests/infrastructure/agents/execution/panel-claim-verification.js';
import {
  type ClaimVerifierRequest,
  type ClaimVerifierResult,
  registerClaimVerifier,
  resetClaimVerifier,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import { detailedDesignOutput } from '../../_helpers/detailed-design-record.js';

// Which kinds are admitted to reading (3.3): the real list unless a case says otherwise. The list
// itself is `claim-reading-admission.spec.ts`'s.
const admit = vi.hoisted(() => ({ fn: null as null | ((kind: string) => boolean) }));
vi.mock(
  '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js')
      >();
    return {
      ...actual,
      readingAdmitted: (kind: string) =>
        admit.fn === null ? actual.readingAdmitted(kind) : admit.fn(kind),
    };
  },
);

beforeEach(() => {
  admit.fn = null;
});

// ── fixtures ───────────────────────────────────────────────────────────────

const LOG = 'src/payments/log.ts';
const LOG_TEXT = [
  'export function logPayment(logger, invoiceId, amount) {',
  "  logger.info({ invoiceId, amount }, 'payment.recorded');",
  '}',
].join('\n');
const RUN = 'src/payments/run.ts';
const RUN_TEXT = 'export async function run() {\n  await record();\n  await notify();\n}\n';

function fieldsClaim(id: string, expected: string[]): Claim {
  return {
    id,
    kind: 'fields',
    statement: `payment.recorded logs ${expected.join(', ')}.`,
    subject: { path: LOG, symbol: 'payment.recorded' },
    locators: [`${LOG}:2`],
    expected,
  };
}

function orderClaim(id: string, expected: [string, string]): Claim {
  return {
    id,
    kind: 'order',
    statement: `${expected[0]} runs before ${expected[1]}.`,
    subject: { path: RUN, symbol: 'run' },
    locators: [`${RUN}:2`],
    expected,
  };
}

const AGREED_EXISTS: Claim = {
  id: 'k9',
  kind: 'exists',
  statement: '`logPayment` is declared in the log module.',
  subject: { path: 'src/payments/other.ts', symbol: 'logPayment' },
  locators: [],
  expected: true,
};

function member(
  key: string,
  over: { claims?: readonly Claim[]; payload?: Record<string, unknown> } = {},
): PanelMemberDelivery {
  const output = detailedDesignOutput({
    files: [
      { path: 'src/payments/record.ts', status: 'new' },
      { path: LOG, status: 'existing' },
    ],
  });
  const payload = output['payload'] as Record<string, unknown>;
  return {
    key,
    agentId: `agent-${key}`,
    agentName: `Designer ${key}`,
    family: key === 'm1' ? 'anthropic' : 'openai',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `x--detailed_design~${key}/cycle-1`,
    outputData: {
      ...output,
      payload: {
        ...payload,
        ...over.payload,
        ...(over.claims !== undefined && { claims: over.claims }),
      },
    },
  };
}

// m1 and m2 state the log call's fields two ways (m2 adds a key the call does not log) and agree
// that `logPayment` exists elsewhere; m1 alone states an order.
function disagreeingMembers(): PanelMemberDelivery[] {
  return [
    member('m1', {
      claims: [
        fieldsClaim('k1', ['invoiceId', 'amount']),
        AGREED_EXISTS,
        orderClaim('k2', ['record', 'notify']),
      ],
    }),
    member('m2', {
      claims: [AGREED_EXISTS, fieldsClaim('k1', ['invoiceId', 'amount', 'currency'])],
    }),
  ];
}

function groupsOf(members: readonly PanelMemberDelivery[]) {
  return disagreedClaimsOf(panelMemberClaims(detailedDesignConsolidateMode, members));
}

const VERIFIER = { agent: 'verifier', model: 'codex/gpt-6.1', promptVersion: 'claim-verifier@1' };

const RUN_OPTS: DisagreedClaimsRun = {
  activityType: 'detailed_design',
  budget: { turnsPerClaim: 5, msPerClaim: 1000 },
  attempts: 2,
};

function workspaceOf(
  files: Readonly<Record<string, string>>,
  answers?: (request: WorkspaceClaimVerifyRequest) => ClaimVerifierResult,
): { workspace: CompletionWorkspace; asked: WorkspaceClaimVerifyRequest[]; read: string[][] } {
  const asked: WorkspaceClaimVerifyRequest[] = [];
  const read: string[][] = [];
  const repo = new Map(Object.entries(files));
  const workspace: CompletionWorkspace = {
    verification: () => Promise.reject(new Error('not used')),
    readFiles: (paths) => {
      read.push([...paths]);
      return Promise.resolve(
        paths.map((at) => {
          const content = repo.get(at);
          return content === undefined
            ? { path: at, content: null, notChecked: 'absent' as const }
            : { path: at, content };
        }),
      );
    },
    ...(answers !== undefined && {
      verifyClaims: (request: WorkspaceClaimVerifyRequest) => {
        asked.push(request);
        return Promise.resolve(answers(request));
      },
    }),
  };
  return { workspace, asked, read };
}

// The verifier finds `record` first: a version expecting it first holds, the other is refuted.
function orderAnswers(request: WorkspaceClaimVerifyRequest): ClaimVerifierResult {
  return {
    ok: true,
    verifier: VERIFIER,
    verifications: request.items.map((item) => ({
      claimId: item.claimId,
      verdict: (item.expected as string[])[0] === 'record' ? 'holds' : 'refuted',
      answer: 'record',
      premises: [],
      evidence: [{ path: RUN, line: 2, found: 'await record()' }],
      filesRead: [RUN],
    })),
  };
}

// m1 and m2 state the order in `run` two ways; m2 adds counter-evidence, which is not sent.
const orderMembers = (): PanelMemberDelivery[] => [
  member('m1', { claims: [orderClaim('k3', ['record', 'notify'])] }),
  member('m2', {
    claims: [{ ...orderClaim('k1', ['notify', 'record']), counterEvidence: [`${RUN}:3`] }],
  }),
];

const verdictOf = (verdicts: readonly PanelClaimVerdict[], key: string, claimId: string) =>
  verdicts.find((verdict) => verdict.member === key && verdict.claimId === claimId);

// ── 9.1 citations ──────────────────────────────────────────────────────────

// A member whose existing file cites `files` places (the first with a justification past the line
// bound) and whose `documentConformance` has `rows` rows of `items` answers each.
function citing(key: string, files: number, rows: number, items: number): PanelMemberDelivery {
  const output = member(key);
  const payload = output.outputData['payload'] as { files: Record<string, unknown>[] };
  const existing = payload.files[1] ?? {};
  return member(key, {
    payload: {
      files: [
        payload.files[0],
        {
          ...existing,
          citations: Array.from({ length: files }, (_, index) => ({
            path: LOG,
            line: index + 1,
            symbol: 'logPayment',
            justification: index === 0 ? `Logs the payment. ${'x'.repeat(400)}` : 'Logs it.',
          })),
        },
      ],
      documentConformance: Array.from({ length: rows }, (_, row) => ({
        documentId: `check.doc-${String(row)}`,
        status: 'holds',
        locator: `${LOG}:2`,
        items: Array.from({ length: items }, (_, n) => ({
          n: n + 1,
          status: n === 0 ? 'not_applicable' : 'holds',
          ...(n === 0
            ? { reason: 'No new event.' }
            : { locator: `${LOG}:2`, locators: [`${RUN}:3`] }),
        })),
      })),
    },
  });
}

describe("9.1 — the consolidator sees each member's citations", () => {
  it("renders a member's file citations and obligation answers under it, as evidence", () => {
    const text = detailedDesignConsolidateMode.renderMembers([
      memberOutputOf(citing('m1', 1, 1, 2)),
    ]);
    expect(text).toContain('**Citations** (what its existing and removed files rest on)');
    expect(text).toContain(`- \`file:${LOG}\` — \`${LOG}:1\` · \`logPayment\` — Logs the payment.`);
    expect(text).toContain(
      '**Obligation answers** (its `documentConformance`: evidence, not an entry you owe)',
    );
    expect(text).toContain(`- \`check.doc-0\` · holds · \`${LOG}:2\``);
    expect(text).toContain('  - #1 · not_applicable — No new event.');
    expect(text).toContain(`  - #2 · holds · \`${LOG}:2\`; \`${RUN}:3\``);
    // Before the member's summary, never JSON.
    expect(text.indexOf('**Citations**')).toBeLessThan(text.indexOf('**Summary**'));
    expect(text).not.toMatch(/\{\s*"/);
  });

  it('shows each member its own, and nothing for a member that cites nothing', () => {
    const text = detailedDesignConsolidateMode.renderMembers(
      [citing('m1', 1, 0, 0), member('m2')].map((one) => memberOutputOf(one)),
    );
    const [m1, m2] = text.split('### m2');
    expect(m1).toContain('**Citations**');
    expect(m2).not.toContain('**Citations**');
    expect(m2).not.toContain('**Obligation answers**');
  });

  it('bounds them per member and per line, and counts what it leaves out', () => {
    const files = CITATION_FILE_LINES_SHOWN + 10;
    // 15 rows of 9 lines each (a row and its 8 items): 135, past the bound.
    const text = detailedDesignConsolidateMode.renderMembers([
      memberOutputOf(citing('m1', files, 15, 8)),
      memberOutputOf(citing('m2', 2, 1, 1)),
    ]);
    const [m1] = text.split('### m2');
    const fileLines = (m1 ?? '')
      .split('\n')
      .filter((line) => line.startsWith(`- \`file:${LOG}\` — `));
    expect(fileLines).toHaveLength(CITATION_FILE_LINES_SHOWN);
    expect(m1).toContain('- … and 10 more, not shown');
    expect(m1).toContain(`- … and ${String(15 * 9 - CITATION_ANSWER_LINES_SHOWN)} more, not shown`);
    // The long justification is cut to one line of the bound.
    const long = fileLines[0] ?? '';
    expect(long.length).toBeLessThanOrEqual(CITATION_LINE_MAX + 2);
    expect(long.endsWith('…')).toBe(true);
    // The second member keeps its own bound: nothing of it left out.
    expect(text.split('### m2')[1]).not.toContain('more, not shown');
  });
});

// ── 9.2 the verification ───────────────────────────────────────────────────

describe('9.2 — a disagreed claim is verified, each version on its own', () => {
  it('settles a deterministic kind without the verifier; an agreed or single claim is not asked', async () => {
    const members = disagreeingMembers();
    const groups = groupsOf(members);
    expect(groups.map((group) => group.key)).toEqual([`claim:fields:${LOG}#payment.recorded`]);
    const { workspace, asked, read } = workspaceOf({ [LOG]: LOG_TEXT }, orderAnswers);
    const verdicts = await verifyDisagreedClaims(groups, workspace, RUN_OPTS);
    expect(asked).toEqual([]);
    // Only the disagreed claim's subject is read: the agreed `exists` and m1's lone order are not.
    expect(read.flat()).toEqual([LOG]);
    expect(verdicts).toHaveLength(2);
    expect(verdictOf(verdicts, 'm1', 'k1')).toMatchObject({
      status: 'verified',
      verdict: 'holds',
      method: 'deterministic',
      evidence: [{ path: LOG, line: 2 }],
    });
    expect(verdictOf(verdicts, 'm2', 'k1')).toMatchObject({
      status: 'verified',
      verdict: 'refuted',
      method: 'deterministic',
      reason: expect.stringContaining('stated but not there: currency'),
    });
  });

  it('nothing to verify for a panel whose members disagree on nothing', async () => {
    const members = [
      member('m1', { claims: [AGREED_EXISTS] }),
      member('m2', { claims: [AGREED_EXISTS] }),
    ];
    const { workspace, read } = workspaceOf({});
    expect(await verifyDisagreedClaims(groupsOf(members), workspace, RUN_OPTS)).toEqual([]);
    expect(read).toEqual([]);
  });

  it('sends an admitted reading kind to the verifier: one item per version, no counter-evidence', async () => {
    admit.fn = () => true;
    const { workspace, asked } = workspaceOf({ [RUN]: RUN_TEXT }, orderAnswers);
    const verdicts = await verifyDisagreedClaims(groupsOf(orderMembers()), workspace, RUN_OPTS);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.items).toEqual([
      {
        claimId: 'k1',
        kind: 'order',
        subject: { path: RUN, symbol: 'run' },
        expected: ['record', 'notify'],
      },
      {
        claimId: 'k2',
        kind: 'order',
        subject: { path: RUN, symbol: 'run' },
        expected: ['notify', 'record'],
      },
    ]);
    expect(asked[0]?.budget).toEqual(RUN_OPTS.budget);
    // By each member's own id.
    expect(verdictOf(verdicts, 'm1', 'k3')).toMatchObject({
      status: 'verified',
      verdict: 'holds',
      method: 'reading',
    });
    expect(verdictOf(verdicts, 'm2', 'k1')).toMatchObject({
      status: 'verified',
      verdict: 'refuted',
      method: 'reading',
      evidence: [{ path: RUN, line: 2, found: 'await record()' }],
    });
  });

  it('a kind not admitted to reading is not read: undeterminable, the verifier not asked', async () => {
    admit.fn = () => false;
    const { workspace, asked } = workspaceOf({ [RUN]: RUN_TEXT }, orderAnswers);
    const verdicts = await verifyDisagreedClaims(groupsOf(orderMembers()), workspace, RUN_OPTS);
    expect(asked).toEqual([]);
    for (const verdict of verdicts) {
      expect(verdict).toMatchObject({
        status: 'verified',
        verdict: 'undeterminable',
        reason: expect.stringContaining('not_admitted'),
      });
    }
  });

  it('a verifier that cannot answer is asked again, then each version is not verified — never a pass', async () => {
    admit.fn = () => true;
    const { workspace, asked } = workspaceOf({ [RUN]: RUN_TEXT }, () => ({
      ok: false,
      reason: 'timeout',
      detail: 'the verifier ran out of time',
    }));
    const verdicts = await verifyDisagreedClaims(groupsOf(orderMembers()), workspace, RUN_OPTS);
    expect(asked).toHaveLength(RUN_OPTS.attempts);
    expect(verdicts.map((verdict) => verdict.status)).toEqual(['not_verified', 'not_verified']);
    expect(verdicts[0]).toMatchObject({
      reason: expect.stringContaining('unavailable (timeout: the verifier ran out of time)'),
    });
  });

  it('a version the verifier leaves out is asked again; one still left out is not verified', async () => {
    admit.fn = () => true;
    const { workspace, asked } = workspaceOf({ [RUN]: RUN_TEXT }, (request) => ({
      ...(orderAnswers(request) as Extract<ClaimVerifierResult, { ok: true }>),
      verifications: (
        orderAnswers(request) as Extract<ClaimVerifierResult, { ok: true }>
      ).verifications.filter((one) => one.claimId === 'k1'),
    }));
    const verdicts = await verifyDisagreedClaims(groupsOf(orderMembers()), workspace, RUN_OPTS);
    expect(asked.map((request) => request.items.map((item) => item.claimId))).toEqual([
      ['k1', 'k2'],
      ['k2'],
    ]);
    expect(verdictOf(verdicts, 'm1', 'k3')).toMatchObject({ status: 'verified', verdict: 'holds' });
    expect(verdictOf(verdicts, 'm2', 'k1')).toMatchObject({
      status: 'not_verified',
      reason: 'the verifier left 1 claim out',
    });
  });

  it('no verifier in the workspace, or no workspace: each version not verified, with why', async () => {
    admit.fn = () => true;
    const { workspace } = workspaceOf({ [RUN]: RUN_TEXT });
    const none = await verifyDisagreedClaims(groupsOf(orderMembers()), workspace, RUN_OPTS);
    expect(none).toEqual([
      { member: 'm1', claimId: 'k3', status: 'not_verified', reason: 'no claim verifier' },
      { member: 'm2', claimId: 'k1', status: 'not_verified', reason: 'no claim verifier' },
    ]);
    const nowhere = await verifyDisagreedClaims(
      groupsOf(disagreeingMembers()),
      undefined,
      RUN_OPTS,
    );
    expect(nowhere.map((verdict) => verdict.status === 'not_verified' && verdict.reason)).toEqual([
      'no workspace to read the claims in',
      'no workspace to read the claims in',
    ]);
  });

  it('a workspace read that throws leaves the versions not verified, never thrown', async () => {
    const workspace: CompletionWorkspace = {
      verification: () => Promise.reject(new Error('not used')),
      readFiles: () => Promise.reject(new Error('disk gone')),
      resolveClaimFacts: () => Promise.reject(new Error('facts gone')),
    };
    const verdicts = await verifyDisagreedClaims(
      groupsOf(disagreeingMembers()),
      workspace,
      RUN_OPTS,
    );
    // The read failure is the claims' (unreadable → undeterminable), as the submit's check has it.
    expect(verdicts.map((verdict) => verdict.status === 'verified' && verdict.verdict)).toEqual([
      'undeterminable',
      'undeterminable',
    ]);
  });
});

// ── 9.2 the brief ──────────────────────────────────────────────────────────

describe("9.2 — the verdict is in the consolidator's brief", () => {
  it('shows each version of a disagreed claim with its verdict under it', async () => {
    const members = disagreeingMembers();
    const { workspace } = workspaceOf({ [LOG]: LOG_TEXT });
    const verdicts = await verifyDisagreedClaims(groupsOf(members), workspace, RUN_OPTS);
    const text = panelMembersSection(detailedDesignConsolidateMode, members, verdicts);
    expect(text).toContain(
      "1 disagreed. Each version of a disagreed claim was put to Rogo's claim verifier before this run",
    );
    expect(text).toContain(
      `  - m1 (k1): payment.recorded logs invoiceId, amount. · expected: invoiceId, amount · at: ${LOG}:2\n    - verified (deterministic): holds — evidence: \`${LOG}:2\``,
    );
    expect(text).toMatch(
      / {2}- m2 \(k1\): [^\n]+\n {4}- verified \(deterministic\): refuted — found: "[^"\n]*stated but not there: currency[^"\n]*" — evidence: `src\/payments\/log\.ts:2`/,
    );
    // The agreed claim carries no verdict line.
    const agreed = text
      .split('\n')
      .findIndex((line) => line.includes('claim:exists:src/payments/other.ts'));
    expect(text.split('\n')[agreed + 2] ?? '').not.toContain('verified');
  });

  it('a version with no verdict reads not verified — the run set up without one, or a failure', () => {
    const members = disagreeingMembers();
    const without = panelMembersSection(detailedDesignConsolidateMode, members);
    expect(without.match(/ {4}- not verified — no verification ran for it/g)).toHaveLength(2);
    const failed = panelMembersSection(detailedDesignConsolidateMode, members, [
      { member: 'm1', claimId: 'k1', status: 'not_verified', reason: 'no claim verifier' },
    ]);
    expect(failed).toContain('    - not verified — no claim verifier');
    expect(failed).toContain('    - not verified — no verification ran for it');
  });
});

// ── 9.2 the executor's seam ────────────────────────────────────────────────

describe("9.2 — the executor verifies before the consolidator's run starts", () => {
  let worktree = '';
  const asked: ClaimVerifierRequest[] = [];

  beforeAll(() => {
    registerActivityContracts();
    worktree = mkdtempSync(path.join(tmpdir(), 'panel-claim-verdicts-'));
    mkdirSync(path.join(worktree, 'src/payments'), { recursive: true });
    writeFileSync(path.join(worktree, LOG), LOG_TEXT);
    registerClaimVerifier({
      verify: (request) => {
        asked.push(request);
        return Promise.resolve({ ok: false, reason: 'failed', detail: 'not expected' });
      },
    });
  });
  afterAll(() => {
    resetClaimVerifier();
    rmSync(worktree, { recursive: true, force: true });
  });

  function contextFor(panel: PanelRunContext): AgentContext {
    return {
      correlationId: 'corr-1',
      activityType: 'detailed_design',
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      changeRequestNumber: 42,
      changeRequestTitle: 'Record a payment',
      changeRequestSlug: 'record-a-payment',
      changeRequestBranch: 'feature/cr-42-record-a-payment',
      repositoryId: 'repo-1',
      repositoryName: 'ledgerly',
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-42-record-a-payment`,
      activityRole: 'designer',
      activityOutputShape: 'structured',
      structuredContract: activityTypeDefinition('detailed_design')?.structuredContract ?? null,
      stepKey: 'default-cr-42--detailed_design/cycle-1',
      priorOutputs: {},
      stepParameters: {},
      decisionMemory: [],
      documents: null,
      files: { requirements: null, design: null, plan: null, phasePlan: null },
      reviewComments: [],
      history: '',
      phase: null,
      areas: null,
      panel,
      agentConfig: {
        id: 'agent-1',
        name: 'stub',
        type: 'null',
        mode: null,
        harness: 'none',
        effort: null,
        model: null,
        modelEntryId: null,
        fallbackEntryIds: [],
        maxTurns: null,
        maxBudgetUsd: null,
        taskBudgetTokens: null,
        permissionMode: null,
        authMode: null,
        contextWindow: null,
        parameters: {},
      },
    };
  }

  it("puts the verdicts on the consolidator's panel, and its user message carries them", async () => {
    const context = await withDisagreedClaimVerdicts(
      contextFor({ role: 'consolidator', members: disagreeingMembers() }),
    );
    const panel = context.panel;
    if (panel?.role !== 'consolidator') throw new Error('expected a consolidator');
    expect(
      panel.disagreedClaimVerdicts?.map((verdict) => [
        verdict.member,
        verdict.status === 'verified' && verdict.verdict,
      ]),
    ).toEqual([
      ['m1', 'holds'],
      ['m2', 'refuted'],
    ]);
    // Deterministic: the reading verifier was not asked.
    expect(asked).toEqual([]);
    const message = buildUserMessage(context);
    expect(message).toContain('    - verified (deterministic): holds');
    expect(message).toContain('    - verified (deterministic): refuted');
  });

  it("leaves a member's run, and a panel that disagrees on nothing, as it was", async () => {
    const memberRun = contextFor({ role: 'member', key: 'm1' });
    expect(await withDisagreedClaimVerdicts(memberRun)).toBe(memberRun);
    const agreeing = contextFor({
      role: 'consolidator',
      members: [
        member('m1', { claims: [AGREED_EXISTS] }),
        member('m2', { claims: [AGREED_EXISTS] }),
      ],
    });
    expect(await withDisagreedClaimVerdicts(agreeing)).toBe(agreeing);
    const alone = contextFor({ role: 'consolidator', members: [] });
    expect(await withDisagreedClaimVerdicts(alone)).toBe(alone);
  });
});
