// What a change request changed, for a scope (model-step-tools 4.1, 4.2, 4.4): each scope resolved
// to refs, untracked files included, Rogo's generated records listed apart while authored
// governance stays the change's — and CR-23's tree, whose developer counted Rogo's own decision
// export as out of scope.

import { describe, expect, it } from 'vitest';
import {
  crChangesOf,
  type ScopeFacts,
  ScopeUnavailableError,
  scopeRangeOf,
} from '../../../../src/change-requests/core/scope/cr-changes.js';
import type { ChangedFile } from '../../../../src/shared/core/ports/GitService.port.js';
import type { RunGitReads } from '../../../../src/shared/core/ports/run-git.js';

const row = (path: string, op: ChangedFile['op'] = 'M'): ChangedFile => ({
  path,
  op,
  additions: 1,
  deletions: 0,
});

const SCOPES: ScopeFacts = {
  base: () => Promise.resolve('base-sha'),
  phaseStart: () => Promise.resolve('phase-start'),
  reviewedTree: () => Promise.resolve('reviewed-tree'),
  targetTip: () => Promise.resolve('target-tip'),
};

function gitWith(rows: readonly ChangedFile[]) {
  const asked: [string, string | null][] = [];
  const git: Pick<RunGitReads, 'changedFiles'> = {
    changedFiles: (from, to) => {
      asked.push([from, to]);
      return Promise.resolve([...rows]);
    },
  };
  return { git, asked };
}

describe('each scope, as refs', () => {
  it('cr, phase and since_review end at the working tree; target_since_base at the tip', async () => {
    expect(await scopeRangeOf('cr', SCOPES)).toEqual({ from: 'base-sha', to: null });
    expect(await scopeRangeOf('phase', SCOPES)).toEqual({ from: 'phase-start', to: null });
    expect(await scopeRangeOf('since_review', SCOPES)).toEqual({ from: 'reviewed-tree', to: null });
    expect(await scopeRangeOf('target_since_base', SCOPES)).toEqual({
      from: 'base-sha',
      to: 'target-tip',
    });
  });

  it('a scope with nothing to measure from says why, never guesses', async () => {
    const none: ScopeFacts = {
      ...SCOPES,
      phaseStart: () => Promise.resolve(null),
      reviewedTree: () => Promise.resolve(null),
      targetTip: () => Promise.resolve(null),
    };
    await expect(scopeRangeOf('phase', none)).rejects.toThrow(ScopeUnavailableError);
    await expect(scopeRangeOf('since_review', none)).rejects.toThrow(/Nothing was reviewed/u);
    await expect(scopeRangeOf('target_since_base', none)).rejects.toThrow(/tip cannot be read/u);
  });
});

describe('what changed, classed', () => {
  it("lists untracked files, keeps authored governance, and sets Rogo's records apart", async () => {
    const { git, asked } = gitWith([
      row('src/new.ts', 'A'),
      row('_rogo/policy.yaml'),
      row('_rogo/standards/web-styling.md'),
      row('_rogo/functional-area-list.yaml'),
      row('_rogo/change-requests/CR-7-x/design/design.md'),
      row('_rogo/decisions/dm-7-retry.md', 'A'),
    ]);
    const changes = await crChangesOf('cr', {
      git,
      scopes: SCOPES,
      provenance: { exportedPaths: ['_rogo/decisions/dm-7-retry.md'] },
    });
    expect(asked).toEqual([['base-sha', null]]);
    expect(changes.files.map((f) => f.path)).toEqual([
      'src/new.ts',
      '_rogo/policy.yaml',
      '_rogo/standards/web-styling.md',
      '_rogo/functional-area-list.yaml',
    ]);
    expect(changes.records.map((f) => f.path)).toEqual([
      '_rogo/change-requests/CR-7-x/design/design.md',
      '_rogo/decisions/dm-7-retry.md',
    ]);
  });

  it('a decision export whose bytes no longer match its provenance is the change’s', async () => {
    const { git } = gitWith([row('_rogo/decisions/dm-7-retry.md')]);
    const changes = await crChangesOf('cr', {
      git,
      scopes: SCOPES,
      provenance: { exportedPaths: [] },
    });
    expect(changes.files.map((f) => f.path)).toEqual(['_rogo/decisions/dm-7-retry.md']);
  });

  // model-step-tools 4.4: CR-23 parked when its developer counted Rogo's own decision export,
  // read from a raw `git diff`, as out of scope.
  it('CR-23: the change is README.md; the decision export and the CR records are listed apart', async () => {
    const { git } = gitWith([
      row('README.md'),
      row('_rogo/decisions/dm-23-readme-wording.md', 'A'),
      row('_rogo/change-requests/CR-23-readme/plan.yaml'),
      row('_rogo/change-requests/CR-23-readme/steps/s1/result.json', 'A'),
    ]);
    const changes = await crChangesOf('cr', {
      git,
      scopes: SCOPES,
      provenance: { exportedPaths: ['_rogo/decisions/dm-23-readme-wording.md'] },
    });
    expect(changes.files.map((f) => f.path)).toEqual(['README.md']);
    expect(changes.records.map((f) => f.path)).toEqual([
      '_rogo/decisions/dm-23-readme-wording.md',
      '_rogo/change-requests/CR-23-readme/plan.yaml',
      '_rogo/change-requests/CR-23-readme/steps/s1/result.json',
    ]);
  });
});
