// `nameBasedUuid` (_plans/one-citation-reader-and-shared-helpers.md, 6.6): one name and namespace,
// one id, v5-shaped. Its stored bytes per namespace are pinned by
// test/unit/shared/byte-identity.spec.ts.

import { describe, expect, it } from 'vitest';

import { nameBasedUuid } from './name-based-uuid.js';

const V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('nameBasedUuid', () => {
  it('is v5-shaped and the same for the same namespace and name', () => {
    const id = nameBasedUuid('rogo:activity-record\0', 'cr-1/12');
    expect(id).toMatch(V5);
    expect(nameBasedUuid('rogo:activity-record\0', 'cr-1/12')).toBe(id);
  });

  it('differs by namespace and by name', () => {
    const record = nameBasedUuid('rogo:activity-record\0', 'cr-1/12');
    expect(nameBasedUuid('rogo:session-step\0', 'cr-1/12')).not.toBe(record);
    expect(nameBasedUuid('rogo:activity-record\0', 'cr-1/13')).not.toBe(record);
  });
});
