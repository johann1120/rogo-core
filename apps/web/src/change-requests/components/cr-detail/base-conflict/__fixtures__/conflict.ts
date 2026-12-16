// A merge-conflict park's summary as the snapshot carries it (`problem.conflict`), for the
// panel's and the control bar's specs, and the tool's read of it (Phase 4).

import type {
  BaseConflictItemView,
  BaseConflictSummary,
  BaseConflictView,
} from '@rogo/api-schemas';

export function conflictSummary(over: Partial<BaseConflictSummary> = {}): BaseConflictSummary {
  return {
    id: 'bc-1',
    source: 'check',
    activityType: 'cr_reviewer',
    targetBranch: 'develop',
    targetSha: 'f'.repeat(40),
    oursSha: 'e'.repeat(40),
    commits: [
      { sha: `02814bb3${'0'.repeat(32)}`, subject: 'fix(web): the picker the other way' },
      { sha: `cdd7de3e${'0'.repeat(32)}`, subject: 'feat(api,web): failures visible' },
    ],
    commitsTotal: 2,
    files: [
      { path: 'apps/web/src/components/TenantSwitcher.tsx', conflicts: 2 },
      { path: 'apps/web/src/shared/components/ui/combobox.tsx', conflicts: 1 },
    ],
    conflicts: 3,
    proposed: 0,
    decided: 0,
    proposalState: 'queued',
    proposalError: null,
    ...over,
  };
}

// One text conflict of the switcher, the n-th, from `line`.
function textItem(n: number, line: number): BaseConflictItemView {
  return {
    id: `item-${String(n)}`,
    key: `c${String(n)}`,
    path: 'apps/web/src/components/TenantSwitcher.tsx',
    ordinal: n - 1,
    kind: 'text',
    why: null,
    leftPath: null,
    rightPath: null,
    left: `develop's line ${String(n)}\n`,
    right: `this CR's line ${String(n)}\n`,
    base: `the old line ${String(n)}\n`,
    contextBefore: 'before\n',
    contextAfter: 'after\n',
    startLine: line,
    proposal: null,
    decision: null,
  };
}

// The tool's read of the same merge conflict (`GET …/base-conflict`): two conflicts in the
// switcher's text and a whole-file one, nothing proposed or decided yet.
export function conflictView(over: Partial<BaseConflictView> = {}): BaseConflictView {
  return {
    ...conflictSummary({
      files: [
        { path: 'apps/web/src/components/TenantSwitcher.tsx', conflicts: 2 },
        { path: 'apps/web/src/shared/components/ui/logo.png', conflicts: 1 },
      ],
    }),
    redoRequestId: null,
    parked: true,
    customerId: '00000000-0000-4000-8000-000000000002',
    items: [
      textItem(1, 12),
      textItem(2, 40),
      {
        ...textItem(3, 1),
        path: 'apps/web/src/shared/components/ui/logo.png',
        kind: 'file',
        why: 'binary',
        left: null,
        right: null,
        base: null,
        contextBefore: '',
        contextAfter: '',
        startLine: null,
      },
    ],
    ...over,
  };
}

// One conflict of the view, changed.
export function withItem(
  view: BaseConflictView,
  key: string,
  over: Partial<BaseConflictItemView>,
): BaseConflictView {
  return { ...view, items: view.items.map((i) => (i.key === key ? { ...i, ...over } : i)) };
}
