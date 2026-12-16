// The final review's fix, on the developer's side (final-review-sends-fixes-to-developer 2.1,
// 2.3): a developer revise with no phase is told `finalFix: true` — its gate holds it to no plan
// steps, it is not offered `report_step`, its brief says what the fix is, its output stamps what it
// was told — and only it may ask for a design change (`needsDesignChange`).
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs this spec created */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import type { CrFunctionalAreaEntry, SubmitFileChangesInput } from '@rogo/api-schemas';
import {
  advertisedFileChangesSchema,
  readDoerDelivery,
  reviseFileChangesSchema,
  submitFileChangesGateSchema,
  submitFileChangesSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FINAL_FIX_TOLD,
  isFinalFix,
} from '../../../src/change-requests/core/activities/developer/final-fix.js';
import { settleFunctionalArea } from '../../../src/change-requests/core/activities/developer/functional-areas.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  developerGateFindings,
  developerGateReason,
} from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { applyDeveloperEdits } from '../../../src/change-requests/core/activities/developer/parts.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  type IGitService,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { TestFunctionalAreaList } from '../../_helpers/store-records.js';

const PRESENT = new Set(['README.md', 'src/a.ts']);

function ctx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
  return {
    listing: listingOf(PRESENT),
    pathExists: (rel) => PRESENT.has(rel),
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

function report(extra: Partial<SubmitFileChangesInput> = {}): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['The handler names the missing field.'],
    fileChanges: [
      { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['Named the field.'] },
    ],
    ...extra,
  });
}

const BASE: ReviseBase = {
  baseRecordId: 'rec-phase-2',
  basePhaseId: 'phase-2',
  baseDigest: 'digest',
  basePayload: report(),
  failedList: [],
};

describe('isFinalFix — told, never sniffed', () => {
  it('is a revise with no phase, or a run whose parameters say so', () => {
    expect(isFinalFix({ phaseId: null, revise: true, stepParameters: {} })).toBe(true);
    expect(isFinalFix({ phaseId: 'phase-2', revise: true, stepParameters: {} })).toBe(false);
    expect(isFinalFix({ phaseId: null, revise: false, stepParameters: {} })).toBe(false);
    expect(
      isFinalFix({ phaseId: 'phase-2', revise: false, stepParameters: { [FINAL_FIX_TOLD]: true } }),
    ).toBe(true);
  });
});

describe('a CR-scope developer revise', () => {
  let worktree: string;
  beforeEach(() => {
    worktree = mkdtempSync(`${tmpdir()}/rogo-final-fix-`);
    mkdirSync(`${worktree}/src`);
    writeFileSync(`${worktree}/src/a.ts`, 'export const a = 1;\n');
  });
  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
  });

  function gateInput(overrides: Partial<GateContextInput> = {}): GateContextInput {
    return {
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      revise: BASE,
      ...overrides,
    };
  }

  it('reports no plan steps: its gate context holds it to none, and a submit without steps passes', async () => {
    const gateCtx = await developerContract.buildGateContext(gateInput());
    expect(gateCtx.finalFix).toBe(true);
    expect(gateCtx.plannedStepIds).toEqual([]);
    expect(gateCtx.phaseCreates).toEqual([]);
    const findings = developerGateFindings(report(), gateCtx).map((f) => f.code);
    expect(findings).not.toContain('steps_unreported');
    expect(findings).not.toContain('step_unknown');
  });

  it('is told finalFix even when its step names a plan phase — the parameter says so', async () => {
    const gateCtx = await developerContract.buildGateContext(
      gateInput({ planPhaseId: 'P2', stepParameters: { [FINAL_FIX_TOLD]: true } }),
    );
    expect(gateCtx.finalFix).toBe(true);
    expect(gateCtx.plannedStepIds).toEqual([]);
  });

  it('a phase run is no final fix', async () => {
    const gateCtx = await developerContract.buildGateContext(
      // No plan phase resolved, so no plan file is read: only the phase row decides here.
      gateInput({ phaseId: 'phase-2' }),
    );
    expect(gateCtx.finalFix).toBe(false);
  });

  it('is not offered report_step', () => {
    const tools = developerContract.buildTools({
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
      activityRecordId: 'rec-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
    });
    expect(tools.sessionTools.tools.map((t) => t.name)).not.toContain('report_step');
    expect(tools.sessionTools.tools.map((t) => t.name)).toContain('submit_file_changes');
  });

  it('stamps what it was told on its output, so a revise of it is told the same', () => {
    const out = readDoerDelivery(developerContract.toOutput(report(), ctx({ finalFix: true })));
    expect(out.forWorkflow.toldParameters).toEqual({ [FINAL_FIX_TOLD]: true });
    expect(
      readDoerDelivery(developerContract.toOutput(report(), ctx())).forWorkflow.toldParameters,
    ).toBeUndefined();
  });

  it('is briefed as the final review’s fix; a phase run and a first run are not', () => {
    const brief = developerContract.promptBrief?.(
      {},
      { activityType: 'developer', stepParameters: {}, phaseId: null, revise: true },
    );
    expect(brief).toMatch(/final review’s fix/);
    expect(brief).toMatch(/only the failed entries/);
    expect(brief).toMatch(/do not call `report_step`/);
    expect(brief).toMatch(/needsDesignChange/);
    for (const run of [
      { phaseId: 'phase-2', revise: true },
      { phaseId: null, revise: false },
      {},
    ]) {
      expect(
        developerContract.promptBrief?.(
          {},
          { activityType: 'developer', stepParameters: {}, ...run },
        ),
      ).toBeNull();
    }
    expect(
      developerContract.promptBrief?.(
        {},
        { activityType: 'developer', stepParameters: { [FINAL_FIX_TOLD]: true } },
      ),
    ).toMatch(/final review’s fix/);
  });
});

