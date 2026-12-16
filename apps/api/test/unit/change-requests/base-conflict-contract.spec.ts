// `merge_resolution@1` (_plans/merge-conflict-with-main.md 2.2): the gate's table — every
// refusal says what to fix — the Null payload passing its own gate, and the gate context read
// from the stored merge conflict.

import type { SubmitMergeResolution } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';

import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import {
  conflictKey,
  type MergeResolutionGateContext,
  mergeResolutionContract,
  NULL_RESOLUTION_WHY,
} from '../../../src/change-requests/core/pipeline/base-conflict/contract.js';
import {
  getBaseConflicts,
  registerBaseConflicts,
  resetBaseConflicts,
} from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import { TestBaseConflicts } from '../../_helpers/store-records.js';

const CTX: MergeResolutionGateContext = {
  baseConflictId: 'bc-1',
  conflicts: new Map([
    ['c1', { itemId: 'i-1', path: 'src/picker.ts', kind: 'text', why: null }],
    ['c2', { itemId: 'i-2', path: 'src/picker.ts', kind: 'text', why: null }],
    ['c3', { itemId: 'i-3', path: 'logo.png', kind: 'file', why: 'binary' }],
  ]),
};

const WHY = ['Keeps both changes.', 'develop renamed it; this CR changed its value.'];

function valid(): SubmitMergeResolution {
  return {
    resolutions: [
      { conflictId: 'c1', choice: 'merged', text: 'export const picker = 4;\n', why: WHY },
      { conflictId: 'c2', choice: 'left', why: WHY },
      { conflictId: 'c3', choice: 'right', why: WHY },
    ],
  };
}

function gate(payload: SubmitMergeResolution): string | null {
  return mergeResolutionContract.gate(payload, CTX);
}

function withResolution(
  index: number,
  over: Partial<SubmitMergeResolution['resolutions'][number]>,
): SubmitMergeResolution {
  const payload = valid();
  return {
    resolutions: payload.resolutions.map((r, i) => (i === index ? { ...r, ...over } : r)),
  };
}

