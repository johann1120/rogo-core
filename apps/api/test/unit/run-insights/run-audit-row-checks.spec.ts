// The audit's row checks (_plans/cr-retro/run-audit-service.md, 2.4–2.6): `run.numbers`,
// `run.document_ledger` and `run.attempts` never fail. They pass with their rows on a run, and
// pass with the run's zeros (or no rows) on a record with no attempt — never not applicable, so
// an audit always has its numbers.

import { describe, expect, it } from 'vitest';

import { runAttempts } from '../../../src/run-insights/core/run-audit/checks/run-attempts.js';
import { runDocumentLedger } from '../../../src/run-insights/core/run-audit/checks/run-document-ledger.js';
import { runNumbers } from '../../../src/run-insights/core/run-audit/checks/run-numbers.js';
import { richView } from '../../fixtures/run-records/rich-view.js';
import { viewOf } from '../../fixtures/run-records/views.js';

const MINUTE = 60_000;

describe('run.numbers@1', () => {
  it('gives the run, step, model, harness and subscription numbers as rows', () => {
    const result = runNumbers.run(richView());
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    const value = (scope: string, key: string, metric: string) =>
      result.rows?.find(
        (r) => r['scope'] === scope && r['key'] === key && r['metric'] === metric,
      )?.['value'];
    expect(value('run', 'run', 'attempts')).toBe(4);
    expect(value('run', 'run', 'retries')).toBe(1);
    expect(value('run', 'run', 'redos')).toBe(1);
    expect(value('run', 'run', 'wall_ms')).toBe(90 * MINUTE);
    expect(value('run', 'run', 'attempts_wall_ms')).toBe(100 * MINUTE);
    expect(value('run', 'run', 'agent_loop_ms')).toBe(500_000);
    expect(value('run', 'run', 'tokens_in')).toBe(3500);
    expect(value('run', 'run', 'tokens_cached')).toBe(300);
    expect(value('run', 'run', 'tokens_out')).toBe(700);
    expect(value('run', 'run', 'cost_usd')).toBe(0.5);
    expect(value('run', 'run', 'ticket_wait_ms')).toBe(30 * MINUTE);
    expect(value('run', 'run', 'unpriced_sessions')).toBe(1);
    expect(value('run', 'run', 'unpriced_subscription_sessions')).toBe(2);
    expect(value('run', 'run', 'expected_gaps')).toBe(1);
    expect(value('run', 'run', 'unexpected_gaps')).toBe(1);
    expect(value('step', 'developer', 'attempts')).toBe(2);
    expect(value('step', 'developer', 'wall_ms')).toBe(55 * MINUTE);
    expect(value('model', 'gpt-x', 'unpriced_sessions')).toBe(1);
    expect(value('model', 'gpt-x', 'tokens_cached')).toBe(300);
    expect(value('harness', 'dsh', 'wall_ms')).toBe(4 * MINUTE);
    expect(value('subscription', 'claude_code', 'cost_usd')).toBe(0.5);
    expect(value('subscription', 'grok', 'unpriced_subscription_sessions')).toBe(1);
    expect(value('subscription', 'dsh', 'sessions')).toBeUndefined();
    expect(result.metrics).toMatchObject({ attempts: 4, cost_usd: 0.5 });
    // Ordered: scope, then key, then metric.
    const scopes = (result.rows ?? []).map((r) => r['scope']);
    expect(scopes.indexOf('subscription')).toBeGreaterThan(scopes.lastIndexOf('run'));
  });

  it("passes with the run's zeros on a record with no attempt", () => {
    const result = runNumbers.run(viewOf());
    expect(result.status).toBe('pass');
    expect(result.rows).toEqual(
      expect.arrayContaining([
        { scope: 'run', key: 'run', metric: 'attempts', value: 0 },
        { scope: 'run', key: 'run', metric: 'cost_usd', value: 0 },
        { scope: 'run', key: 'run', metric: 'wall_ms', value: 90 * MINUTE },
      ]),
    );
    expect((result.rows ?? []).every((r) => r['scope'] === 'run')).toBe(true);
  });
});

describe('run.document_ledger@1', () => {
  it('gives one row per attempt and document, the attestation on the claim it is about', () => {
    const result = runDocumentLedger.run(richView());
    expect(result.status).toBe('pass');
    expect(result.rows).toEqual(
      expect.arrayContaining([
        {
          attemptId: 'sa-rec#1',
          activityType: 'solution_architect',
          documentId: 'rule.a',
          severity: 'blocking',
          claimedStatus: 'holds',
          verified: 'checked',
          attestation: 'confirmed',
          attestedByAttemptId: 'dr-rec#1',
          notDeliveredTo: null,
        },
        {
          attemptId: 'sa-rec#1',
          activityType: 'solution_architect',
          documentId: 'std.b',
          severity: 'advisory',
          claimedStatus: 'holds',
          verified: 'not_checked',
          attestation: null,
          attestedByAttemptId: null,
          notDeliveredTo: null,
        },
        // A failed attempt was delivered its documents and claimed nothing.
        expect.objectContaining({
          attemptId: 'dev-rec#1',
          documentId: 'rule.a',
          severity: 'blocking',
          claimedStatus: null,
        }),
      ]),
    );
    // 2 documents × 4 attempts.
    expect(result.rows).toHaveLength(8);
    expect(result.metrics).toEqual({ rows: 8 });
  });

  it('passes with no rows on a record with no attempt', () => {
    expect(runDocumentLedger.run(viewOf())).toEqual({
      status: 'pass',
      findings: [],
      metrics: { rows: 0 },
      rows: [],
    });
  });
});

describe('run.attempts@1', () => {
  it('gives one row per attempt: step, status, trigger, error, route, start, duration, waits', () => {
    const result = runAttempts.run(richView());
    expect(result.status).toBe('pass');
    expect(result.rows?.map((r) => r['attemptId'])).toEqual([
      'sa-rec#1',
      'dr-rec#1',
      'dev-rec#1',
      'dev-rec#2',
    ]);
    expect(result.rows?.[0]).toMatchObject({
      activityType: 'solution_architect',
      status: 'success',
      trigger: 'first',
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      subscription: 'claude_code',
      durationMs: 40 * MINUTE,
      ticketWaitMs: 30 * MINUTE,
    });
    expect(result.rows?.[2]).toMatchObject({
      status: 'failed',
      error: 'the vendor failed',
      harness: 'codex',
      subscription: 'codex',
    });
    expect(result.rows?.[1]).toMatchObject({ harness: 'dsh', subscription: null });
  });

  it('passes with no rows on a record with no attempt', () => {
    expect(runAttempts.run(viewOf())).toEqual({
      status: 'pass',
      findings: [],
      metrics: { attempts: 0 },
      rows: [],
    });
  });
});