describe('needsDesignChange', () => {
  const asks = report({ needsDesignChange: 'The reviewer wants a queue the design rules out.' });

  it('is accepted on the final review’s fix and hoisted for the executor to block on', () => {
    expect(developerGateReason(asks, ctx({ finalFix: true }))).toBeNull();
    const out = readDoerDelivery(developerContract.toOutput(asks, ctx({ finalFix: true })));
    expect(out.forWorkflow.needsDesignChange).toBe(
      'The reviewer wants a queue the design rules out.',
    );
  });

  it('is refused on any other run', () => {
    expect(developerGateFindings(asks, ctx()).map((f) => f.code)).toEqual([
      'design_change_outside_final_fix',
    ]);
    expect(developerGateReason(asks, ctx({ finalFix: false }))).toMatch(
      /only for the final review's fix/,
    );
  });

  it('rides the revise envelope, and is never asked for in a whole submit', () => {
    expect(Object.keys(reviseFileChangesSchema.shape)).toContain('needsDesignChange');
    expect(Object.keys(advertisedFileChangesSchema.shape)).not.toContain('needsDesignChange');
    // The merged report keeps it for the gate and the executor.
    expect(submitFileChangesGateSchema.parse(asks).needsDesignChange).toBe(
      'The reviewer wants a queue the design rules out.',
    );
    expect(reviseFileChangesSchema.shape.needsDesignChange.safeParse('  ').success).toBe(false);
  });

  it('is never carried from a base into the next revise', () => {
    const applied = applyDeveloperEdits(asks, []);
    expect('error' in applied).toBe(false);
    if ('error' in applied) return;
    expect(applied.payload['needsDesignChange']).toBeUndefined();
  });
});

// The gate's reason for `payload`, after the contract's `prepareGate` read git, as a submit gets it.
async function judged(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): Promise<string | null> {
  const prepared = (await developerContract.prepareGate?.(payload, ctx)) ?? ctx;
  return developerGateReason(payload, prepared);
}

