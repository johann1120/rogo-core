// @vitest-environment jsdom
// The run audit on the CR page (run-audit-service 5.2): its failures, an errored check and a
// clean pass, each finding linked to its step, what the run cost; the pending and not-recorded
// states; read only once the CR has ended. Under `audit@6`, how each reviewer attested — confirms
// with no reason flagged, the confirm rate — and each member dispute a consolidator confirmed, with
// both reasons; what backed a doer's claims per document, the judge's calls and what became of
// them, and which in-session check caught each item, a reviewer's later dispute first
// (in-session-doer-validation 11.8).

import type {
  RunAuditAttestationWire,
  RunAuditCheckWire,
  RunAuditDoerClaimsWire,
  RunAuditJudgeRunWire,
  RunAuditPanelDivergenceWire,
  RunAuditReadyCheckWire,
  RunAuditResponse,
  RunAuditWire,
} from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RunAuditPanel, RunAuditView } from './RunAuditPanel';

const CR = '11111111-1111-4111-8111-111111111111';

const MISSING: RunAuditCheckWire = {
  checkId: 'documents.missing@1',
  title: 'A document given to an allowed step has its conformance row',
  severity: 'blocking',
  status: 'pass',
  error: null,
};
const STEPS_FAILED: RunAuditCheckWire = {
  checkId: 'steps.failed@1',
  title: 'Attempts that failed, or were retried, resumed or redone',
  severity: 'advisory',
  status: 'pass',
  error: null,
};

function reviewerRow(over: Partial<RunAuditAttestationWire>): RunAuditAttestationWire {
  return {
    reviewer: 'design_review_l1',
    activityType: 'design_review_l1',
    role: 'reviewer',
    memberKey: null,
    panelRecordId: null,
    stepId: 'default-cr-5',
    cycle: 1,
    producer: 'solution_architect',
    superseded: false,
    person: false,
    attested: 3,
    confirmed: 3,
    confirmedNoReason: 0,
    disputed: 0,
    confirmRate: 1,
    ...over,
  };
}

function divergence(over: Partial<RunAuditPanelDivergenceWire> = {}): RunAuditPanelDivergenceWire {
  return {
    reviewer: 'design_review_l3',
    panelRecordId: 'l3-c1',
    stepId: 'default-cr-5',
    cycle: 1,
    producer: 'solution_architect',
    obligationId: 'chk.retry#1',
    disputedBy: ['m2'],
    membersDisputing: 1,
    reason: 'the queue bounds it',
    memberReason: 'no ceiling on the retry',
    superseded: false,
    ...over,
  };
}

function claimsOf(over: Partial<RunAuditDoerClaimsWire>): RunAuditDoerClaimsWire {
  return {
    producer: 'solution_architect',
    documentId: 'chk.retry',
    claims: 5,
    codeChecked: 1,
    judged: 4,
    reviewerAttested: 1,
    claimOnly: 1,
    judgeCalledOut: 4,
    judgeFixed: 1,
    judgeAnswered: 1,
    judgeNotRejudged: 1,
    judgeUnresolved: 1,
    ...over,
  };
}

const JUDGE_RUN: RunAuditJudgeRunWire = {
  producer: 'solution_architect',
  attemptId: 'sa-1#1',
  final: true,
  rounds: 2,
  calls: 4,
  supports: 2,
  contradicts: 3,
  unsupported: 1,
  notChecked: 1,
  dropped: 1,
  calledOut: 4,
  fixed: 1,
  answered: 1,
  notRejudged: 1,
  unresolved: 1,
};

function caught(over: Partial<RunAuditReadyCheckWire>): RunAuditReadyCheckWire {
  return {
    activityType: 'solution_architect',
    role: 'doer',
    attemptId: 'sa-1#1',
    ref: 'chk.retry#1',
    kind: 'obligation',
    outcome: null,
    caughtByGate: false,
    caughtByReadyCheck: false,
    caughtByJudge: false,
    judgeDropped: false,
    caughtBy: 'none',
    disputedLater: false,
    disputedBy: null,
    ...over,
  };
}

const CLAIMS: RunAuditCheckWire = {
  checkId: 'doer.claims@1',
  title: "What backed each of a doer's claims",
  severity: 'advisory',
  status: 'fail',
  error: null,
};

