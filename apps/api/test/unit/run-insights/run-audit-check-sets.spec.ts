// The audit's check sets and their registry (_plans/cr-retro/run-audit-service.md, 2.0 and 2.7):
// `audit@1` to `audit@13` resolve to exactly their checks in order, `audit@13` is current
// (`audit@12`, CR-17's `run.numbers@2`, with design-levels-adoption 10.1's `designs.size@1`;
// develop's review-cycle checks remain in `audit@10` and `audit@11`),
// an unknown or empty set throws, every check gives the same
// result twice on the same view (rule.rule-checks-are-pure) and none throws on a full or an empty
// record, an older set still gives its own results, and each set run through the Run Analysis
// Service keeps its rows and findings — step and key — across a reload.

import { randomUUID } from 'node:crypto';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import {
  type CheckOutcome,
  CheckRegistry,
  runChecks,
} from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { rulesAnswerOf } from '../../../src/run-insights/core/run-analysis/domain/rules-answer.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  AUDIT_SETS,
  CURRENT_AUDIT_SET,
  registerAuditChecks,
  setVersionOf,
  severityOf,
} from '../../../src/run-insights/core/run-audit/check-sets.js';
import { AUDIT_CHECKS } from '../../../src/run-insights/core/run-audit/checks/index.js';
import {
  MANIFEST_SCHEMA_VERSION,
  type Manifest,
  manifestDigest,
} from '../../../src/run-insights/core/run-record/domain/manifest.js';
import { jsonPart } from '../../../src/run-insights/core/run-record/domain/part.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { richView } from '../../fixtures/run-records/rich-view.js';
import { viewOf } from '../../fixtures/run-records/views.js';

const AUDIT_1 = [
  'documents.unanswered@1',
  'documents.missing@1',
  'documents.not_checked@1',
  'documents.truncated@1',
  'documents.fresh_fallback@1',
  'documents.disputed@1',
  'documents.unattested@1',
  'gates.failed@1',
  'gates.bypassed@1',
  'submits.rejected@1',
  'steps.failed@1',
  'steps.overran@1',
  'tickets.waited@1',
  'cost.unpriced@1',
  'subscriptions.failovers@1',
  'record.gaps@1',
  'run.numbers@1',
  'run.document_ledger@1',
  'run.attempts@1',
];

// `audit@1` with the document ledger's checks at `@2` (members left out) and the panels that ran on
// one family (_plans/review-panels.md, 5.3).
const AUDIT_2 = [
  'documents.unanswered@1',
  'documents.missing@1',
  'documents.not_checked@1',
  'documents.truncated@1',
  'documents.fresh_fallback@1',
  'documents.disputed@2',
  'documents.unattested@2',
  'gates.failed@1',
  'gates.bypassed@1',
  'submits.rejected@1',
  'steps.failed@1',
  'steps.overran@1',
  'tickets.waited@1',
  'cost.unpriced@1',
  'subscriptions.failovers@1',
  'panels.one_family@1',
  'record.gaps@1',
  'run.numbers@1',
  'run.document_ledger@2',
  'run.attempts@1',
];

// `audit@2` with `steps.overran@2` in place of `@1`: the overrun window from the CR's frozen step
// timeout (_plans/settings-registry/step-execution-limits.md, 4.2).
const AUDIT_3 = AUDIT_2.map((id) => (id === 'steps.overran@1' ? 'steps.overran@2' : id));

// `audit@3` with the document ledger's checks at obligation granularity, and the coverage gauge's
// rows (design-review-convergence 7.9, 7.10).
const AUDIT_4 = [
  'documents.unanswered@1',
  'documents.missing@1',
  'documents.not_checked@1',
  'documents.truncated@1',
  'documents.fresh_fallback@1',
  'obligations.unanswered@1',
  'obligations.unattested@1',
  'obligations.disputed@1',
  'obligations.ledger_mismatch@1',
  'findings.off_list@1',
  'gates.failed@1',
  'gates.bypassed@1',
  'submits.rejected@1',
  'steps.failed@1',
  'steps.overran@2',
  'tickets.waited@1',
  'cost.unpriced@1',
  'subscriptions.failovers@1',
  'panels.one_family@1',
  'record.gaps@1',
  'run.numbers@1',
  'run.obligation_ledger@1',
  'run.coverage@1',
  'run.attempts@1',
];