// functional-area-unused-entry-fixable 3.1-3.3: a final fix does not submit while the merge gate's
// `functional_area_listed_unused` still stands — judged by the same rule on the CR's change as git
// reports it (`prepareGate`), never on the declared `fileChanges`.
describe('a final fix and an entry no code lands in', () => {
  const MAP = {
    '_rogo/functional-area-list.yaml':
      'functionalAreas:\n  - id: app\n    name: App\n    purpose: The app.\n  - id: billing\n    name: Billing\n    purpose: Bills.\n  - id: screens\n    name: Screens\n    purpose: The screens.\nhubs: []\n',
    'src/app/_rogo/policy.yaml': 'functionalAreas: [app]\n',
    'src/screens/_rogo/policy.yaml': 'functionalAreas: [screens]\n',
    'src/app/a.ts': 'export const a = 1;\n',
    'src/screens/list.tsx': 'export const list = 1;\n',
    '_rogo/change-requests/CR-1-x/areas.md': '# Areas\n',
  };
  // The merge base also had billing's folder policy, which the change deleted.
  const BASE_FILES: Record<string, string> = {
    ...MAP,
    'src/billing/_rogo/policy.yaml': 'functionalAreas: [billing]\n',
  };
  const APP: CrFunctionalAreaEntry = {
    status: 'existing',
    functionalAreaId: 'app',
    role: 'primary',
    reason: 'the app',
  };
  const SCREENS: CrFunctionalAreaEntry = {
    status: 'existing',
    functionalAreaId: 'screens',
    role: 'touched',
    reason: 'its one spec change',
  };
  const BILLING: CrFunctionalAreaEntry = {
    status: 'existing',
    functionalAreaId: 'billing',
    role: 'touched',
    reason: 'billing goes',
  };

  let worktree: string;
  let store: TestFunctionalAreaList;
  beforeEach(() => {
    worktree = mkdtempSync(`${tmpdir()}/rogo-final-fix-unused-`);
    for (const [rel, content] of Object.entries(MAP)) {
      mkdirSync(`${worktree}/${rel.split('/').slice(0, -1).join('/')}`, { recursive: true });
      writeFileSync(`${worktree}/${rel}`, content);
    }
    store = new TestFunctionalAreaList();
    registerFunctionalAreaListStore(store);
    registerChangeRequestService({
      findById: () =>
        Promise.resolve({
          id: 'cr-1',
          repositoryId: 'repo-1',
          targetBranch: 'main',
          featureBranchName: 'cr-1-x',
        }),
    } as unknown as IChangeRequestService);
  });
  afterEach(() => {
    resetFunctionalAreaListStore();
    resetChangeRequestService();
    resetGitService();
    rmSync(worktree, { recursive: true, force: true });
  });

  // What git says the CR changed: the worktree against the merge base, untracked included.
  function gitReports(changed: { path: string; op: 'A' | 'M' | 'D' }[]): void {
    registerGitService({
      mergeBase: () => Promise.resolve('base-sha'),
      changedFiles: () =>
        Promise.resolve(changed.map((row) => ({ ...row, additions: 1, deletions: 0 }))),
      listFilesAtSha: () => Promise.resolve(Object.keys(BASE_FILES)),
      readFileAtSha: (_repo: string, _sha: string, rel: string) =>
        Promise.resolve(new Map(Object.entries(BASE_FILES)).get(rel) ?? null),
    } as unknown as IGitService);
  }

  async function gateCtx(
    entries: CrFunctionalAreaEntry[],
    // `undefined` takes a default away (no revise base): the context is built without it.
    overrides: { [K in keyof GateContextInput]?: GateContextInput[K] | undefined } = {},
  ): Promise<DeveloperGateContext> {
    await store.revise({ changeRequestId: 'cr-1', entries, revisedBy: 'cr_intake' });
    return developerContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-fix',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      revise: BASE,
      ...(overrides as Partial<GateContextInput>),
    });
  }

  // The fix's code change, in the app's folder.
  const appFix = (extra: Partial<SubmitFileChangesInput> = {}) =>
    report({
      fileChanges: [
        { filePath: 'src/app/a.ts', operation: 'modify', isTest: false, summary: ['Fixed.'] },
      ],
      ...extra,
    });

  const docsOnly = report({
    fileChanges: [
      {
        filePath: '_rogo/change-requests/CR-1-x/areas.md',
        operation: 'modify',
        isTest: false,
        summary: ['Explained why screens is listed.'],
      },
    ],
  });

  it('refuses a docs-only "fix", and passes once settle_functional_area kept the entry', async () => {
    gitReports([
      { path: 'src/app/a.ts', op: 'M' },
      { path: '_rogo/change-requests/CR-1-x/areas.md', op: 'M' },
    ]);
    const ctx = await gateCtx([APP, SCREENS]);
    const reason = await judged(docsOnly, ctx);
    expect(reason).toMatch(/No changed code file lands in screens/);
    expect(reason).toMatch(/settle_functional_area/);
    await settleFunctionalArea({
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-fix',
      functionalAreaId: 'screens',
      settlement: { unusedReason: 'Its one spec change was withdrawn.' },
    });
    expect(await judged(docsOnly, ctx)).toBeNull();
  });

  it('passes on an ordinary fix whose code lands in every entry', async () => {
    gitReports([
      { path: 'src/app/a.ts', op: 'M' },
      { path: 'src/screens/list.tsx', op: 'A' },
    ]);
    expect(await judged(appFix(), await gateCtx([APP, SCREENS]))).toBeNull();
  });

  it('a reverted code change and an unchanged declared file do not land', async () => {
    // The report declares a screens file; git reports no change to it.
    gitReports([{ path: 'src/app/a.ts', op: 'M' }]);
    const declared = report({
      fileChanges: [
        {
          filePath: 'src/screens/list.tsx',
          operation: 'modify',
          isTest: false,
          summary: ['Reverted.'],
        },
      ],
    });
    expect(await judged(declared, await gateCtx([APP, SCREENS]))).toMatch(
      /No changed code file lands in screens/,
    );
  });

  it('judges a deleted policy by the merge-base map', async () => {
    gitReports([
      { path: 'src/app/a.ts', op: 'M' },
      { path: 'src/billing/_rogo/policy.yaml', op: 'D' },
    ]);
    expect(await judged(appFix(), await gateCtx([APP, BILLING]))).toBeNull();
  });

  it('accepts a design-change request with an unused new entry — nothing of it is applied', async () => {
    gitReports([{ path: 'src/app/a.ts', op: 'M' }]);
    const NEW: CrFunctionalAreaEntry = {
      status: 'new',
      functionalAreaId: 'invoices',
      role: 'touched',
      reason: 'invoices get their own area',
      name: 'Invoices',
      purpose: 'Invoices.',
      parent: 'app',
      crossCutting: false,
      dir: 'src/invoices',
    };
    const ctx = await gateCtx([APP, NEW]);
    expect(await judged(appFix(), ctx)).toMatch(
      /invoices is a new or amended entry.*needsDesignChange/,
    );
    const asks = appFix({
      needsDesignChange: 'D3 places invoices under billing, which this fix cannot.',
    });
    expect(await judged(asks, ctx)).toBeNull();
    expect(
      readDoerDelivery(developerContract.toOutput(asks, ctx)).forWorkflow.needsDesignChange,
    ).toBe('D3 places invoices under billing, which this fix cannot.');
  });

  it('never judges a phase run, nor reads git for one', async () => {
    let read = false;
    registerGitService({
      mergeBase: () => {
        read = true;
        return Promise.resolve('base-sha');
      },
    } as unknown as IGitService);
    const ctx = await gateCtx([APP, SCREENS], {
      phaseId: 'phase-2',
      revise: undefined,
    });
    expect(ctx.finalFix).toBe(false);
    expect(await judged(docsOnly, ctx)).toBeNull();
    expect(read).toBe(false);
  });

  it('skips a CR the list does not gate, and a repository with no map', async () => {
    gitReports([{ path: 'src/app/a.ts', op: 'M' }]);
    // Not gated: no intake revision.
    await store.revise({
      changeRequestId: 'cr-1',
      entries: [APP, SCREENS],
      revisedBy: 'developer',
    });
    const ungated = await developerContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-fix',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      revise: BASE,
    });
    expect(await judged(docsOnly, ungated)).toBeNull();
    rmSync(`${worktree}/_rogo`, { recursive: true, force: true });
    rmSync(`${worktree}/src`, { recursive: true, force: true });
    expect(await judged(docsOnly, await gateCtx([APP, SCREENS]))).toBeNull();
  });
});
