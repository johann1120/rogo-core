// The CR snapshot's read of `activity_records.submit_rejections`
// (in-session-doer-validation 11.0): opaque JSON in, the refusals the page can
// trust out — in order, each through the one rejection schema.

import { describe, expect, it } from 'vitest';
import { submitRejectionsFromColumn } from '../../../src/change-requests/core/domain/snapshot.js';

describe('submitRejectionsFromColumn', () => {
  it('keeps every refusal in the order the gate recorded it', () => {
    expect(
      submitRejectionsFromColumn([
        {
          kind: 'schema',
          issues: [{ path: 'payload.items.0', code: 'invalid_type' }],
          codes: ['invalid_type'],
        },
        { kind: 'gate', issues: [], codes: ['unknown_section', 'disposition_entry_missing'] },
      ]),
    ).toEqual([
      {
        kind: 'schema',
        issues: [{ path: 'payload.items.0', code: 'invalid_type' }],
        codes: ['invalid_type'],
      },
      { kind: 'gate', issues: [], codes: ['unknown_section', 'disposition_entry_missing'] },
    ]);
  });

  it('reads a refusal recorded before rule codes or issues were kept', () => {
    expect(submitRejectionsFromColumn([{ kind: 'gate' }])).toEqual([{ kind: 'gate', issues: [] }]);
  });

  it('drops an entry that is not a refusal rather than failing the snapshot', () => {
    expect(
      submitRejectionsFromColumn([
        null,
        'refused',
        { kind: 'host', issues: [] },
        { kind: 'gate', issues: [], codes: [''] },
        { kind: 'gate', issues: [], codes: ['unknown_section'] },
      ]),
    ).toEqual([{ kind: 'gate', issues: [], codes: ['unknown_section'] }]);
  });

  it('is null when nothing was recorded, and empty when nothing was refused', () => {
    expect(submitRejectionsFromColumn(null)).toBeNull();
    expect(submitRejectionsFromColumn({ rejections: [] })).toBeNull();
    expect(submitRejectionsFromColumn([])).toEqual([]);
  });
});