const QUALITY: RunAuditCheckWire = {
  checkId: 'attestation.quality@1',
  title: 'How reviewers attested',
  severity: 'advisory',
  status: 'fail',
  error: null,
};

function audit(over: Partial<RunAuditWire> = {}): RunAuditWire {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    recordId: '33333333-3333-4333-8333-333333333333',
    generation: 0,
    changeRequestId: CR,
    crNumber: 7,
    checkSet: 'audit@1',
    crStatus: 'completed',
    sealedAt: '2026-10-05T12:00:00.000Z',
    auditedAt: '2026-10-05T12:01:00.000Z',
    rebuild: false,
    complete: true,
    blockingFailed: 0,
    advisoryFailed: 0,
    errored: 0,
    passed: 2,
    checks: [MISSING, STEPS_FAILED],
    findings: [],
    cost: {
      costUsd: 1.25,
      unpricedSessions: 0,
      subscriptionSessions: 0,
      tokensIn: 120_000,
      tokensCached: 80_000,
      tokensOut: 9000,
      attempts: 12,
      retries: 0,
      redos: 0,
      wallMs: 600_000,
    },
    obligations: [],
    coverage: [],
    attestations: [],
    panelDivergences: [],
    doerClaims: [],
    judgeRuns: [],
    readyChecks: [],
    stepIns: [],
    ...over,
  };
}

const audited = (over: Partial<RunAuditWire> = {}): RunAuditResponse => ({
  state: 'audited',
  audit: audit(over),
});

const TITLE_BASE = {
  producer: 'solution_architect',
  documentId: 'chk.retry',
  level: 'must',
  answer: 'holds',
  disputedBy: [] as string[],
  reason: null,
  disputes: 0,
  resolved: false,
};

