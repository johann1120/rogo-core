// The panel on the subject (rogo-mvp `_plans/review-panels.md` 5.3, 0.9.0): an
// optional `panel: {role, key?}`, added and never renamed. A line written before
// it still parses and carries none; a member's and a consolidator's line
// round-trip with theirs; a role the contract does not name, or an empty key,
// is refused.

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type AuditEventInput,
  auditSubjectSchema,
  parseAuditEvent,
  SCHEMA_VERSION,
} from '../src/index.js';

import { listFixtureLines } from './_fixtures.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

const SUBJECT = {
  changeRequestId: 'cr_1',
  activityRecordId: '3b1f6c2e-9d4a-5e7b-8c1d-2a3b4c5d6e7f',
  activityType: 'design_review_l2',
} as const;

function review(subject: AuditEventInput['subject']): AuditEventInput {
  return {
    type: 'review.decided',
    subject,
    payload: { verdict: 'reject', by: 'headless', commentCount: 1, evidenceCount: 0 },
  };
}

function asLine(input: AuditEventInput): string {
  return JSON.stringify({
    level: 'info',
    kind: 'audit',
    schemaVersion: SCHEMA_VERSION,
    eventId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    occurredAt: '2026-10-10T09:00:00.000Z',
    source: { service: 'rogo-api', process: 'worker' },
    ...input,
  });
}

describe('the panel on an audit subject', () => {
  it('a line written before panels still parses, with no panel', () => {
    const before = listFixtureLines(FIXTURES).find(
      (fixture) => fixture.version === 1 && !fixture.line.includes('"panel"'),
    );
    expect(before).toBeDefined();
    const result = parseAuditEvent(before?.line ?? '');
    expect(result.ok).toBe(true);
    expect(result.ok && 'panel' in result.event.subject).toBe(false);
  });

  it("a member's line round-trips with its role and key", () => {
    const input = review({ ...SUBJECT, panel: { role: 'member', key: 'm1' } });
    const result = parseAuditEvent(asLine(input));
    expect(result.ok && result.event.subject).toEqual({
      ...SUBJECT,
      panel: { role: 'member', key: 'm1' },
    });
    if (!result.ok) return;
    expect(parseAuditEvent(JSON.stringify(result.event))).toEqual(result);
  });

  it("the consolidator's line round-trips with its role and no key", () => {
    const input = review({ ...SUBJECT, panel: { role: 'consolidator' } });
    const result = parseAuditEvent(asLine(input));
    expect(result.ok && result.event.subject.panel).toEqual({ role: 'consolidator' });
  });

  it('the fixture lines with a panel parse with it', () => {
    const tagged = listFixtureLines(FIXTURES).filter((fixture) => fixture.line.includes('"panel"'));
    expect(tagged.map((fixture) => fixture.file).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'gate.decided.jsonl',
      'review.decided.jsonl',
      // 0.15.0 — a consolidator's verdict with the member disputes it confirmed.
      'review.decided.jsonl',
      // 0.16.0 — a panel member's step session, interrupted.
      'session.interrupted.jsonl',
    ]);
    const panels = tagged.map((fixture) => {
      const result = parseAuditEvent(fixture.line);
      return result.ok ? result.event.subject.panel : result.error;
    });
    expect(panels).toEqual(
      expect.arrayContaining([{ role: 'member', key: 'm1' }, { role: 'consolidator' }]),
    );
  });

  it('refuses a role the contract does not name, and an empty key', () => {
    expect(auditSubjectSchema.safeParse({ ...SUBJECT, panel: { role: 'lead' } }).success).toBe(
      false,
    );
    expect(
      auditSubjectSchema.safeParse({ ...SUBJECT, panel: { role: 'member', key: '' } }).success,
    ).toBe(false);
  });
});
