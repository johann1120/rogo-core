import { submitFileChangesSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { renderUnresolved } from '../../../src/change-requests/core/activities/code-review/brief.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerGateFindings } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { renderFileChangesDocs } from '../../../src/change-requests/core/activities/developer/renderers.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import {
  fileChangesOfTree,
  withCarriedSteps,
  withDerivedReport,
} from '../../../src/change-requests/core/activities/developer/work-report.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import type { PhaseWork } from '../../../src/change-requests/core/scope/phase-work.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../src/shared/core/domain/spec-patterns.js';
import type { TreeChange } from '../../../src/shared/core/ports/GitService.port.js';

const work = (changes: TreeChange[]): PhaseWork => ({ from: 'head', tree: 'tree-now', changes });

function gateCtx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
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
    plannedStepIds: [],
    draft: null,
    ...overrides,
  };
}

const baseOf = (payload: Record<string, unknown>) =>
  ({
    baseRecordId: 'rec-1',
    baseDigest: 'd1',
    basePayload: payload,
    failedList: [],
  }) as unknown as ReviseBase;

describe('the developer report read from the work tree', () => {
  it('names every added, modified, removed and renamed file with its operation and test class', () => {
    const rows = fileChangesOfTree(
      [
        { path: 'src/new.ts', status: 'added' },
        { path: 'src/untracked.spec.ts', status: 'added' },
        { path: 'src/a.ts', status: 'modified' },
        { path: 'src/gone.ts', status: 'deleted' },
        { path: 'src/moved-to.ts', status: 'renamed', from: 'src/moved-from.ts' },
        { path: 'pkg/thing_test.go', status: 'modified' },
      ],
      DEFAULT_SPEC_PATTERNS,
    );
    expect(rows.map((row) => [row.filePath, row.operation, row.isTest])).toEqual([
      ['pkg/thing_test.go', 'modify', true],
      ['src/a.ts', 'modify', false],
      ['src/gone.ts', 'delete', false],
      ['src/moved-from.ts', 'delete', false],
      ['src/moved-to.ts', 'create', false],
      ['src/new.ts', 'create', false],
      ['src/untracked.spec.ts', 'create', true],
    ]);
  });

  it('carries an empty summary list on every derived row, never an absent field', () => {
    const rows = fileChangesOfTree(
      [{ path: 'src/a.ts', status: 'modified' }],
      DEFAULT_SPEC_PATTERNS,
    );
    expect(rows).toEqual([
      { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: [] },
    ]);
    expect(
      submitFileChangesSchema.parse({ summary: ['s'], fileChanges: rows }).fileChanges,
    ).toEqual(rows);
  });

  it('replaces what the developer listed with what the tree shows, keeping a sent summary by path', () => {
    const derived = withDerivedReport(
      {
        summary: ['s'],
        fileChanges: [
          { filePath: './src/a.ts', operation: 'create', isTest: true, summary: ['why a changed'] },
          { filePath: 'src/never-touched.ts', operation: 'modify', isTest: false, summary: ['x'] },
        ],
      },
      gateCtx({
        phaseWork: work([
          { path: 'src/a.ts', status: 'modified' },
          { path: 'src/b.ts', status: 'added' },
        ]),
      }),
    );
    expect(derived['reportVersion']).toBe(2);
    expect(derived['fileChanges']).toEqual([
      { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['why a changed'] },
      { filePath: 'src/b.ts', operation: 'create', isTest: false, summary: [] },
    ]);
  });

  it('drops a file that was put back as it was: it is no longer in the tree comparison', () => {
    const derived = withDerivedReport(
      {
        fileChanges: [
          { filePath: 'src/reverted.ts', operation: 'modify', isTest: false, summary: [] },
        ],
      },
      gateCtx({ phaseWork: work([{ path: 'src/a.ts', status: 'modified' }]) }),
    );
    expect((derived['fileChanges'] as { filePath: string }[]).map((row) => row.filePath)).toEqual([
      'src/a.ts',
    ]);
  });

  it('classifies tests by the repository patterns the gate read', () => {
    const derived = withDerivedReport(
      {},
      gateCtx({
        specPatterns: ['**/*.check.ts'],
        phaseWork: work([
          { path: 'src/a.check.ts', status: 'added' },
          { path: 'src/a.spec.ts', status: 'added' },
        ]),
      }),
    );
    expect((derived['fileChanges'] as { isTest: boolean }[]).map((row) => row.isTest)).toEqual([
      true,
      false,
    ]);
  });

  it('keeps what was sent when the tree could not be compared — never an empty report in its place', () => {
    const sent = {
      fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['x'] }],
    };
    expect(withDerivedReport(sent, gateCtx({ phaseWork: null }))).toBe(sent);
    expect(withDerivedReport(sent, gateCtx())).toBe(sent);
  });

  it('the contract derives the report at the gate, after the steps are merged', () => {
    const normalised = developerContract.normalise?.(
      { summary: ['s'], steps: [{ step: 'S2', status: 'done' }] },
      gateCtx({
        plannedStepIds: ['S1', 'S2'],
        revise: baseOf({
          steps: [
            { step: 'S1', status: 'done' },
            { step: 'S2', status: 'blocked', note: 'n' },
          ],
        }),
        phaseWork: work([{ path: 'src/a.ts', status: 'modified' }]),
      }),
    );
    expect(normalised?.['steps']).toEqual([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ]);
    expect(normalised?.['reportVersion']).toBe(2);
  });
});