// `audit@4` with the review protocol's checks (design-review-convergence 8.8, 8.9): threads owed a
// reply at seal, threads that went to a person, the ready-for-review turn against later disputes,
// and the threads' rows.
const AUDIT_5 = [
  ...AUDIT_4.slice(0, AUDIT_4.indexOf('gates.failed@1')),
  'threads.unanswered@1',
  'threads.escalated@1',
  'review.ready_check@1',
  ...AUDIT_4.slice(AUDIT_4.indexOf('gates.failed@1'), AUDIT_4.indexOf('run.attempts@1')),
  'run.review_threads@1',
  'run.attempts@1',
];

// `audit@5` with the attestation quality (in-session-doer-validation 10.3): confirms without a
// reason and confirm rate per reviewer, and the member disputes a consolidator confirmed; and
// 10.4: the doer's claims by what backed them, and the ready check at `@2`, split by which of the
// doer's checks caught each item.
const AUDIT_6 = [
  ...AUDIT_5.slice(0, AUDIT_5.indexOf('review.ready_check@1')),
  'review.ready_check@2',
  'attestation.quality@1',
  'doer.claims@1',
  ...AUDIT_5.slice(AUDIT_5.indexOf('review.ready_check@1') + 1),
];
const AUDIT_6_ADDS = ['review.ready_check@2', 'attestation.quality@1', 'doer.claims@1'];

// `audit@6` with `obligations.unattested@2` in its `@1`'s place (obligation-list-review-and-scoped-
// revision 4.3): a confirm a reviewer carried is not an unattested obligation.
const AUDIT_7 = AUDIT_6.map((id) =>
  id === 'obligations.unattested@1' ? 'obligations.unattested@2' : id,
);

// `audit@7` with the step-ins' rows (04-join-any-session, "Audit and run audit"): information only.
const AUDIT_8 = [...AUDIT_7, 'steps.stepped_in@1'];
// `audit@8` with `run.coverage@2` in `@1`'s place (15-functional-domain-gates, "Drift").
const AUDIT_9 = AUDIT_8.map((id) => (id === 'run.coverage@1' ? 'run.coverage@2' : id));
// `audit@9` with the review cycle's live metrics, last (verified-review-cycle 0.5).
const AUDIT_10_ADDS = [
  'gates.rounds@1',
  'findings.origin@1',
  'verdicts.flipped@1',
  'findings.escaped@1',
  'fixes.bad@1',
];
const AUDIT_10 = [...AUDIT_9, ...AUDIT_10_ADDS];
// `audit@10` with `findings.escaped@2` in place of `@1` (verified-review-cycle 7.3).
const AUDIT_11 = AUDIT_10.map((id) => (id === 'findings.escaped@1' ? 'findings.escaped@2' : id));
// `audit@11` with `run.numbers@2` in `@1`'s place (CR-17): charged apart from estimated.
const AUDIT_12 = AUDIT_11.map((id) => (id === 'run.numbers@1' ? 'run.numbers@2' : id));
// `audit@12` with `designs.size@1` (design-levels-adoption 10.1): each design's pages and claims.
const AUDIT_13 = [...AUDIT_12, 'designs.size@1'];
const AUDIT_14 = [...AUDIT_13, 'run.check_waivers@1'];

const REVIEW_CHECKS = new Map([
  ['obligations.unanswered@1', 'obligations.unanswered@2'],
  ['findings.off_list@1', 'findings.off_list@2'],
  ['run.obligation_ledger@1', 'run.obligation_ledger@2'],
  ['obligations.disputed@1', 'obligations.disputed@2'],
  ['obligations.ledger_mismatch@1', 'obligations.ledger_mismatch@2'],
  ['doer.claims@1', 'doer.claims@2'],
  ['verdicts.flipped@1', 'verdicts.flipped@2'],
  ['findings.escaped@2', 'findings.escaped@3'],
  ['obligations.unattested@2', 'obligations.unattested@3'],
  ['gates.rounds@1', 'gates.rounds@2'],
]);
const AUDIT_15 = AUDIT_14.map((id) => REVIEW_CHECKS.get(id) ?? id);

