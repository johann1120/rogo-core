import { describe, expect, it } from 'vitest';
import type { Description, DescriptionRevision } from '../domain/types.js';
import { descriptionDigest, nextRevision, restoredBody } from './revisions.js';

describe('description revisions', () => {
  const current: Description = {
    customerId: 'customer',
    subject: { kind: 'feature', id: 'feature' },
    body: 'First',
    revision: 1,
    updatedAt: '2026-11-11T00:00:00.000Z',
  };
  it('starts at one, preserves an unchanged body, and increments an edit', () => {
    expect(nextRevision(null, 'First')).toBe(1);
    expect(nextRevision(current, 'First')).toBe(1);
    expect(nextRevision(current, 'Second')).toBe(2);
    expect(descriptionDigest('First')).toHaveLength(64);
    expect(descriptionDigest('First')).not.toBe(descriptionDigest('First '));
  });
  it('reads the retained body and refuses a missing revision without mutating history', () => {
    const previous: DescriptionRevision = {
      ...current,
      id: 'revision',
      digest: descriptionDigest(current.body),
      by: 'person',
      source: 'person',
      sourceNoteIds: [],
      opId: 'operation',
    };
    expect(restoredBody([previous], 1)).toBe('First');
    expect(() => restoredBody([previous], 2)).toThrow('Description revision not found');
    expect(previous.body).toBe('First');
  });
});
