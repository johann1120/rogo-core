// The revise envelope for the release plan and the developer (obligation-list-review-and-scoped-
// revision 3.2, 3.9): each contract's parts and `apply` on them — an edit to one part leaves every
// other part unchanged — the Null planner's and developer's revise, which changes only the part
// its failed entry names, the revise variant `contractForRun` builds and the schema it advertises,
// and the one reading of a failed list's bounds the scope rule and the revise prompt share. The
// design's are revise-merge.spec.ts.

import type { ReviseEdit } from '@rogo/api-schemas';
import {
  advertisedReviseFileChangesSchema,
  reviseFileChangesSchema,
  reviseReleasePlanSchema,
  storedFileChangesSchema,
  storedReleasePlanSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { nullDeveloperRevise } from '../../../src/change-requests/core/activities/developer/null-revise.js';
import {
  applyDeveloperEdits,
  developerPartsOf,
  developerPartValue,
} from '../../../src/change-requests/core/activities/developer/parts.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import { DEVELOPER_REVISE_DIRECTION } from '../../../src/change-requests/core/activities/developer/revise-direction.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import { DEVELOPER_CONTRACT_ID } from '../../../src/change-requests/core/activities/developer/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanRevise } from '../../../src/change-requests/core/activities/release-plan/null-revise.js';
import {
  applyPlanEdits,
  planPartsOf,
  planPartValue,
} from '../../../src/change-requests/core/activities/release-plan/parts.js';
import { releasePlanProtocol } from '../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import { RELEASE_PLAN_CONTRACT_ID } from '../../../src/change-requests/core/activities/release-plan/tools.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  failedBoundsOf,
  partsInBounds,
  renderReviseBrief,
} from '../../../src/change-requests/core/review-protocol/revise-run.js';
import {
  REVISE_OUT_OF_BOUNDS,
  reviseScopeFindings,
  reviseScopeOf,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  contractForRun,
  getStructuredContract,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { expectRevision } from './_finding-revisions.js';

registerActivityContracts();

const BASE = 'record-before';

// ── fixtures ─────────────────────────────────────────────────────────────────

function step(id: string, file: string) {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}.`],
    files: [file],
    doneMeans: [`${id} holds.`],
  };
}

const PLAN: SubmitReleasePlanInput = submitReleasePlanSchema.parse({
  summary: ['Two phases.'],
  phases: [
    {
      id: 'P1',
      title: 'First phase',
      delivers: ['The first half.'],
      files: [{ path: 'src/a.ts', status: 'existing' }],
      satisfies: ['R1'],
      steps: [step('S1', 'src/a.ts'), step('S2', 'src/a.ts')],
    },
    {
      id: 'P2',
      title: 'Second phase',
      delivers: ['The second half.'],
      files: [{ path: 'src/b.ts', status: 'new' }],
      satisfies: ['R2'],
      steps: [step('S1', 'src/b.ts')],
    },
  ],
  documentConformance: [
    {
      documentId: 'rule.entry-point-named',
      status: 'holds',
      items: [{ n: 1, status: 'not_applicable', reason: 'Hermetic.' }],
    },
  ],
});

const REPORT: SubmitFileChangesInput = {
  summary: ['The phase works.'],
  fileChanges: [
    { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['Changed a.'] },
    { filePath: 'src/a.spec.ts', operation: 'create', isTest: true, summary: ['Tests a.'] },
  ],
  steps: [{ step: 'S1', status: 'done' }],
  documentConformance: [
    {
      documentId: 'rule.logger-only',
      status: 'holds',
      items: [{ n: 1, status: 'not_applicable', reason: 'Hermetic.' }],
    },
  ],
};

function dispute(producer: string, obligationId: string, anchor: string | null): FailedEntry {
  return {
    source: 'reviewer',
    reviewer: `${producer === 'developer' ? 'code' : 'plan'}_review_l2`,
    producer,
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: BASE,
    reason: `The work does not show ${obligationId} holds.`,
    toHold: `Show ${obligationId} holds.`,
    anchor,
    findingId: 'c1',
  };
}

const PLAN_FAILED = [dispute('release_planner', 'rule.entry-point-named#1', 'P1')];
const PLAN_FAILED_ID = 'reviewer:release_planner:rule.entry-point-named#1';
const CODE_FAILED = [dispute('developer', 'rule.logger-only#1', 'README.md:1')];
const CODE_FAILED_ID = 'reviewer:developer:rule.logger-only#1';

function reviseOf(basePayload: unknown, failedList: FailedEntry[]): ReviseBase {
  return { baseRecordId: BASE, baseDigest: payloadDigest(basePayload), basePayload, failedList };
}

function planApplied(edits: ReviseEdit[], prev: SubmitReleasePlanInput = PLAN) {
  const result = applyPlanEdits(prev, edits);
  if ('error' in result) throw new Error(result.error);
  return storedReleasePlanSchema.parse(result.payload);
}

function planError(edits: ReviseEdit[]): string {
  const result = applyPlanEdits(PLAN, edits);
  return 'error' in result ? result.error : '';
}

function developerApplied(edits: ReviseEdit[]) {
  const result = applyDeveloperEdits(REPORT, edits);
  if ('error' in result) throw new Error(result.error);
  return result.payload;
}

function developerError(edits: ReviseEdit[]): string {
  const result = applyDeveloperEdits(REPORT, edits);
  return 'error' in result ? result.error : '';
}

// Every part of `base` but `edited` reads the same in `next`.
function othersUnchanged<T>(
  partsOf: (payload: T) => string[],
  partValueOf: (payload: T, part: string) => unknown,
  base: T,
  next: T,
  edited: string,
): void {
  for (const part of partsOf(base).filter((candidate) => candidate !== edited)) {
    expect(partValueOf(next, part), part).toEqual(partValueOf(base, part));
  }
}

// ── the release plan ────────────────────────────────────────────────────────

describe('the release plan parts', () => {
  // `deviations` is no part since 08: the planner slices, and no submit carries it.
  it('a phase by its id, a step as `<phase>.<step>`, and the summary', () => {
    expect(planPartsOf(PLAN)).toEqual(['P1', 'P1.S1', 'P1.S2', 'P2', 'P2.S1', 'summary']);
  });

  it('an edit to one part leaves every other part unchanged, and whatChanged names only it', () => {
    const phase = planPartValue(PLAN, 'P2') as Record<string, unknown>;
    const stepValue = planPartValue(PLAN, 'P1.S2') as Record<string, unknown>;
    const cases: [string, ReviseEdit][] = [
      ['P2', { op: 'replace', part: 'P2', value: { ...phase, title: 'Second phase, renamed' } }],
      [
        'P1.S2',
        { op: 'replace', part: 'P1.S2', value: { ...stepValue, doneMeans: ['S2 holds, tested.'] } },
      ],
      ['summary', { op: 'replace', part: 'summary', value: ['Two phases, revised.'] }],
    ];
    for (const [part, edit] of cases) {
      const next = planApplied([edit]);
      othersUnchanged(planPartsOf, planPartValue, PLAN, next, part);
      expect(releasePlanProtocol.whatChanged(PLAN, next), part).toEqual([part]);
    }
  });

  it('a phase replaced without `steps` keeps its steps; one with `steps` replaces them', () => {
    const phase = planPartValue(PLAN, 'P1') as Record<string, unknown>;
    expect(phase).not.toHaveProperty('steps');
    const kept = planApplied([
      { op: 'replace', part: 'P1', value: { ...phase, title: 'Renamed' } },
    ]);
    expect(kept.phases[0]?.steps).toEqual(PLAN.phases[0]?.steps);
    const replaced = planApplied([
      { op: 'replace', part: 'P1', value: { ...phase, steps: [step('S9', 'src/a.ts')] } },
    ]);
    expect(replaced.phases[0]?.steps.map((s) => s.id)).toEqual(['S9']);
  });

  it('insert, delete and order on the phases and on a phase’s steps', () => {
    const next = planApplied([
      { op: 'insert', part: 'P1.S3', value: step('S3', 'src/a.ts'), after: 'P1.S1' },
      { op: 'delete', part: 'P1.S2' },
      { op: 'order', part: 'P1', order: ['S3', 'P1.S1'] },
      {
        op: 'insert',
        part: 'P3',
        value: { ...(planPartValue(PLAN, 'P2') as object), id: 'P3', steps: [] },
        after: 'P1',
      },
      { op: 'order', part: 'phases', order: ['P2', 'P3', 'P1'] },
    ]);
    expect(next.phases.map((phase) => phase.id)).toEqual(['P2', 'P3', 'P1']);
    expect(next.phases.at(-1)?.steps.map((s) => s.id)).toEqual(['S3', 'S1']);
    // An inserted step takes its id from the part.
    const unnamed = planApplied([
      { op: 'insert', part: 'P2.S2', value: { ...step('x', 'src/b.ts'), id: undefined } },
    ]);
    expect(unnamed.phases[1]?.steps.map((s) => s.id)).toEqual(['S1', 'S2']);
  });

  it('refuses what cannot apply, naming why', () => {
    expect(planError([{ op: 'delete', part: 'P9' }])).toMatch(/no part `P9`/u);
    expect(planError([{ op: 'delete', part: 'P1.S9' }])).toMatch(/no `P1.S9`/u);
    expect(planError([{ op: 'replace', part: 'documentConformance', value: [] }])).toMatch(
      /envelope's own `documentConformance`/u,
    );
    expect(planError([{ op: 'replace', part: 'replies', value: [] }])).toMatch(/not a part/u);
    expect(planError([{ op: 'order', part: 'P1.S1', order: ['S1'] }])).toMatch(
      /`order` on the phase, `P1`/u,
    );
    expect(planError([{ op: 'order', part: 'phases', order: ['P1'] }])).toMatch(/every part/u);
    expect(
      planError([{ op: 'replace', part: 'P1.S1', value: { ...step('S2', 'src/a.ts') } }]),
    ).toMatch(/is not the part's/u);
    expect(planError([{ op: 'insert', part: 'summary', value: [] }])).toMatch(/already there/u);
  });

  it('the stored plan keeps a revise’s `fixes`, for the scope rule', () => {
    const fixes = [{ part: 'P1', entries: [PLAN_FAILED_ID], reason: 'Named the entry point.' }];
    expect(storedReleasePlanSchema.parse({ ...PLAN, fixes }).fixes).toEqual(fixes);
  });
});

// ── the developer ───────────────────────────────────────────────────────────

describe('the developer parts', () => {
  it('each reported file by its path — no other field, the steps never carried', () => {
    expect(developerPartsOf(REPORT)).toEqual(['src/a.ts', 'src/a.spec.ts']);
    const next = developerApplied([]);
    expect(next).not.toHaveProperty('steps');
    expect(next['summary']).toEqual(REPORT.summary);
  });

  it('an edit to one file’s entry leaves every other entry unchanged, and whatChanged names only it', () => {
    const entry = developerPartValue(REPORT, 'src/a.ts') as Record<string, unknown>;
    const next = developerApplied([
      { op: 'replace', part: 'src/a.ts', value: { ...entry, summary: ['Changed a, fixed.'] } },
    ]) as unknown as SubmitFileChangesInput;
    othersUnchanged(developerPartsOf, developerPartValue, REPORT, next, 'src/a.ts');
    expect(developerProtocol.whatChanged(REPORT, next)).toEqual(['src/a.ts']);
  });

  it('insert, delete and order on the reported files; a path is matched normalised', () => {
    const next = developerApplied([
      {
        op: 'insert',
        part: './README.md',
        value: { operation: 'modify', isTest: false, summary: ['Documented.'] },
        after: 'src/a.ts',
      },
      { op: 'delete', part: 'src/a.spec.ts' },
      { op: 'order', part: 'fileChanges', order: ['README.md', 'src/a.ts'] },
    ]) as unknown as SubmitFileChangesInput;
    expect(next.fileChanges.map((change) => change.filePath)).toEqual(['README.md', 'src/a.ts']);
    expect(storedFileChangesSchema.safeParse(next).success).toBe(true);
  });

  it('refuses what cannot apply, naming why', () => {
    expect(developerError([{ op: 'delete', part: 'src/z.ts' }])).toMatch(/no `src\/z.ts`/u);
    expect(developerError([{ op: 'replace', part: 'summary', value: ['x'] }])).toMatch(
      /envelope's own `summary`/u,
    );
    expect(developerError([{ op: 'replace', part: 'steps', value: [] }])).toMatch(
      /envelope's own `steps`/u,
    );
    expect(
      developerError([
        {
          op: 'replace',
          part: 'src/a.ts',
          value: { filePath: 'src/b.ts', operation: 'modify', isTest: false, summary: ['x'] },
        },
      ]),
    ).toMatch(/is not the part's/u);
  });
});

// ── the Null doers' revise ──────────────────────────────────────────────────

describe("the Null planner's revise: only the part its failed entry names", () => {
  it('edits the disputed phase, says which entry it fixes, and merges onto the base', () => {
    const revise = reviseOf(PLAN, PLAN_FAILED);
    const envelope = nullReleasePlanRevise({ revise });
    expect(envelope).toMatchObject({
      base: { recordId: BASE, digest: revise.baseDigest },
      edits: [{ op: 'replace', part: 'P1' }],
      fixes: [{ part: 'P1', entries: [PLAN_FAILED_ID] }],
    });
    const plan = getStructuredContract(RELEASE_PLAN_CONTRACT_ID);
    const merge = mergeRevise(plan, { revise }, envelope);
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    const next = storedReleasePlanSchema.parse(merge.payload);
    expect(releasePlanProtocol.whatChanged(PLAN, next)).toEqual(['P1']);
    othersUnchanged(planPartsOf, planPartValue, PLAN, next, 'P1');
    expect(next.documentConformance).toEqual(PLAN.documentConformance);
    // Inside its bound: the scope rule records no part outside — and its one edit names the entry
    // it fixes (verified-review-cycle 5.4), so the rule refuses nothing.
    expect(reviseScopeOf(plan, next, { revise })?.outside).toEqual([]);
    expect(reviseScopeOf(plan, next, { revise })?.unnamed).toEqual([]);
    expect(reviseScopeFindings(plan, next, { revise })).toEqual([]);
  });

  it('with no bounded entry, the summary with its reason; none without a revise', () => {
    const revise = reviseOf(PLAN, [dispute('release_planner', 'rule.entry-point-named#1', null)]);
    const envelope = nullReleasePlanRevise({ revise });
    expect(envelope).toMatchObject({ edits: [{ part: 'summary' }] });
    // Its edit names its entry: valid under 5.4 with nothing bounding the round.
    const plan = getStructuredContract(RELEASE_PLAN_CONTRACT_ID);
    const merge = mergeRevise(plan, { revise }, envelope);
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    expect(
      reviseScopeFindings(plan, storedReleasePlanSchema.parse(merge.payload), { revise }),
    ).toEqual([]);
    expect(nullReleasePlanRevise({})).toBeNull();
  });
});

describe("the Null developer's revise: only the file its failed entry names", () => {
  it('adds the entry of the cited file, says which entry it fixes, and merges onto the base', () => {
    const revise = reviseOf(REPORT, CODE_FAILED);
    const envelope = nullDeveloperRevise({ revise, pathExists: () => true });
    expect(envelope).toMatchObject({
      edits: [{ op: 'insert', part: 'README.md', value: { operation: 'modify' } }],
      fixes: [{ part: 'README.md', entries: [CODE_FAILED_ID] }],
    });
    const developer = getStructuredContract(DEVELOPER_CONTRACT_ID);
    const merge = mergeRevise(developer, { revise }, envelope);
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    const next = storedFileChangesSchema.parse(merge.payload);
    expect(developerProtocol.whatChanged(REPORT, next)).toEqual(['README.md']);
    othersUnchanged(developerPartsOf, developerPartValue, REPORT, next, 'README.md');
    expect(next.steps).toBeUndefined();
    expect(reviseScopeOf(developer, next, { revise })?.outside).toEqual([]);
    expect(reviseScopeFindings(developer, next, { revise })).toEqual([]);
  });

  // A finding's `target` (verified-review-cycle 5.2) falls back to the first reported file when
  // the cited one was not reported: the cited file is still the one the revise edits.
  it('with a target on another reported file, the cited file is the one it edits', () => {
    const [entry] = CODE_FAILED;
    if (entry?.source !== 'reviewer') throw new Error('no reviewer entry');
    const revise = reviseOf(REPORT, [{ ...entry, target: 'src/a.ts' }]);
    expect(partsInBounds(developerProtocol, revise)).toEqual(['src/a.ts', 'README.md']);
    const envelope = nullDeveloperRevise({ revise, pathExists: () => true });
    expect(envelope).toMatchObject({
      edits: [{ op: 'insert', part: 'README.md' }],
      fixes: [{ part: 'README.md', entries: [CODE_FAILED_ID] }],
    });
  });

  it('the contract canned revise reports every final step again, not the base statuses', () => {
    const revise = reviseOf(REPORT, CODE_FAILED);
    const ctx: DeveloperGateContext = {
      revise,
      listing: null,
      pathExists: () => true,
      plannedStepIds: ['S1', 'S2'],
      draft: null,
      areaIndex: {
        format: 'none',
        areas: [],
        definitions: [],
        hubs: [],
        warnings: [],
        errors: [],
        hierarchyErrors: [],
      },
    };
    const envelope = developerContract.nullRevise?.('full', ctx);
    expect(envelope).toMatchObject({
      steps: [
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'done' },
      ],
    });
    const merged = mergeRevise(developerContract, ctx, envelope);
    if (merged.kind !== 'merged') throw new Error(JSON.stringify(merged));
    expect(storedFileChangesSchema.parse(merged.payload).steps).toEqual([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ]);
    // Its file edit names its entry (5.4): nothing unnamed. (`step S2`, a status its base never
    // reported, is outside this ctx's bound — as before 5.4.)
    expect(
      reviseScopeOf(developerContract, storedFileChangesSchema.parse(merged.payload), ctx)?.unnamed,
    ).toEqual([]);
  });

  it('a file the base reported is replaced, not added', () => {
    const envelope = nullDeveloperRevise({
      revise: reviseOf(REPORT, [dispute('developer', 'rule.logger-only#1', 'src/a.ts:3')]),
      pathExists: null,
    });
    expect(envelope).toMatchObject({ edits: [{ op: 'replace', part: 'src/a.ts' }] });
    expect(nullDeveloperRevise({ pathExists: null })).toBeNull();
  });
});

// ── the bounds the scope rule and the prompt share ──────────────────────────

describe('one reading of the bounds (`failedBoundsOf`)', () => {
  it('the prompt lists the bound expanded; the rule holds the pattern, so a new step is inside', () => {
    const revise = reviseOf(PLAN, PLAN_FAILED);
    expect(failedBoundsOf(releasePlanProtocol, PLAN_FAILED, PLAN, []).work).toEqual(['P1', 'P1.*']);
    expect(partsInBounds(releasePlanProtocol, revise)).toEqual(['P1', 'P1.S1', 'P1.S2']);
    const plan = getStructuredContract(RELEASE_PLAN_CONTRACT_ID);
    const inserted = planApplied([{ op: 'insert', part: 'P1.S3', value: step('S3', 'src/a.ts') }]);
    expect(reviseScopeOf(plan, inserted, { revise })?.outside).toEqual([]);
  });

  it('a part outside without a reason is refused; with one, it is recorded', () => {
    const revise = reviseOf(PLAN, PLAN_FAILED);
    const plan = getStructuredContract(RELEASE_PLAN_CONTRACT_ID);
    const phase = planPartValue(PLAN, 'P2') as Record<string, unknown>;
    const next = planApplied([{ op: 'replace', part: 'P2', value: { ...phase, title: 'X' } }]);
    expect(reviseScopeFindings(plan, next, { revise }).map((f) => f.code)).toEqual([
      REVISE_OUT_OF_BOUNDS,
    ]);
    const reasoned = {
      ...next,
      fixes: [{ part: 'P2', entries: [PLAN_FAILED_ID], reason: 'P2 had to follow P1.' }],
    };
    expect(reviseScopeFindings(plan, reasoned, { revise })).toEqual([]);
    expect(reviseScopeOf(plan, reasoned, { revise })?.accepted.map((p) => p.part)).toEqual(['P2']);
  });

  it('the developer’s revise prompt names its base, the file in bounds and its entry', () => {
    const revise = reviseOf(REPORT, [dispute('developer', 'rule.logger-only#1', 'src/a.ts:3')]);
    const text = renderReviseBrief({
      revise,
      adapter: developerProtocol,
      submitTool: 'submit_file_changes',
      documents: [],
    });
    expect(text).toContain(DEVELOPER_REVISE_DIRECTION.direction);
    expect(text).toContain('Locations the failed entries cite: `src/a.ts`');
    expect(text).toContain('Your changes are read from the work tree against this delivery');
    expect(text).not.toContain('`edits`');
    expect(text).not.toContain('`fixes`');
    expect(text).not.toContain('Parts of your previous work');
  });
});

// ── the revise variant ──────────────────────────────────────────────────────

const noFrozen = () => Promise.resolve(null);
const frozenAtSix = () => Promise.resolve({ 'planning.step.maxDoesEntries': 6 });

function toolOf(contract: Awaited<ReturnType<typeof contractForRun>>) {
  const config = contract.buildTools({
    worktreePath: '/work/tree',
    crDocsDir: '/work/tree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'ar-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  });
  const submit = config.sessionTools.tools.find((tool) => tool.name === contract.submitTool);
  if (submit === undefined) throw new Error(`no ${contract.submitTool}`);
  return Object.keys(z.object(submit.inputSchema).shape);
}

describe('the revise variant (`contractForRun` with the run facts)', () => {
  for (const [id, envelope] of [
    [RELEASE_PLAN_CONTRACT_ID, reviseReleasePlanSchema],
    [DEVELOPER_CONTRACT_ID, advertisedReviseFileChangesSchema],
  ] as const) {
    it(`${id}: a revise advertises the envelope; the whole payload is still judged and stored`, async () => {
      const whole = await contractForRun(id, 'cr', noFrozen);
      const variant = await contractForRun(id, 'cr', noFrozen, { revise: true });
      expect(whole).toBe(getStructuredContract(id));
      expect(whole.revise).toBeUndefined();
      expect(variant.revise).toBeDefined();
      expect(variant.advertisedSchema).toBe(envelope);
      expect(variant.fileSchema).toBe(envelope);
      for (const key of ['schema', 'storedSchema', 'gate', 'toOutput', 'render'] as const) {
        expect(Reflect.get(variant, key), key).toBe(Reflect.get(whole, key));
      }
      // Built once.
      expect(await contractForRun(id, 'cr', noFrozen, { revise: true })).toBe(variant);
      const fromTree = id === DEVELOPER_CONTRACT_ID;
      expect(toolOf(variant)).toEqual(
        expect.arrayContaining(fromTree ? ['base', 'steps'] : ['base', 'edits', 'fixes']),
      );
      if (fromTree) {
        expect(toolOf(variant)).not.toEqual(expect.arrayContaining(['edits']));
        expect(toolOf(variant)).not.toEqual(expect.arrayContaining(['fixes']));
        expect(toolOf(variant)).not.toEqual(expect.arrayContaining(['fileChanges']));
      }
      expect(outputSchemaSection(variant)).toContain(fromTree ? '"base"' : '"edits"');
      expect(outputSchemaSection(variant)).toContain('The whole payload — the shape of each part');
    });

    it(`${id}: a whole payload never advertises \`fixes\``, async () => {
      const whole = await contractForRun(id, 'cr', noFrozen);
      expect(toolOf(whole)).not.toContain('fixes');
      expect(outputSchemaSection(whole)).not.toContain('"fixes"');
      expect(outputSchemaSection(whole, 'file')).not.toContain('"fixes"');
    });
  }

  it('the developer’s envelope carries its steps and an optional summary', () => {
    expect(Object.keys(reviseFileChangesSchema.shape)).toEqual(
      expect.arrayContaining(['base', 'edits', 'fixes', 'steps', 'summary', 'documentConformance']),
    );
    expect(
      reviseFileChangesSchema.safeParse({ base: { recordId: BASE, digest: 'd' }, edits: [] })
        .success,
    ).toBe(true);
  });

  it('a plan whose change request froze another cap takes the revise variant of that cap', async () => {
    const capped = await contractForRun(RELEASE_PLAN_CONTRACT_ID, 'cr', frozenAtSix);
    const variant = await contractForRun(RELEASE_PLAN_CONTRACT_ID, 'cr', frozenAtSix, {
      revise: true,
    });
    expect(capped).not.toBe(getStructuredContract(RELEASE_PLAN_CONTRACT_ID));
    expect(variant.schema).toBe(capped.schema);
    expect(variant.revise).toBeDefined();
  });
});

it.each([
  20, 21, 100,
])('the plan and developer can each answer %i findings with one edit', async (count) => {
  await expectRevision(RELEASE_PLAN_CONTRACT_ID, PLAN, PLAN_FAILED.at(0), count);
  await expectRevision(DEVELOPER_CONTRACT_ID, REPORT, CODE_FAILED.at(0), count);
});
