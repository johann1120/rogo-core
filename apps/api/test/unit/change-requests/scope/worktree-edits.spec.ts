// `restore_file` (model-step-tools 4.3): a file put back as it was at the RUNNING PHASE's start —
// so a two-phase change restored in phase 2 keeps phase 1's commit — refused for Rogo's records,
// for a path outside the phase's files and for one that climbs out of the worktree.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree this spec creates */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type EditPolicy,
  restoreFile,
} from '../../../../src/change-requests/core/scope/worktree-edits.js';

let worktree: string;

// What each ref held: the change's base, and phase 2's start — phase 1's commit on top of it.
const AT = new Map<string, ReadonlyMap<string, string>>([
  ['base', new Map([['src/a.ts', 'base\n']])],
  ['phase-2-start', new Map([['src/a.ts', 'phase 1\n']])],
]);
const readAt = (ref: string, rel: string): Promise<string | null> =>
  Promise.resolve(AT.get(ref)?.get(rel) ?? null);

function policy(over: Partial<EditPolicy> = {}): EditPolicy {
  return {
    worktreePath: worktree,
    permitted: ['src/a.ts', 'src/b.ts'],
    provenance: { exportedPaths: [] },
    ...over,
  };
}

beforeEach(() => {
  worktree = mkdtempSync(path.join(tmpdir(), 'rogo-restore-'));
  writeFileSync(path.join(worktree, 'src-placeholder'), '');
});

afterEach(() => {
  rmSync(worktree, { recursive: true, force: true });
});

describe('restore_file', () => {
  it("restores to the running phase's start, keeping phase 1's commit", async () => {
    const restored = await restoreFile('src/a.ts', policy(), 'phase-2-start', readAt);
    expect(restored).toEqual({ path: 'src/a.ts', restored: 'content', from: 'phase-2-start' });
    expect(readFileSync(path.join(worktree, 'src/a.ts'), 'utf8')).toBe('phase 1\n');
  });

  it('removes a file the phase start did not have', async () => {
    writeFileSync(path.join(worktree, 'src-b'), 'x');
    const restored = await restoreFile('src/b.ts', policy(), 'phase-2-start', readAt);
    expect(restored.restored).toBe('removed');
    expect(existsSync(path.join(worktree, 'src/b.ts'))).toBe(false);
  });

  it("refuses Rogo's records, a file outside the phase, a path out of the worktree, and a held tree", async () => {
    await expect(
      restoreFile(
        '_rogo/change-requests/CR-1-x/plan.yaml',
        policy({ permitted: null }),
        'phase-2-start',
        readAt,
      ),
    ).rejects.toThrow(/one of Rogo's records/u);
    await expect(restoreFile('src/c.ts', policy(), 'phase-2-start', readAt)).rejects.toThrow(
      /not one of this phase's files/u,
    );
    await expect(
      restoreFile('../etc/passwd', policy({ permitted: null }), 'phase-2-start', readAt),
    ).rejects.toThrow(/not a repository-relative path/u);
    await expect(
      restoreFile('src/a.ts', policy({ heldBy: () => 'check-1' }), 'phase-2-start', readAt),
    ).rejects.toThrow(/check \(check-1\) is running/u);
  });
});
