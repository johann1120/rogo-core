import { type PlanFile, planFileSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerGateReason } from '../../../src/change-requests/core/activities/developer/gate.js';
import { withPlannedStepFailures } from '../../../src/change-requests/core/activities/developer/planned-failures.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import {
  type FailedEntry,
  failedEntryIds,
  renderFailedList,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type {
  ReviseBase,
  ReviseWork,
} from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  failedBoundsOf,
  failedListIn,
  renderReviseBrief,
  reviseBaseOf,
} from '../../../src/change-requests/core/review-protocol/revise-run.js';
import {
  reviseScopeFindings,
  reviseScopeOf,
  TREE_REASON,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

const FAILED: FailedEntry = {
  source: 'verifier',
  reviewer: 'local_verification',
  recordId: 'lint-1',
  output: 'Lint fails in src/lint.ts',
  files: ['src/lint.ts'],
};
const BASE: SubmitFileChangesInput = {
  summary: ['The lint step finished; the other step was blocked.'],
  fileChanges: [
    { filePath: 'src/lint.ts', operation: 'modify', isTest: false, summary: ['Lint fix.'] },
  ],
  steps: [
    { step: 'S1', status: 'done' },
    { step: 'S2', status: 'blocked', note: 'The payment handler remains unwritten.' },
  ],
};
const PLAN: PlanFile = planFileSchema.parse({
  version: 1,
  cr: 'CR-1',
  summary: 'Two phases.',
  status: 'in_progress',
  phases: [
    {
      id: 'P1',
      title: 'First',
      status: 'in_progress',
      satisfies: [],
      files: ['src/lint.ts', 'src/payment.ts'],
      beyondCode: [],
      steps: [
        {
          id: 'S1',
          title: 'Lint',
          does: ['Fix lint.'],
          files: ['src/lint.ts'],
          doneMeans: ['Lint passes.'],
          status: 'pending',
        },
        {
          id: 'S2',
          title: 'Payment',
          does: ['Add payment.'],
          files: ['src/payment.ts'],
          doneMeans: ['Payment works.'],
          status: 'done',
        },
      ],
    },
    {
      id: 'P2',
      title: 'Other',
      status: 'pending',
      satisfies: [],
      files: ['src/unrelated.ts'],
      beyondCode: [],
      steps: [
        {
          id: 'S2',
          title: 'Other step with the same id',
          does: ['Do other work.'],
          files: ['src/unrelated.ts'],
          doneMeans: ['Other work is done.'],
          status: 'blocked',
        },
      ],
    },
  ],
});

function base(over: Partial<ReviseBase> = {}): ReviseBase {
  return {
    baseRecordId: 'delivery-1',
    baseTree: 'delivered-tree-1',
    basePhaseId: 'phase-row-1',
    baseDigest: payloadDigest(BASE),
    basePayload: BASE,
    failedList: [FAILED],
    ...over,
  };
}
function ctx(
  revise?: ReviseBase,
  reviseWork?: ReviseWork,
): DeveloperGateContext & { reviseWork?: ReviseWork } {
  return {
    listing: null,
    pathExists: null,
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    plannedStepIds: ['S1', 'S2'],
    draft: null,
    ...(revise === undefined ? {} : { revise }),
    ...(reviseWork === undefined ? {} : { reviseWork }),
  };
}
function prepare(revise = base(), plan = PLAN): ReviseBase {
  return withPlannedStepFailures(revise, { phaseId: 'phase-row-1', planPhaseId: 'P1', plan });
}
function revised(extraFile?: string): SubmitFileChangesInput {
  return {
    ...BASE,
    steps: [
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ],
    fileChanges: [
      {
        filePath: 'src/lint.ts',
        operation: 'modify',
        isTest: false,
        summary: ['Lint now passes.'],
      },
      {
        filePath: 'src/payment.ts',
        operation: 'create',
        isTest: false,
        summary: ['Payment is implemented.'],
      },
      ...(extraFile === undefined
        ? []
        : [
            {
              filePath: extraFile,
              operation: 'create' as const,
              isTest: false,
              summary: ['Other work.'],
            },
          ]),
    ],
  };
}

describe('blocked steps of the exact revise base', () => {
  it('keeps review failures and appends declared plan scope using base statuses, not mutable plan statuses', () => {
    const previous = base();
    const next = prepare(previous);
    expect(next.failedList[0]).toBe(FAILED);
    expect(previous.failedList).toEqual([FAILED]);
    expect(next.failedList[1]).toEqual({
      source: 'plan',
      phaseId: 'P1',
      stepId: 'S2',
      deliveryRecordId: 'delivery-1',
      reason: 'The payment handler remains unwritten.',
      files: ['src/payment.ts'],
    });
    expect(failedEntryIds(next.failedList)).toEqual([
      'verifier:local_verification:1',
      'plan:P1:S2',
    ]);
    expect(next.basePayload).toBe(BASE);
    expect(next.baseDigest).toBe(previous.baseDigest);
  });

  it('deduplicates repeated preparation and refreshes exact delivery provenance', () => {
    const first = prepare();
    expect(prepare(first).failedList).toEqual(first.failedList);
    const next = prepare({ ...first, baseRecordId: 'delivery-2' });
    expect(next.failedList).toHaveLength(2);
    expect(next.failedList[1]).toMatchObject({ deliveryRecordId: 'delivery-2' });
    expect(failedEntryIds(next.failedList)).toEqual(failedEntryIds(first.failedList));
    expect(
      failedEntryIds([
        {
          source: 'plan',
          phaseId: 'P:1',
          stepId: 'S2',
          deliveryRecordId: 'base',
          reason: 'Blocked.',
          files: [],
        },
        {
          source: 'plan',
          phaseId: 'P',
          stepId: '1:S2',
          deliveryRecordId: 'base',
          reason: 'Blocked.',
          files: [],
        },
      ]),
    ).toEqual(['plan:P%3A1:S2', 'plan:P:1%3AS2']);
  });

  it.each([
    'phase-row-2',
    null,
    undefined,
  ])('grants no plan bounds for an unavailable or other base phase (%s)', (basePhaseId) => {
    const previous = { ...base(), basePhaseId } as ReviseBase;
    expect(prepare(previous).failedList).toEqual([FAILED]);
  });

  it('does not carry an old plan entry into another phase with a repeated step id', () => {
    const previous = prepare();
    const next = withPlannedStepFailures(previous, {
      phaseId: 'phase-row-2',
      planPhaseId: 'P2',
      plan: PLAN,
    });
    expect(next.failedList).toEqual([FAILED]);
    expect(next.failedList[0]).toBe(FAILED);
  });

  it('does not add bounds for undeclared steps, a missing plan, or a missing declared phase', () => {
    const unknown = base({
      basePayload: { ...BASE, steps: [{ step: 'S9', status: 'blocked', note: 'Missing.' }] },
    });
    expect(prepare(unknown)).toBe(unknown);
    expect(
      withPlannedStepFailures(base(), { phaseId: 'phase-row-1', planPhaseId: 'P9', plan: PLAN })
        .failedList,
    ).toEqual([FAILED]);
    expect(
      withPlannedStepFailures(base(), { phaseId: 'phase-row-1', planPhaseId: 'P1', plan: null })
        .failedList,
    ).toEqual([FAILED]);
  });

  it('leaves a base with no blocked steps unchanged and removes obsolete plan grants', () => {
    const previous = base({ basePayload: revised() });
    expect(prepare(previous)).toBe(previous);
    expect(prepare({ ...prepare(), basePayload: revised() }).failedList).toEqual([FAILED]);
  });

  it('empty files and invalid path patterns never grant arbitrary code scope', () => {
    const plan = structuredClone(PLAN);
    const step = plan.phases[0]?.steps[1];
    if (step === undefined) throw new Error('missing fixture step');
    step.files = [
      '*',
      'src/*',
      '../escape.ts',
      '/absolute/escape.ts',
      `src/${String.fromCodePoint(0)}hidden.ts`,
    ];
    const next = prepare(base(), plan);
    expect(next.failedList[1]).toMatchObject({ files: [] });
    expect(failedBoundsOf(developerProtocol, next.failedList, BASE, []).work).toEqual([
      'src/lint.ts',
      'step S2',
    ]);
    const scope = reviseScopeOf(developerContract, revised(), ctx(next));
    expect(scope?.outside).toEqual(['src/payment.ts']);
    expect(scope?.unjustified).toEqual([]);
  });

  it('recovers exact phase and record provenance when building the revise base from deliveries', () => {
    const record = {
      id: 'delivery-actual',
      phaseId: 'phase-row-1',
      activityType: 'developer',
      status: 'success',
      inputData: null,
      outputData: null,
      completedAt: new Date(0),
      createdAt: new Date(0),
    };
    const revise = reviseBaseOf({
      activityType: 'developer',
      activityRecordId: 'run',
      records: [],
      deliveries: [
        {
          record,
          payload: BASE,
          entry: { side: 'doer', author: { activityType: 'developer', memberKey: null } },
        },
      ],
      failedList: [FAILED],
    });
    expect(revise).toMatchObject({ baseRecordId: 'delivery-actual', basePhaseId: 'phase-row-1' });
    expect(prepare(revise).failedList[1]).toMatchObject({ deliveryRecordId: 'delivery-actual' });
  });
});

describe('a lint revise that also finishes blocked planned work', () => {
  it('allows the declared file, real tree edit, and precise final step status without an exemption', () => {
    const revise = prepare();
    const context = ctx(revise, { treeChanges: [{ path: 'src/payment.ts', status: 'added' }] });
    expect(reviseScopeOf(developerContract, revised(), context)).toMatchObject({
      outside: [],
      permitted: ['src/lint.ts', 'src/payment.ts', 'step S2'],
    });
    // Each changed file names the entry it fixes (verified-review-cycle 5.4); the step's status
    // is no edit, and names none.
    const named = {
      ...revised(),
      fixes: [
        { part: 'src/lint.ts', entries: ['verifier:local_verification:1'], reason: 'lint passes' },
        { part: 'src/payment.ts', entries: ['plan:P1:S2'], reason: 'the blocked step' },
      ],
    };
    expect(reviseScopeFindings(developerContract, named, context)).toEqual([]);
    expect(reviseScopeFindings(developerContract, revised(), context)).toEqual([]);
    expect(
      developerGateReason({ ...revised(), steps: [{ step: 'S1', status: 'done' }] }, ctx()),
    ).toContain('S2');
  });

  it('shows the reviewer an undeclared report or unreported tree edit, and refuses neither', () => {
    const revise = prepare();
    const outside = (payload: ReturnType<typeof revised>, context: ReturnType<typeof ctx>) => {
      const scope = reviseScopeOf(developerContract, payload, context);
      expect(scope?.unjustified).toEqual([]);
      expect(scope?.unnamed).toEqual([]);
      return scope?.accepted.map((part) => [part.part, part.reason]);
    };
    expect(outside(revised('src/unrelated.ts'), ctx(revise))).toEqual([
      ['src/unrelated.ts', TREE_REASON],
    ]);
    expect(
      outside(
        revised(),
        ctx(revise, { treeChanges: [{ path: 'src/unreported.ts', status: 'added' }] }),
      ),
    ).toEqual([['src/unreported.ts', TREE_REASON]]);
    const altered = {
      ...revised(),
      steps: [
        { step: 'S1', status: 'blocked' as const, note: 'Different work.' },
        { step: 'S2', status: 'done' as const },
      ],
    };
    expect(outside(altered, ctx(revise))).toEqual([['step S1', TREE_REASON]]);
  });

  it('shows the exact entry, provenance, files and final-status bound in the prompt and reads it after persistence', () => {
    const revise = prepare();
    const text = renderFailedList(revise.failedList);
    expect(text).toContain('plan:P1:S2');
    expect(text).toContain('delivery-1');
    expect(text).toContain('src/payment.ts');
    const brief = renderReviseBrief({
      revise,
      adapter: developerProtocol,
      submitTool: 'submit_file_changes',
      documents: [],
    });
    expect(brief).toContain('`step S2`');
    const encoded = JSON.stringify(revise.failedList);
    expect(failedListIn({ failedList: JSON.parse(encoded) })).toEqual(revise.failedList);
    expect(failedListIn({ failedList: [{ source: 'plan', phaseId: 'P1' }] })).toEqual([]);
  });
});