describe('merge_resolution@1 — the gate', () => {
  it('lets every conflict answered once through', () => {
    expect(gate(valid())).toBeNull();
  });

  it.each([
    {
      name: 'an unknown conflict',
      payload: withResolution(1, { conflictId: 'c9' }),
      says: ['resolutions[1] (c9): no such conflict', 'not answered: c2'],
      codes: ['unknown_conflict', 'conflict_unanswered'],
    },
    {
      name: 'a conflict answered twice',
      payload: { resolutions: [...valid().resolutions, ...valid().resolutions.slice(0, 1)] },
      says: ['resolutions[3] (c1): answered more than once'],
      codes: ['conflict_answered_twice'],
    },
    {
      name: 'a conflict left out',
      payload: { resolutions: valid().resolutions.slice(0, 2) },
      says: ['not answered: c3'],
      codes: ['conflict_unanswered'],
    },
    {
      name: 'merged with no text',
      payload: withResolution(0, { text: null }),
      says: ['resolutions[0] (c1): merged needs the merged text'],
      codes: ['merged_text_missing'],
    },
    {
      name: 'merged with only blank text',
      payload: withResolution(0, { text: '  \n' }),
      says: ['merged needs the merged text'],
      codes: ['merged_text_missing'],
    },
    {
      name: 'merged text with a conflict-marker line left in',
      payload: withResolution(0, { text: 'a\n<<<<<<< ours\nb\n=======\nc\n>>>>>>> theirs\n' }),
      says: ['the merged text still holds a conflict-marker line'],
      codes: ['merged_text_has_marker'],
    },
    {
      name: 'a diff3 base marker left in, CRLF',
      payload: withResolution(0, { text: 'a\r\n||||||| base\r\nb\r\n' }),
      says: ['conflict-marker line'],
      codes: ['merged_text_has_marker'],
    },
    {
      name: 'merged on a whole-file conflict',
      payload: withResolution(2, { choice: 'merged', text: 'x' }),
      says: [
        'resolutions[2] (c3): logo.png is a whole-file conflict (binary) — choose left or right',
      ],
      codes: ['whole_file_not_chosen'],
    },
    {
      name: 'a text for a whole-file conflict',
      payload: withResolution(2, { choice: 'left', text: 'x' }),
      says: ['logo.png is a whole-file conflict'],
      codes: ['whole_file_not_chosen'],
    },
    {
      name: 'a why over its total',
      payload: withResolution(1, { why: ['x'.repeat(1500), 'y'.repeat(600)] }),
      says: ['resolutions[1] (c2): why is 2100 characters across its entries; the cap is 2000'],
      codes: ['why_too_long'],
    },
  ])('refuses $name, saying what to fix, under its rule codes', ({ payload, says, codes }) => {
    const refusal = gate(payload);
    for (const line of says) expect(refusal).toContain(line);
    // The typed findings (design-review-convergence 1.1): one per problem, the prose the same.
    const findings = mergeResolutionContract.gateFindings?.(payload, CTX) ?? [];
    expect(findings.map((finding) => finding.code)).toEqual(codes);
    expect(findings.map((finding) => finding.reason).join('\n')).toBe(refusal);
  });

  it('a marker-like line inside a longer line is text', () => {
    expect(
      gate(withResolution(0, { text: 'const s = "<<<<<<<";\n// ======= divider\n' })),
    ).toBeNull();
  });

  it('the schema refuses a text over the cap', () => {
    const parsed = mergeResolutionContract.schema.safeParse(
      withResolution(0, { text: 'x'.repeat(40_001) }),
    );
    expect(parsed.success).toBe(false);
  });

  it('the Null payload keeps this change request’s side of every conflict, and passes', () => {
    for (const scenario of mergeResolutionContract.scenarios) {
      const payload = mergeResolutionContract.nullPayload(scenario, CTX);
      expect(payload.resolutions).toEqual([
        { conflictId: 'c1', choice: 'right', why: [NULL_RESOLUTION_WHY] },
        { conflictId: 'c2', choice: 'right', why: [NULL_RESOLUTION_WHY] },
        { conflictId: 'c3', choice: 'right', why: [NULL_RESOLUTION_WHY] },
      ]);
      expect(gate(payload)).toBeNull();
    }
  });

  it('is read-only: no write tool, its submit on its own server', () => {
    expect(mergeResolutionContract.writesWorktree).toBeUndefined();
    expect(mergeResolutionContract.allowedTools).toEqual([
      'mcp__rogo_merge_resolution__submit_merge_resolution',
      'Read',
      'Grep',
      'Glob',
    ]);
    expect(mergeResolutionContract.disallowedTools).toEqual(
      expect.arrayContaining(['Write', 'Edit', 'Bash']),
    );
  });
});

describe('merge_resolution@1 — the gate context', () => {
  afterEach(() => {
    resetBaseConflicts();
  });

  it('names the stored conflicts c1, c2… in order', async () => {
    registerBaseConflicts(new TestBaseConflicts());
    const base = {
      path: 'src/picker.ts',
      kind: 'text' as const,
      why: null,
      leftPath: null,
      rightPath: null,
      left: 'l',
      right: 'r',
      base: 'b',
      contextBefore: '',
      contextAfter: '',
      startLine: 1,
    };
    const opened = await getBaseConflicts().open(
      {
        changeRequestId: 'cr-1',
        source: 'check',
        redoRequestId: null,
        activityType: 'cr_reviewer',
        targetBranch: 'develop',
        targetSha: 't',
        oursSha: 'o',
        commits: [],
        commitsTotal: 1,
        files: ['src/picker.ts', 'logo.png'],
      },
      [
        { ...base, ordinal: 0 },
        { ...base, ordinal: 1, path: 'logo.png', kind: 'file', why: 'binary' },
      ],
      'rec-1',
    );
    const items = (await getBaseConflicts().get(opened.id))?.items ?? [];

    const ctx = await mergeResolutionContract.buildGateContext({
      owner: featureOwner('merge-resolution', opened.id, 'customer-1'),
      workspace: { cwd: '/nowhere', readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      readDraft: () => Promise.resolve(null),
      priorOutputs: {},
      stepParameters: { baseConflictId: opened.id },
    });

    expect(ctx.baseConflictId).toBe(opened.id);
    expect([...ctx.conflicts]).toEqual([
      [conflictKey(0), { itemId: items[0]?.id, path: 'src/picker.ts', kind: 'text', why: null }],
      [conflictKey(1), { itemId: items[1]?.id, path: 'logo.png', kind: 'file', why: 'binary' }],
    ]);
  });
});