describe('what a revision changed', () => {
  const row = { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: [] };
  const report = (extra: Record<string, unknown> = {}) =>
    submitFileChangesSchema.parse({ summary: ['s'], fileChanges: [row], ...extra });

  it('stamps the paths the tree changed since the previous delivery, renames on both sides', () => {
    const derived = withDerivedReport({ revisedPaths: ['stale/carried.ts'] }, {
      ...gateCtx({ revise: baseOf({}) }),
      reviseWork: {
        treeChanges: [
          { path: 'src/a.ts', status: 'modified' },
          { path: 'src/new-name.ts', status: 'renamed', from: 'src/old-name.ts' },
          { path: '_rogo/change-requests/CR-1/steps/x/result.json', status: 'added' },
        ],
      },
    } as DeveloperGateContext);
    expect(derived['revisedPaths']).toEqual(['src/a.ts', 'src/new-name.ts', 'src/old-name.ts']);
  });

  it('drops a carried stamp when this run has no comparison of its own', () => {
    expect(withDerivedReport({ revisedPaths: ['src/a.ts'] }, gateCtx())).toEqual({});
  });

  it('a file edited twice counts as changed though its report row is the same', () => {
    expect(developerProtocol.whatChanged(report(), report())).toEqual([]);
    expect(developerProtocol.whatChanged(report(), report({ revisedPaths: ['src/a.ts'] }))).toEqual(
      ['src/a.ts'],
    );
  });
});

describe('step updates on a revise', () => {
  const base = baseOf({
    steps: [
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
      { step: 'S9', status: 'done' },
    ],
  });

  it('an unchanged step is neither required again nor refused: the accepted statuses carry', () => {
    const ctx = gateCtx({ plannedStepIds: ['S1', 'S2'], revise: base });
    const merged = withCarriedSteps({ summary: ['s'] }, ctx);
    expect(merged['steps']).toEqual([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ]);
    const payload = submitFileChangesSchema.parse({
      ...merged,
      fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false }],
    });
    expect(developerGateFindings(payload, ctx).map((finding) => finding.code)).not.toContain(
      'steps_unreported',
    );
  });

  it('a sent step replaces its accepted status and keeps its place', () => {
    const merged = withCarriedSteps(
      { steps: [{ step: 'S1', status: 'blocked', note: 'needs the key' }] },
      gateCtx({ plannedStepIds: ['S1', 'S2'], revise: base }),
    );
    expect(merged['steps']).toEqual([
      { step: 'S1', status: 'blocked', note: 'needs the key' },
      { step: 'S2', status: 'done' },
    ]);
  });

  it('carries nothing where the run owes no steps (a final fix) or is no revise', () => {
    const raw = { summary: ['s'] };
    expect(withCarriedSteps(raw, gateCtx({ revise: base }))).toBe(raw);
    expect(withCarriedSteps(raw, gateCtx({ plannedStepIds: ['S1'] }))).toBe(raw);
  });
});

const empty = submitFileChangesSchema.parse({ summary: ['s'] });
const reasonOf = (phaseWork: PhaseWork | null) =>
  developerGateFindings(empty, gateCtx({ phaseWork })).find(
    (finding) => finding.code === 'no_changes',
  )?.reason;
const prior = (value: unknown) => ({
  developer: { shape: 'structured', contractId: 'developer@1', payload: value },
});

describe('a phase that changed nothing', () => {
  it('is refused, saying whether the tree was read', () => {
    expect(reasonOf(work([]))).toContain('The work tree shows no change in this phase');
    expect(reasonOf(null)).toContain('could not read this phase');
  });

  it('is taken with a blocked step, a design change asked for, or on a revise that disputes', () => {
    const blocked = submitFileChangesSchema.parse({
      summary: ['s'],
      steps: [{ step: 'S1', status: 'blocked', note: 'no access' }],
    });
    const rules = (payload: typeof empty, ctx: DeveloperGateContext) =>
      developerGateFindings(payload, ctx).map((finding) => finding.code);
    expect(rules(blocked, gateCtx({ plannedStepIds: ['S1'], phaseWork: work([]) }))).not.toContain(
      'no_changes',
    );
    expect(
      rules(
        submitFileChangesSchema.parse({
          summary: ['s'],
          needsDesignChange: 'the design forbids it',
        }),
        gateCtx({ finalFix: true, phaseWork: work([]) }),
      ),
    ).not.toContain('no_changes');
    expect(rules(empty, gateCtx({ revise: baseOf({}), phaseWork: work([]) }))).not.toContain(
      'no_changes',
    );
  });
});

describe('the work a developer leaves open', () => {
  const payload = submitFileChangesSchema.parse({
    summary: ['s'],
    fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false }],
    unresolved: ['The provider timeout is still the default.'],
  });

  it('is in the rendered change document, with a file row that has no summary', () => {
    const [doc] = renderFileChangesDocs({ crNumber: 1, crSlug: 'x', crTitle: 'X', payload });
    expect(doc?.content).toContain('## Left open\n\n- The provider timeout is still the default.');
    expect(doc?.content).toContain('| `src/a.ts` | modified | no |  |');
  });

  it('is shown to the code review, and not when there is none', () => {
    expect(renderUnresolved(prior(payload))).toContain(
      'The provider timeout is still the default.',
    );
    expect(renderUnresolved(prior({ ...payload, unresolved: [] }))).toBeNull();
  });
});
