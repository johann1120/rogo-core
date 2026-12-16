import { describe, expect, it } from 'vitest';

import { repoEnvKeyGaps } from '../../../src/change-requests/core/domain/repo-env-keys.js';

describe('repoEnvKeyGaps', () => {
  it('reports only required names, sorted and deduplicated', () => {
    expect(
      repoEnvKeyGaps(['Z', 'EMPTY', 'Z', 'A', 'OK'], {
        keys: ['EMPTY', 'OK', 'OTHER'],
        empty: ['EMPTY', 'OTHER'],
      }),
    ).toEqual({ missing: ['A', 'Z'], empty: ['EMPTY'] });
  });

  it('accepts all present and repos needing no environment', () => {
    expect(repoEnvKeyGaps(['A'], { keys: ['A'], empty: [] })).toEqual({ missing: [], empty: [] });
    expect(repoEnvKeyGaps([], { keys: [], empty: [] })).toEqual({ missing: [], empty: [] });
  });
});
