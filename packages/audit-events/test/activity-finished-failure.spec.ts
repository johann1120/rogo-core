// `activity.finished` says what failed (rogo-mvp `_plans/failure-logging-and-diagnosis.md`, 2.4):
// the ApplicationFailure type, `nonRetryable` and a short, capped message. All three optional, so
// a line written before them still parses.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  activityFinishedPayloadSchema,
  FAILURE_MESSAGE_MAX_CHARS,
  parseAuditEvent,
} from '../src/index.js';

const BASE = { status: 'failed', errorType: 'ApplicationFailure', durationMs: 12, attempt: 1 };

describe('activity.finished failure facts', () => {
  it('a failed row carries the failure type, nonRetryable and a short message', () => {
    const parsed = activityFinishedPayloadSchema.parse({
      ...BASE,
      failureType: 'CrNotFoundError',
      nonRetryable: true,
      failureMessage: 'change request cr_1 not found',
    });
    expect(parsed).toMatchObject({
      failureType: 'CrNotFoundError',
      nonRetryable: true,
      failureMessage: 'change request cr_1 not found',
    });
  });

  it('a message longer than the cap is rejected', () => {
    const result = activityFinishedPayloadSchema.safeParse({
      ...BASE,
      failureMessage: 'x'.repeat(FAILURE_MESSAGE_MAX_CHARS + 1),
    });
    expect(result.success).toBe(false);
    expect(
      activityFinishedPayloadSchema.safeParse({
        ...BASE,
        failureMessage: 'x'.repeat(FAILURE_MESSAGE_MAX_CHARS),
      }).success,
    ).toBe(true);
  });

  it('a row written before the failure facts still parses, without them', () => {
    const old = activityFinishedPayloadSchema.parse(BASE);
    expect(old).not.toHaveProperty('failureType');
    expect(old).not.toHaveProperty('nonRetryable');
    expect(old).not.toHaveProperty('failureMessage');
  });

  it('every frozen activity.finished fixture line still parses', () => {
    const file = path.join(import.meta.dirname, 'fixtures', 'v1', 'activity.finished.jsonl');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixture beside this spec
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(parseAuditEvent(line)).toMatchObject({ ok: true });
    }
  });
});