describe('RunAuditView', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the blocking and advisory failures, each finding linked to its step', () => {
    render(
      <RunAuditView
        crId={CR}
        response={audited({
          blockingFailed: 1,
          advisoryFailed: 1,
          passed: 0,
          checks: [
            { ...MISSING, status: 'fail' },
            { ...STEPS_FAILED, status: 'fail' },
          ],
          findings: [
            {
              id: '44444444-4444-4444-8444-444444444444',
              checkId: 'documents.missing@1',
              severity: 'blocking',
              step: 'design_review',
              key: 'rule.a',
              title: 'design_review gave no conformance row for rule.a',
              suggestion: null,
            },
          ],
        })}
      />,
    );
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).getByText('1 blocking')).toBeTruthy();
    expect(within(panel).getByText('1 advisory')).toBeTruthy();
    const failed = within(panel).getByRole('list', { name: 'Failed checks' });
    expect(
      within(failed)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('documents.missing@1'),
      expect.stringContaining('steps.failed@1'),
    ]);
    const finding = within(panel).getByTestId('run-audit-finding');
    expect(within(finding).getByRole('link', { name: 'design_review' }).getAttribute('href')).toBe(
      `/change-requests/${CR}?step=design_review`,
    );
  });

  it('shows an errored check, with its error', () => {
    render(
      <RunAuditView
        crId={CR}
        response={audited({
          errored: 1,
          blockingFailed: 1,
          passed: 1,
          checks: [{ ...MISSING, status: 'error', error: 'a bug in the check' }, STEPS_FAILED],
        })}
      />,
    );
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).getByText('1 errored')).toBeTruthy();
    expect(within(panel).getByText('a bug in the check')).toBeTruthy();
  });

  it('shows a clean pass and what the run cost', () => {
    render(<RunAuditView crId={CR} response={audited()} />);
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).getByText('all checks passed')).toBeTruthy();
    expect(panel.textContent).toContain('$1.2500');
    expect(panel.textContent).toContain('12 attempts');
    expect(within(panel).queryByRole('list', { name: 'Failed checks' })).toBeNull();
  });

  it('marks an incomplete audit, and a priced total that is a floor', () => {
    render(
      <RunAuditView
        crId={CR}
        response={audited({
          complete: false,
          blockingFailed: 1,
          cost: { ...audit().cost, unpricedSessions: 2 },
        })}
      />,
    );
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).getByText('incomplete')).toBeTruthy();
    expect(panel.textContent).toContain('$1.2500+');
    expect(panel.textContent).toContain('2 sessions not priced');
  });

  // design-review-convergence 7.9, 7.10 — each obligation where it stood at seal, disputed first,
  // and the coverage gauge's facts.
  it('shows the obligations a review disputed or resolved, and what no obligation covered', () => {
    const base = {
      producer: 'solution_architect',
      documentId: 'chk.retry',
      level: 'must',
      answer: 'holds',
      disputedBy: [],
      reason: null,
      disputes: 0,
      resolved: false,
    };
    render(
      <RunAuditView
        crId={CR}
        response={audited({
          checkSet: 'audit@4',
          obligations: [
            {
              ...base,
              obligationId: 'chk.retry#2',
              standing: 'disputed',
              disputes: 2,
              disputedBy: ['design_review_ops'],
              reason: 'the retry has no bound',
            },
            {
              ...base,
              obligationId: 'chk.retry#1',
              standing: 'confirmed',
              disputes: 1,
              resolved: true,
            },
            { ...base, obligationId: 'chk.retry#3', standing: 'confirmed' },
          ],
          coverage: [
            {
              kind: 'path',
              key: 'apps/api/src/billing/charge.ts',
              step: 'developer',
              area: 'billing',
              concern: null,
              weight: null,
              detail: null,
            },
            {
              kind: 'off_list',
              key: 'dr#1/c3',
              step: 'design_review_security',
              area: 'billing',
              concern: 'security',
              weight: 'question',
              detail: 'Is the webhook signed?',
            },
          ],
        })}
      />,
    );
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).getByTestId('run-audit-obligation-counts').textContent).toBe(
      '3 obligations · 2 confirmed · 1 disputed · 1 resolved',
    );
    const rows = within(panel).getAllByTestId('run-audit-obligation');
    // The plain confirmed one is left out; the disputed one leads.
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('chk.retry#2'),
      expect.stringContaining('chk.retry#1'),
    ]);
    expect(rows[0]?.textContent).toContain('disputed by design_review_ops');
    expect(rows[0]?.textContent).toContain('the retry has no bound');
    expect(rows[1]?.textContent).toContain('resolved');
    const coverage = within(panel).getAllByTestId('run-audit-coverage');
    expect(coverage.map((fact) => fact.textContent)).toEqual([
      expect.stringContaining('apps/api/src/billing/charge.ts'),
      expect.stringContaining('Is the webhook signed?'),
    ]);
    expect(coverage[1]?.textContent).toContain(
      'design_review_security · question · billing · security',
    );
  });

  // obligation-readability 3.3 — the audit's wire carries the id alone; the CR page hands the
  // panel the titles from its own ledgers.
  describe('obligation titles', () => {
    const titled = audited({
      checkSet: 'audit@4',
      obligations: [
        {
          ...TITLE_BASE,
          obligationId: 'chk.retry#2',
          standing: 'disputed',
          disputes: 1,
          disputedBy: ['design_review_ops'],
        },
        { ...TITLE_BASE, obligationId: 'chk.retry#4', standing: 'unattested' },
      ],
    });

    it('names an obligation by its title beside the id, and leaves one the map lacks as its id', () => {
      render(
        <RunAuditView
          crId={CR}
          response={titled}
          obligationTitles={new Map([['chk.retry#2', 'Retries are bounded']])}
        />,
      );
      const [disputed, unattested] = screen.getAllByTestId('run-audit-obligation');
      expect(
        within(disputed ?? document.body).getByTestId('run-audit-obligation-title').textContent,
      ).toBe('Retries are bounded');
      expect(disputed?.textContent).toContain('chk.retry#2');
      expect(
        within(unattested ?? document.body).queryByTestId('run-audit-obligation-title'),
      ).toBeNull();
      expect(unattested?.textContent).toContain('chk.retry#4');
    });

    it('shows the ids alone without a title map', () => {
      render(<RunAuditView crId={CR} response={titled} />);
      expect(screen.getAllByTestId('run-audit-obligation')).toHaveLength(2);
      expect(screen.queryByTestId('run-audit-obligation-title')).toBeNull();
    });
  });

  it('shows no ledger for an audit under an older set', () => {
    render(<RunAuditView crId={CR} response={audited()} />);
    const panel = screen.getByTestId('run-audit');
    expect(within(panel).queryByRole('region', { name: 'Obligations' })).toBeNull();
    expect(within(panel).queryByTestId('run-audit-coverage')).toBeNull();
  });

  // in-session-doer-validation 11.8 — attestation.quality@1's rows.
  describe('attestation quality', () => {
    it('flags a reviewer’s confirms with no reason, with each reviewer’s confirm rate', () => {
      render(
        <RunAuditView
          crId={CR}
          response={audited({
            checkSet: 'audit@6',
            checks: [MISSING, STEPS_FAILED, QUALITY],
            attestations: [
              reviewerRow({ attested: 3, confirmed: 2, confirmedNoReason: 1, disputed: 1 }),
              reviewerRow({
                reviewer: 'design_review_l3~m1',
                activityType: 'design_review_l3',
                role: 'panel_member',
                memberKey: 'm1',
                panelRecordId: 'l3-c1',
              }),
              // The same member in the re-run's panel: one reviewer, its records summed.
              reviewerRow({
                reviewer: 'design_review_l3~m1',
                activityType: 'design_review_l3',
                role: 'panel_member',
                memberKey: 'm1',
                panelRecordId: 'l3-c1-rerun',
                attested: 1,
                confirmed: 1,
              }),
            ],
          })}
        />,
      );
      const section = within(screen.getByTestId('run-audit')).getByRole('region', {
        name: 'Attestation quality',
      });
      expect(within(section).getByTestId('run-audit-attestation-counts').textContent).toBe(
        'Attestation: 2 reviewers · 7 attested · 6 confirmed · 1 disputed',
      );
      const rows = within(section).getAllByTestId('run-audit-reviewer');
      const [l1, member] = rows;
      if (l1 === undefined || member === undefined) throw new Error('two reviewers');
      expect(rows.map((row) => row.textContent)).toEqual([
        'design_review_l1reviewer2 of 3 confirmed · 1 disputed67% confirmed1 confirm with no reason',
        'design_review_l3~m1panel member4 of 4 confirmed100% confirmed',
      ]);
      const flag = within(l1).getByTestId('run-audit-no-reason');
      expect(flag.className).toContain('text-warning');
      expect(within(member).queryByTestId('run-audit-no-reason')).toBeNull();
      // The header counts them too.
      expect(within(section).getAllByTestId('run-audit-no-reason')).toHaveLength(2);
    });

    it('shows a member dispute the consolidator confirmed, with both reasons', () => {
      render(
        <RunAuditView
          crId={CR}
          response={audited({
            checkSet: 'audit@6',
            checks: [MISSING, STEPS_FAILED, QUALITY],
            attestations: [
              reviewerRow({
                reviewer: 'design_review_l3',
                activityType: 'design_review_l3',
                role: 'consolidator',
                panelRecordId: 'l3-c1',
              }),
            ],
            panelDivergences: [
              divergence(),
              divergence({
                obligationId: 'chk.retry#3',
                disputedBy: ['m1', 'm2'],
                membersDisputing: 2,
                reason: null,
                superseded: true,
              }),
            ],
          })}
        />,
      );
      const section = within(screen.getByTestId('run-audit')).getByRole('region', {
        name: 'Attestation quality',
      });
      expect(within(section).getByTestId('run-audit-attestation-counts').textContent).toContain(
        '2 member disputes confirmed by the consolidator',
      );
      const [first, second] = within(section).getAllByTestId('run-audit-divergence');
      if (first === undefined || second === undefined) throw new Error('two divergences');
      expect(within(first).getByText('m2 disputed')).toBeTruthy();
      expect(within(first).getByText('consolidator confirmed')).toBeTruthy();
      expect(within(first).getByText('chk.retry#1')).toBeTruthy();
      expect(within(first).getByTestId('run-audit-divergence-member').textContent).toBe(
        'm2: no ceiling on the retry',
      );
      expect(within(first).getByTestId('run-audit-divergence-consolidator').textContent).toBe(
        'Consolidator: the queue bounds it',
      );
      expect(within(first).queryByText('superseded')).toBeNull();
      expect(first.textContent).toContain(
        'design_review_l3 · solution_architect · default-cr-5 · cycle 1',
      );
      // A provisional verdict a re-run replaced; the consolidator gave no reason.
      expect(within(second).getByText('m1, m2 disputed')).toBeTruthy();
      expect(within(second).getByText('superseded')).toBeTruthy();
      expect(second.textContent).toContain('a provisional verdict, later re-run');
      const consolidator = within(second).getByTestId('run-audit-divergence-consolidator');
      expect(consolidator.textContent).toBe('Consolidator: confirmed with no reason');
      expect(consolidator.className).toContain('text-warning');
    });

    it('shows no attestation section for an audit under an older set', () => {
      render(<RunAuditView crId={CR} response={audited({ checkSet: 'audit@5' })} />);
      const panel = screen.getByTestId('run-audit');
      expect(within(panel).queryByRole('region', { name: 'Attestation quality' })).toBeNull();
      expect(within(panel).queryByTestId('run-audit-no-reason')).toBeNull();
      expect(within(panel).queryByTestId('run-audit-divergence')).toBeNull();
    });
  });

  // in-session-doer-validation 11.8 — doer.claims@1's and review.ready_check@2's rows.
  describe('doer claims and in-session catches', () => {
    it('splits the claims by what backed them, per document, with the judge’s run', () => {
      render(
        <RunAuditView
          crId={CR}
          response={audited({
            checkSet: 'audit@6',
            checks: [MISSING, STEPS_FAILED, CLAIMS],
            doerClaims: [
              claimsOf({}),
              claimsOf({
                documentId: 'std.api',
                claims: 3,
                codeChecked: 0,
                judged: 1,
                reviewerAttested: 2,
                claimOnly: 0,
                judgeCalledOut: 0,
                judgeFixed: 0,
                judgeAnswered: 0,
                judgeNotRejudged: 0,
                judgeUnresolved: 0,
              }),
            ],
            judgeRuns: [JUDGE_RUN],
          })}
        />,
      );
      const section = within(screen.getByTestId('run-audit')).getByRole('region', {
        name: 'Doer claims',
      });
      expect(within(section).getByTestId('run-audit-claim-counts').textContent).toBe(
        'Claims: 8 claims · 1 code-checked · 5 judged · 3 reviewer-attested · 1 claim-only',
      );
      const claimOnly = within(section).getByTestId('run-audit-claim-only');
      expect(claimOnly.textContent).toBe('1 on the doer’s word alone');
      expect(claimOnly.className).toContain('text-warning');
      expect(within(section).getByTestId('run-audit-judge').textContent).toBe(
        'Judge: 2 rounds · 4 calls · 4 called out · 1 fixed · 1 answered · 1 not re-judged · 1 dropped at a bound',
      );
      expect(within(section).getByTestId('run-audit-judge-unresolved').textContent).toBe(
        '1 unresolved',
      );
      const [retry, api] = within(section).getAllByTestId('run-audit-claim-document');
      if (retry === undefined || api === undefined) throw new Error('two documents');
      expect(retry.textContent).toBe(
        'chk.retrysolution_architect5 claims1 code-checked · 4 judged · 1 reviewer-attested · judge called out 4, 1 fixed, 1 answered1 claim-only1 judge call unresolved',
      );
      expect(api.textContent).toBe(
        'std.apisolution_architect3 claims0 code-checked · 1 judged · 2 reviewer-attested',
      );
    });

    it('names the check that caught each item, a reviewer’s later dispute first', () => {
      render(
        <RunAuditView
          crId={CR}
          response={audited({
            checkSet: 'audit@6',
            readyChecks: [
              caught({ caughtByGate: true, caughtBy: 'gate', outcome: 'confirmed' }),
              caught({
                ref: 'T1',
                kind: 'thread',
                outcome: 'changed',
                caughtByGate: null,
                caughtByReadyCheck: true,
                caughtByJudge: null,
                judgeDropped: null,
                caughtBy: 'ready_check',
              }),
              caught({
                ref: 'chk.retry#4',
                caughtByJudge: true,
                caughtBy: 'judge',
                disputedLater: true,
                disputedBy: 'design_review_l1',
              }),
              caught({ ref: 'std.api#1', judgeDropped: true }),
              caught({ ref: 'doc.x#1', caughtByGate: null, caughtBy: 'unknown' }),
            ],
          })}
        />,
      );
      const section = within(screen.getByTestId('run-audit')).getByRole('region', {
        name: 'Caught in session',
      });
      expect(within(section).getByTestId('run-audit-catch-counts').textContent).toBe(
        'Caught in session: 5 items · gate 1 · ready check 1 · judge 1 · not caught 1 · 1 a reviewer disputed later',
      );
      expect(within(section).getByTestId('run-audit-gate-unknown').textContent).toBe(
        'gate unknown for 1 item',
      );
      const rows = within(section).getAllByTestId('run-audit-catch');
      expect(rows.map((row) => row.textContent)).toEqual([
        'judgechk.retry#4solution_architectdisputed later by design_review_l1',
        'gatechk.retry#1solution_architect · ready turn: confirmed',
        'ready checkT1solution_architect · ready turn: changed',
        'not caughtstd.api#1solution_architect · judge’s call dropped at a bound',
        'gate unknowndoc.x#1solution_architect',
      ]);
      const [disputed] = rows;
      if (disputed === undefined) throw new Error('a disputed row');
      expect(within(disputed).getByText('judge').className).toContain('text-info');
      expect(within(disputed).getByText(/disputed later by/).className).toContain('text-warning');
    });

    it('shows neither section for an audit under an older set', () => {
      render(<RunAuditView crId={CR} response={audited({ checkSet: 'audit@5' })} />);
      const panel = screen.getByTestId('run-audit');
      expect(within(panel).queryByRole('region', { name: 'Doer claims' })).toBeNull();
      expect(within(panel).queryByRole('region', { name: 'Caught in session' })).toBeNull();
    });
  });

  it('says the audit is pending', () => {
    render(
      <RunAuditView
        crId={CR}
        response={{
          state: 'pending',
          recordId: '33333333-3333-4333-8333-333333333333',
          sealedAt: '2026-10-05T12:00:00.000Z',
          generation: 0,
        }}
      />,
    );
    expect(screen.getByTestId('run-audit').textContent).toMatch(/pending/);
  });

  // A redone CR has a run record per run that ended; the panel shows the latest run's and names it
  // (_plans/one-redo-always-available.md 1.8).
  it("names the run a redone CR's audit is of, and no run for a CR that ran once", () => {
    const { unmount } = render(<RunAuditView crId={CR} response={audited({ generation: 1 })} />);
    expect(screen.getByTestId('run-audit-run').textContent).toBe('of run 2, the latest');
    unmount();
    render(<RunAuditView crId={CR} response={audited()} />);
    expect(screen.queryByTestId('run-audit-run')).toBeNull();
  });

  it("says which run's record a redone CR's pending audit is of", () => {
    render(
      <RunAuditView
        crId={CR}
        response={{
          state: 'pending',
          recordId: '33333333-3333-4333-8333-333333333333',
          sealedAt: '2026-10-05T12:00:00.000Z',
          generation: 2,
        }}
      />,
    );
    expect(screen.getByTestId('run-audit').textContent).toMatch(/run record of run 3 is sealed/);
  });

  it('says the run was not recorded', () => {
    render(<RunAuditView crId={CR} response={{ state: 'not_recorded' }} />);
    expect(screen.getByTestId('run-audit').textContent).toMatch(/no run record/);
  });
});

