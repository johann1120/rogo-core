import { describe, expect, it } from 'vitest';

import {
  derivePreviewSlot,
  PREVIEW_BLOCK_SIZE,
} from '../../../src/change-requests/core/domain/preview-slot.js';

describe('derivePreviewSlot', () => {
  it('gives two CR numbers on one repo distinct ports and container names', () => {
    const a = derivePreviewSlot('rogo-mvp-test', 42, 5180);
    const b = derivePreviewSlot('rogo-mvp-test', 43, 5180);

    expect(a.port).not.toBe(b.port);
    expect(a.containerName).not.toBe(b.containerName);
  });

  it('is deterministic for the same repo + CR number', () => {
    const first = derivePreviewSlot('rogo-mvp-test', 42, 5180);
    const second = derivePreviewSlot('rogo-mvp-test', 42, 5180);

    expect(second).toEqual(first);
  });

  it('derives the port from portBase + crNumber % PREVIEW_BLOCK_SIZE', () => {
    expect(PREVIEW_BLOCK_SIZE).toBe(20);
    expect(derivePreviewSlot('repo', 42, 5180).port).toBe(5182);
    expect(derivePreviewSlot('repo', 1042, 5180).port).toBe(5182);
  });

  // The block is what `ports.md` registers, so no CR number may ever leave it —
  // the old `% 1000` reached 5436 (prod Postgres) at CR #256.
  it('never leaves the registered block, whatever the CR number', () => {
    for (const n of [0, 1, 19, 20, 256, 257, 999, 1000, 123_456]) {
      const { port } = derivePreviewSlot('repo', n, 5180);
      expect(port).toBeGreaterThanOrEqual(5180);
      expect(port).toBeLessThan(5180 + PREVIEW_BLOCK_SIZE);
    }
  });

  it('names the container rogo-preview-<repoSlug>-<crNumber>, slugified', () => {
    expect(derivePreviewSlot('Rogo MVP Test', 7, 5180).containerName).toBe(
      'rogo-preview-rogo-mvp-test-7',
    );
  });
});