const sorted = (ids: readonly string[]): string[] => ids.toSorted((a, b) => a.localeCompare(b));

// A run's outcomes but the overrun check's, the one audit@3 changes.
const rest = (outcomes: CheckOutcome[]): CheckOutcome[] =>
  outcomes.filter((o) => !o.checkId.startsWith('steps.overran@'));

describe('the audit check sets', () => {
  it('resolves audit@1 to audit@15 to exactly their checks in order', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    expect(registry.resolve('audit@1').map((check) => check.id)).toEqual(AUDIT_1);
    expect(registry.resolve('audit@2').map((check) => check.id)).toEqual(AUDIT_2);
    expect(registry.resolve('audit@3').map((check) => check.id)).toEqual(AUDIT_3);
    expect(registry.resolve('audit@4').map((check) => check.id)).toEqual(AUDIT_4);
    expect(registry.resolve('audit@5').map((check) => check.id)).toEqual(AUDIT_5);
    expect(registry.resolve('audit@6').map((check) => check.id)).toEqual(AUDIT_6);
    expect(registry.resolve('audit@7').map((check) => check.id)).toEqual(AUDIT_7);
    expect(registry.resolve('audit@8').map((check) => check.id)).toEqual(AUDIT_8);
    expect(registry.resolve('audit@9').map((check) => check.id)).toEqual(AUDIT_9);
    expect(registry.resolve('audit@10').map((check) => check.id)).toEqual(AUDIT_10);
    expect(registry.resolve('audit@11').map((check) => check.id)).toEqual(AUDIT_11);
    expect(registry.resolve('audit@12').map((check) => check.id)).toEqual(AUDIT_12);
    expect(registry.resolve('audit@13').map((check) => check.id)).toEqual(AUDIT_13);
    expect(registry.resolve('audit@14').map((check) => check.id)).toEqual(AUDIT_14);
    expect(registry.resolve('audit@15').map((check) => check.id)).toEqual(AUDIT_15);
    expect(CURRENT_AUDIT_SET).toBe('audit@15');
    expect(AUDIT_SETS['audit@1']).toEqual(AUDIT_1);
    expect(AUDIT_SETS['audit@2']).toEqual(AUDIT_2);
    expect(AUDIT_SETS['audit@3']).toEqual(AUDIT_3);
    expect(AUDIT_SETS['audit@4']).toEqual(AUDIT_4);
    expect(AUDIT_SETS['audit@5']).toEqual(AUDIT_5);
    expect(AUDIT_SETS['audit@6']).toEqual(AUDIT_6);
    expect(AUDIT_SETS['audit@7']).toEqual(AUDIT_7);
    expect(AUDIT_SETS['audit@8']).toEqual(AUDIT_8);
    expect(AUDIT_SETS['audit@9']).toEqual(AUDIT_9);
    expect(AUDIT_SETS['audit@10']).toEqual(AUDIT_10);
    expect(AUDIT_SETS['audit@11']).toEqual(AUDIT_11);
    expect(AUDIT_SETS['audit@12']).toEqual(AUDIT_12);
    expect(AUDIT_SETS['audit@13']).toEqual(AUDIT_13);
    expect(AUDIT_SETS['audit@14']).toEqual(AUDIT_14);
    expect(AUDIT_SETS['audit@15']).toEqual(AUDIT_15);
    // audit@11 and audit@12 agree on every check but run.numbers.
    expect(AUDIT_11.filter((id) => !AUDIT_12.includes(id))).toEqual(['run.numbers@1']);
    expect(AUDIT_12.filter((id) => !AUDIT_11.includes(id))).toEqual(['run.numbers@2']);
    expect(AUDIT_12.indexOf('run.numbers@2')).toBe(AUDIT_11.indexOf('run.numbers@1'));
    expect(registry.setNames()).toEqual([
      'audit@1',
      'audit@2',
      'audit@3',
      'audit@4',
      'audit@5',
      'audit@6',
      'audit@7',
      'audit@8',
      'audit@9',
      'audit@10',
      'audit@11',
      'audit@12',
      'audit@13',
      'audit@14',
      'audit@15',
    ]);
    // Every registered check is in a set, and registered once.
    expect(sorted(AUDIT_CHECKS.map((check) => check.id))).toEqual(
      sorted([
        ...new Set([
          ...AUDIT_1,
          ...AUDIT_2,
          ...AUDIT_3,
          ...AUDIT_4,
          ...AUDIT_5,
          ...AUDIT_6,
          ...AUDIT_7,
          ...AUDIT_8,
          ...AUDIT_9,
          ...AUDIT_10,
          ...AUDIT_11,
          ...AUDIT_12,
          ...AUDIT_13,
          ...AUDIT_14,
          ...AUDIT_15,
        ]),
      ]),
    );
    // audit@2 changes only the ledger's checks and adds one.
    expect(AUDIT_1.filter((id) => !AUDIT_2.includes(id))).toEqual([
      'documents.disputed@1',
      'documents.unattested@1',
      'run.document_ledger@1',
    ]);
    expect(AUDIT_2.filter((id) => !AUDIT_1.includes(id))).toEqual([
      'documents.disputed@2',
      'documents.unattested@2',
      'panels.one_family@1',
      'run.document_ledger@2',
    ]);
    // audit@3 changes only the overrun check, in its place.
    expect(AUDIT_2.filter((id) => !AUDIT_3.includes(id))).toEqual(['steps.overran@1']);
    expect(AUDIT_3.filter((id) => !AUDIT_2.includes(id))).toEqual(['steps.overran@2']);
    expect(AUDIT_3.indexOf('steps.overran@2')).toBe(AUDIT_2.indexOf('steps.overran@1'));
    // audit@4 trades the per-document ledger for the obligation ledger and adds the coverage rows.
    expect(AUDIT_3.filter((id) => !AUDIT_4.includes(id))).toEqual([
      'documents.disputed@2',
      'documents.unattested@2',
      'run.document_ledger@2',
    ]);
    expect(AUDIT_4.filter((id) => !AUDIT_3.includes(id))).toEqual([
      'obligations.unanswered@1',
      'obligations.unattested@1',
      'obligations.disputed@1',
      'obligations.ledger_mismatch@1',
      'findings.off_list@1',
      'run.obligation_ledger@1',
      'run.coverage@1',
    ]);
    // audit@5 only adds: the review protocol's checks and rows.
    expect(AUDIT_4.filter((id) => !AUDIT_5.includes(id))).toEqual([]);
    expect(AUDIT_5.filter((id) => !AUDIT_4.includes(id))).toEqual([
      'threads.unanswered@1',
      'threads.escalated@1',
      'review.ready_check@1',
      'run.review_threads@1',
    ]);
    // audit@6 adds the attestation quality and the doer's claims, and moves the ready check to @2.
    expect(AUDIT_5.filter((id) => !AUDIT_6.includes(id))).toEqual(['review.ready_check@1']);
    expect(AUDIT_6.filter((id) => !AUDIT_5.includes(id))).toEqual(AUDIT_6_ADDS);
    // audit@7 changes only the unattested check, in its place.
    expect(AUDIT_6.filter((id) => !AUDIT_7.includes(id))).toEqual(['obligations.unattested@1']);
    expect(AUDIT_7.filter((id) => !AUDIT_6.includes(id))).toEqual(['obligations.unattested@2']);
    expect(AUDIT_7.indexOf('obligations.unattested@2')).toBe(
      AUDIT_6.indexOf('obligations.unattested@1'),
    );
    // audit@8 only adds the step-ins' rows, last.
    expect(AUDIT_7.filter((id) => !AUDIT_8.includes(id))).toEqual([]);
    expect(AUDIT_8.filter((id) => !AUDIT_7.includes(id))).toEqual(['steps.stepped_in@1']);
    expect(severityOf('steps.stepped_in@1')).toBe('advisory');
    // audit@10 keeps every audit@9 check in its place and adds the review cycle's five, last —
    // none named after `doer.claims@1`, which means obligation answers.
    expect(AUDIT_10.slice(0, AUDIT_9.length)).toEqual(AUDIT_9);
    expect(AUDIT_10.filter((id) => !AUDIT_9.includes(id))).toEqual(AUDIT_10_ADDS);
    expect(AUDIT_10_ADDS.some((id) => id.startsWith('doer.'))).toBe(false);
  });

  it('leaves audit@14 as it was: audit@15 changes only the review checks, with the same status on a handoff record', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    for (const view of [richView(), viewOf()]) {
      const v14 = runChecks([view], registry.resolve('audit@14'));
      const v15 = runChecks([view], registry.resolve('audit@15'));
      expect(v15.filter((o) => o.status === 'error')).toEqual([]);
      expect(v15).toHaveLength(v14.length);
      for (const [index, before] of v14.entries()) {
        const after = v15.at(index);
        if (REVIEW_CHECKS.has(before.checkId)) {
          expect(after?.checkId).toBe(REVIEW_CHECKS.get(before.checkId));
          expect([before.checkId, after?.status]).toEqual([before.checkId, before.status]);
        } else expect(after).toEqual(before);
      }
    }
  });

  it('leaves audit@9 as it was: audit@10 gives its results, plus the review cycle’s', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    expect(AUDIT_SETS['audit@9']).toHaveLength(31);
    for (const view of [richView(), viewOf()]) {
      const v9 = runChecks([view], registry.resolve('audit@9'));
      const v10 = runChecks([view], registry.resolve('audit@10'));
      expect(v10.slice(0, AUDIT_9.length)).toEqual(v9);
      expect(v10.slice(AUDIT_9.length).map((o) => o.checkId)).toEqual(AUDIT_10_ADDS);
      expect(v10.filter((o) => o.status === 'error')).toEqual([]);
    }
  });

  it('runs audit@7 as before: audit@8 gives the same results, plus the step-ins’ rows', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    for (const view of [richView(), viewOf()]) {
      const v7 = runChecks([view], registry.resolve('audit@7'));
      const v8 = runChecks([view], registry.resolve('audit@8'));
      expect(v8.slice(0, -1)).toEqual(v7);
      expect(v8.at(-1)).toMatchObject({ checkId: 'steps.stepped_in@1', status: 'not_applicable' });
    }
  });

  it('runs audit@6 as before: audit@7 gives the same results on a run that carried no confirm', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    for (const view of [richView(), viewOf()]) {
      const v6 = runChecks([view], registry.resolve('audit@6'));
      const v7 = runChecks([view], registry.resolve('audit@7'));
      expect(v6.map((o) => o.checkId)).toEqual(AUDIT_6);
      expect(
        v7.map((o) => ({ ...o, checkId: o.checkId.replace('unattested@2', 'unattested@1') })),
      ).toEqual(v6);
    }
  });

  it('runs audit@5 as before: audit@6 gives the same results but for the checks it changes', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    for (const view of [richView(), viewOf()]) {
      const v5 = runChecks([view], registry.resolve('audit@5'));
      const v6 = runChecks([view], registry.resolve('audit@6'));
      expect(v5.map((o) => o.checkId)).toEqual(AUDIT_5);
      expect(v6.filter((o) => !AUDIT_6_ADDS.includes(o.checkId))).toEqual(
        v5.filter((o) => o.checkId !== 'review.ready_check@1'),
      );
    }
  });

  it('runs audit@2 and audit@3 alike but for the overrun check', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    for (const view of [richView(), viewOf()]) {
      const v2 = runChecks([view], registry.resolve('audit@2'));
      const v3 = runChecks([view], registry.resolve('audit@3'));
      expect(rest(v3)).toEqual(rest(v2));
    }
    // The rich view's developer worked 50 minutes: past @1's 45, within @2's 90 at the default.
    const overran = (set: string) =>
      runChecks([richView()], registry.resolve(set)).find((o) =>
        o.checkId.startsWith('steps.overran@'),
      );
    expect(overran('audit@2')).toMatchObject({ checkId: 'steps.overran@1', status: 'fail' });
    expect(overran('audit@3')).toMatchObject({
      checkId: 'steps.overran@2',
      status: 'pass',
      metrics: { windowMs: 5_400_000 },
    });
  });

  it('throws on an unknown set, an empty one, and nothing to run', () => {
    const registry = registerAuditChecks(new CheckRegistry());
    expect(() => registry.resolve('audit@16')).toThrow(/no check set "audit@16"/);
    expect(() => registry.resolve([])).toThrow(/no rule check to run/);
    expect(() => registry.defineSet('empty@1', [])).toThrow(/names no rule check/);
    expect(() => registry.defineSet('audit@1', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@2', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@3', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@4', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@5', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@6', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@7', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@8', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@9', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@10', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@11', ['run.numbers@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@12', ['run.numbers@2'])).toThrow(/already defined/);
    expect(() => registry.defineSet('audit@13', ['designs.size@1'])).toThrow(/already defined/);
    expect(() => registry.defineSet('typo@1', ['run.number@1'])).toThrow(
      /no rule check "run.number@1"/,
    );
    expect(() => registry.defineSet('twice@1', ['run.numbers@1', 'run.numbers@1'])).toThrow(
      /twice/,
    );
    // A list of ids still resolves, in its own order.
    expect(registry.resolve(['run.attempts@1', 'gates.failed@1']).map((c) => c.id)).toEqual([
      'run.attempts@1',
      'gates.failed@1',
    ]);
  });

  it('keys a set by its version, and says which checks block', () => {
    expect(setVersionOf('audit@1')).toBe(1);
    expect(setVersionOf('audit@12')).toBe(12);
    expect(() => setVersionOf('audit')).toThrow(/no version/);
    expect(AUDIT_1.filter((id) => severityOf(id) === 'blocking')).toEqual([
      'documents.unanswered@1',
      'documents.missing@1',
      'documents.not_checked@1',
      'documents.disputed@1',
      'documents.unattested@1',
      'gates.failed@1',
    ]);
    expect(setVersionOf('audit@2')).toBe(2);
    expect(AUDIT_2.filter((id) => severityOf(id) === 'blocking')).toEqual([
      'documents.unanswered@1',
      'documents.missing@1',
      'documents.not_checked@1',
      'documents.disputed@2',
      'documents.unattested@2',
      'gates.failed@1',
    ]);
    expect(severityOf('panels.one_family@1')).toBe('advisory');
    expect(setVersionOf('audit@3')).toBe(3);
    expect(AUDIT_3.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_2.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(severityOf('steps.overran@2')).toBe('advisory');
    expect(setVersionOf('audit@4')).toBe(4);
    expect(AUDIT_4.filter((id) => severityOf(id) === 'blocking')).toEqual([
      'documents.unanswered@1',
      'documents.missing@1',
      'documents.not_checked@1',
      'obligations.unanswered@1',
      'obligations.unattested@1',
      'obligations.disputed@1',
      'obligations.ledger_mismatch@1',
      'findings.off_list@1',
      'gates.failed@1',
    ]);
    expect(severityOf('run.obligation_ledger@1')).toBe('advisory');
    expect(severityOf('run.coverage@1')).toBe('advisory');
    expect(setVersionOf('audit@5')).toBe(5);
    // The review protocol's checks are advisory: audit@5 blocks on what audit@4 blocks on.
    expect(AUDIT_5.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_4.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(severityOf('threads.unanswered@1')).toBe('advisory');
    expect(severityOf('threads.escalated@1')).toBe('advisory');
    expect(severityOf('run.review_threads@1')).toBe('advisory');
    expect(setVersionOf('audit@6')).toBe(6);
    // Its new checks are advisory: audit@6 blocks on what audit@5 blocks on.
    expect(AUDIT_6.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_5.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(severityOf('attestation.quality@1')).toBe('advisory');
    expect(severityOf('doer.claims@1')).toBe('advisory');
    expect(severityOf('review.ready_check@2')).toBe('advisory');
    expect(setVersionOf('audit@7')).toBe(7);
    // audit@7 blocks on what audit@6 blocks on, the unattested check at @2 in its place.
    expect(AUDIT_7.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_6.filter((id) => severityOf(id) === 'blocking').map((id) =>
        id === 'obligations.unattested@1' ? 'obligations.unattested@2' : id,
      ),
    );
    expect(setVersionOf('audit@8')).toBe(8);
    // audit@8 blocks on what audit@7 blocks on: the step-ins' rows never fail.
    expect(AUDIT_8.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_7.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(setVersionOf('audit@9')).toBe(9);
    // audit@9 blocks on what audit@8 blocks on: the coverage rows never fail.
    expect(severityOf('run.coverage@2')).toBe('advisory');
    expect(AUDIT_9.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_8.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(setVersionOf('audit@10')).toBe(10);
    // audit@10 blocks on what audit@9 blocks on: the review cycle's checks are advisory.
    for (const id of AUDIT_10_ADDS) expect(severityOf(id), id).toBe('advisory');
    expect(AUDIT_10.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_9.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(setVersionOf('audit@11')).toBe(11);
    // audit@11 blocks on what audit@10 blocks on: findings.escaped@2 is advisory.
    expect(severityOf('findings.escaped@2')).toBe('advisory');
    expect(AUDIT_11.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_10.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(setVersionOf('audit@12')).toBe(12);
    // audit@12 blocks on what audit@11 blocks on: the numbers never fail.
    expect(severityOf('run.numbers@2')).toBe('advisory');
    expect(AUDIT_12.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_11.filter((id) => severityOf(id) === 'blocking'),
    );
    expect(setVersionOf('audit@13')).toBe(13);
    // audit@13 blocks on what audit@12 blocks on: a design's size is a guide, never a gate.
    expect(severityOf('designs.size@1')).toBe('advisory');
    expect(AUDIT_13.filter((id) => severityOf(id) === 'blocking')).toEqual(
      AUDIT_12.filter((id) => severityOf(id) === 'blocking'),
    );
  });

  it('gives the same result twice on the same view, and never throws', () => {
    for (const view of [richView(), viewOf()]) {
      for (const check of AUDIT_CHECKS) {
        expect(check.run(view), check.id).toEqual(check.run(view));
      }
      const outcomes = runChecks([view], AUDIT_CHECKS);
      expect(outcomes.filter((o) => o.status === 'error')).toEqual([]);
    }
  });

  it('sets a step and a key on every finding', () => {
    const findings = AUDIT_CHECKS.flatMap((check) => check.run(richView()).findings);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.step, finding.category).toEqual(expect.any(String));
      expect(finding.key, finding.category).toEqual(expect.any(String));
    }
  });

  // The overrun check each set runs, and how it ends on the rich view: its developer worked 50
  // minutes, past @1's 45 and within @2's 90 (no `cr` part here, so the default timeout).
  it.each([
    ['audit@1', AUDIT_1, 'steps.overran@1', 'fail'],
    ['audit@2', AUDIT_2, 'steps.overran@1', 'fail'],
    ['audit@3', AUDIT_3, 'steps.overran@2', 'pass'],
    ['audit@4', AUDIT_4, 'steps.overran@2', 'pass'],
    ['audit@5', AUDIT_5, 'steps.overran@2', 'pass'],
    ['audit@6', AUDIT_6, 'steps.overran@2', 'pass'],
    ['audit@7', AUDIT_7, 'steps.overran@2', 'pass'],
    ['audit@8', AUDIT_8, 'steps.overran@2', 'pass'],
    ['audit@9', AUDIT_9, 'steps.overran@2', 'pass'],
    ['audit@10', AUDIT_10, 'steps.overran@2', 'pass'],
  ])('runs %s by name through the analysis service, its rows and findings kept', async (set, ids, overranId, overranStatus) => {
    const records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    const crId = randomUUID();
    const view = richView();
    const parts = view.attempts.map((attempt) => ({
      role: `attempts/${attempt.key}`,
      part: jsonPart('attempt', {
        record: {
          id: attempt.activityRecordId,
          activityType: attempt.activityType,
          status: attempt.status,
          startedAt: attempt.startedAt,
          completedAt: attempt.completedAt,
          errorMessage: attempt.errorMessage,
          documentsDelivered: attempt.documentsDelivered,
          outputData: attempt.outputData,
          submitAttempts: attempt.submitAttempts,
          submitRejections: attempt.submitRejections,
          trigger: attempt.trigger,
          timing: attempt.timing,
        },
        sessions: attempt.sessions,
        modelRequests: attempt.modelRequests,
        turns: [],
        comments: [],
        tickets: attempt.tickets,
      }),
    }));
    await records.putParts(parts.map((p) => p.part));
    const refs = parts.map((p) => ({ role: p.role, kind: 'attempt', digest: p.part.digest }));
    const manifest: Manifest = {
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      changeRequestId: crId,
      crNumber: 7,
      customerId: null,
      repositoryId: null,
      kind: 'final',
      asOf: view.asOf,
      crStatus: 'completed',
      parts: refs,
      codeRefs: { base: null, attempts: [], finalHead: null, redoHeads: [], prUrl: null },
      rogoShas: [],
      gaps: view.gaps,
    };
    const recordId = randomUUID();
    await records.putRecord(
      {
        id: recordId,
        changeRequestId: crId,
        crNumber: 7,
        customerId: null,
        repositoryId: null,
        kind: 'final',
        asOf: new Date(view.asOf),
        crStatus: 'completed',
        manifest,
        manifestDigest: manifestDigest(manifest),
        gaps: view.gaps,
      },
      refs,
    );
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: registerAuditChecks(new CheckRegistry()),
      logger: pino({ level: 'silent' }),
    });

    const analysis = await service.runChecks({ recordIds: [recordId] }, set, {
      kind: 'service',
      name: 'run-audit',
    });
    const reloaded = await service.answerOf(analysis.id);
    const answer = reloaded === null ? null : rulesAnswerOf(reloaded);
    expect(answer?.outcomes.map((o) => o.checkId)).toEqual(ids);
    expect(answer?.outcomes.filter((o) => o.status === 'error')).toEqual([]);
    expect(answer?.records).toEqual([
      expect.objectContaining({ recordId, crNumber: 7, kind: 'final', crStatus: 'completed' }),
    ]);
    // The set's own run.numbers: @1 through audit@9, @2 from audit@10.
    const numbers = answer?.outcomes.find((o) => o.checkId.startsWith('run.numbers@'));
    expect(numbers?.rows).toEqual(
      expect.arrayContaining([{ scope: 'run', key: 'run', metric: 'attempts', value: 4 }]),
    );
    const failed = answer?.outcomes.filter((o) => o.status === 'fail').map((o) => o.checkId);
    expect(failed).toEqual(
      expect.arrayContaining([
        'documents.missing@1',
        'submits.rejected@1',
        'steps.failed@1',
        'subscriptions.failovers@1',
        'record.gaps@1',
      ]),
    );
    expect(answer?.outcomes.find((o) => o.checkId === overranId)?.status).toBe(overranStatus);
    const findings = await service.findingsOf(analysis.id);
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkOrKind: 'documents.missing@1',
          step: 'design_review',
          key: 'rule.a',
          severity: 'major',
        }),
        expect.objectContaining({
          checkOrKind: 'subscriptions.failovers@1',
          step: 'developer',
          key: 'codex/gpt-5>grok/grok-5:vendor_failed',
        }),
      ]),
    );
    expect(findings.every((f) => f.step !== undefined && f.key !== undefined)).toBe(true);
  });
});