describe('RunAuditPanel', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const props = { crId: CR, apiUrl: 'https://api', accessToken: 't' };

  it('reads the audit once the CR has ended', async () => {
    const fetchMock = vi.fn((_url: string) => Promise.resolve(Response.json({ data: audited() })));
    vi.stubGlobal('fetch', fetchMock);
    render(<RunAuditPanel {...props} status="completed" />);
    await screen.findByTestId('run-audit');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://api/api/change-requests/${CR}/run-audit`);
  });

  // failures-always-visible 3.4 — a read that failed is said, not hidden.
  it('says the audit could not be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    render(<RunAuditPanel {...props} status="completed" />);
    expect((await screen.findByTestId('load-error')).textContent).toContain(
      'Could not load the run audit.',
    );
  });

  it('hands the obligation titles it is given to the audit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            data: audited({
              checkSet: 'audit@4',
              obligations: [
                {
                  ...TITLE_BASE,
                  obligationId: 'chk.retry#2',
                  standing: 'disputed',
                  disputes: 1,
                  disputedBy: ['design_review_ops'],
                },
              ],
            }),
          }),
        ),
      ),
    );
    render(
      <RunAuditPanel
        {...props}
        status="completed"
        obligationTitles={new Map([['chk.retry#2', 'Retries are bounded']])}
      />,
    );
    expect((await screen.findByTestId('run-audit-obligation-title')).textContent).toBe(
      'Retries are bounded',
    );
  });

  it('reads nothing while the CR runs', () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ data: audited() })));
    vi.stubGlobal('fetch', fetchMock);
    render(<RunAuditPanel {...props} status="running" />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('run-audit')).toBeNull();
  });
});
