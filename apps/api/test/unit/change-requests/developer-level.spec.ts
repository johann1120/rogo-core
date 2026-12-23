// The developer and code review on the framework (design-levels-adoption Phase 7):
//
//   7.1  the developer's level is declared — its parent the plan, its reviewers code review, its
//        stage `code` — the design levels note down to it, the phase's code review gate row is
//        built from it, and no staged activity is left without a level;
//   7.2  one central check, `code.requirement-specs`: at the plan's last phase every requirement's
//        named spec is in the work and on a verification manifest. Advisory at the developer's
//        submit (recorded for its review), and a missing spec is caught at the last phase's code
//        review, whose approval is refused. Its source is the detailed design's `verification`, or
//        the plan steps' `verifies` where no detailed design ran;
//   7.3  the developer's submit carries `deviations` — design guidance departed from, and why —
//        shown in code review's brief; never a refusal;
//   7.4  a `[code]` checklist item is on the developer's and code review's list, not the detailed
//        design's.

/* eslint-disable security/detect-non-literal-fs-filename -- temporary worktrees under the OS tmpdir */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CodeReviewPayload, PlanFile, SubmitFileChangesInput } from '@rogo/api-schemas';
import {
  reviseFileChangesSchema,
  storedFileChangesSchema,
  submitFileChangesSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activityTypeDefinition,
  liveActivityTypes,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { renderCodeReviewBrief } from '../../../src/change-requests/core/activities/code-review/brief.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { codeReviewGateFindings } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { nullCodeReviewPayload } from '../../../src/change-requests/core/activities/code-review/null-payload.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  developerGateFindings,
  developerRecordedChecks,
} from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerLevel } from '../../../src/change-requests/core/activities/developer/level.js';
import { renderFileChangesDocs } from '../../../src/change-requests/core/activities/developer/renderers.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import {
  planLinksOf,
  verificationLinksOf,
} from '../../../src/change-requests/core/activities/requirement-spec-links.js';
import {
  verificationDeliveryOf,
  verificationSourcesOf,
} from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { CHECKS } from '../../../src/change-requests/core/levels/checks.js';
import { stageOfActivity } from '../../../src/change-requests/core/levels/levels.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import { PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { outputOf } from '../../../src/change-requests/core/structured-contract/index.js';
import { activityDocumentFacts } from '../../../src/governance/core/document-driven-governance/activity-facts.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  profileForActivity,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { DocumentCrFacts } from '../../../src/governance/core/document-driven-governance/select.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

beforeAll(() => {
  registerActivityContracts();
});

// ── 7.1 the developer's level ────────────────────────────────────────────────

describe("the developer's level (7.1)", () => {
  it('is declared: its parent the plan, code review its reviewer per level, its stage `code`', () => {
    const level = LEVEL_REGISTRY.level('developer');
    expect(level).toBe(developerLevel);
    expect(level).toMatchObject({
      doer: 'developer',
      parent: 'planner',
      reviewers: { 1: ['code_review_l1'], 2: ['code_review_l2'], 3: ['code_review_l3'] },
      stage: 'code',
      noteDownTo: null,
    });
    expect(LEVEL_REGISTRY.levelOfReviewer('code_review_l2')?.id).toBe('developer');
    expect(LEVEL_REGISTRY.parentOf('developer')?.id).toBe('planner');
    expect(LEVEL_REGISTRY.checksOf('developer').map((check) => check.id)).toEqual([
      'obligation-ledger',
      'code.requirement-specs',
      'design.trace',
    ]);
  });

  it("is where the detailed design's and the planner's reviewers note a defect below their level", () => {
    expect(LEVEL_REGISTRY.level('detailed_design').noteDownTo).toBe('developer');
    expect(LEVEL_REGISTRY.level('planner').noteDownTo).toBe('developer');
  });

  it('leaves no staged activity without a level: its stage and its reviewers’ come from it', () => {
    for (const type of ['developer', 'code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(stageOfActivity(type), type).toBe('code');
    }
  });

  it("builds the phase's code review gate row: its producer and reviewers, local verification beside each", () => {
    const doer = PHASE_STEPS.find((row) => row.stepIndex === 1);
    const gate = PHASE_STEPS.find((row) => row.stepIndex === 2);
    expect(doer?.activityType).toBe(developerLevel.doer);
    if (gate?.kind !== 'gate_cycle') throw new Error('phase step 2 is not a gate');
    expect(gate.config.producer_activity_type).toBe('developer');
    expect(gate.config.validators_by_level).toEqual({
      '1': ['code_review_l1', 'local_verification'],
      '2': ['code_review_l2', 'local_verification'],
      '3': ['code_review_l3', 'local_verification'],
    });
  });
});

// ── 7.2 the central requirement-spec check ───────────────────────────────────

const UNIT = 'apps/api/test/unit/reminders.spec.ts';
const E2E = 'apps/api/test/e2e/reminders.e2e.spec.ts';
const LACK = 'apps/api/test/unit/retry.spec.ts';

function design(entries: [string, string[]][]): Record<string, unknown> {
  return {
    verification: entries.map(([requirementId, specs]) => ({
      requirementId,
      method: 'test',
      shape: 'example',
      strategy: 'The spec shows it.',
      specs,
      cases: [`shows ${requirementId} holds`],
    })),
  };
}

function planStep(id: string, files: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Step ${id}`,
    does: ['It does the step.'],
    files,
    doneMeans: ['It is written and typechecked.'],
    after: [],
    status: 'pending',
    ...extra,
  };
}

function plan(overrides: { verifies?: string[]; specs?: string[] } = {}): PlanFile {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Reminders.',
    status: 'approved',
    phases: [
      {
        id: 'P1',
        title: 'The sender',
        status: 'pending',
        satisfies: ['R1'],
        files: ['src/sender.ts'],
        beyondCode: [],
        steps: [planStep('S1', ['src/sender.ts', UNIT])],
      },
      {
        id: 'P2',
        title: 'The schedule',
        status: 'pending',
        satisfies: ['R2'],
        files: ['src/schedule.ts'],
        beyondCode: [],
        steps: [
          planStep('S1', ['src/schedule.ts', E2E], {
            verifiedBy: { specs: overrides.specs ?? [E2E] },
            ...(overrides.verifies !== undefined && { verifies: overrides.verifies }),
          }),
        ],
      },
    ],
  } as unknown as PlanFile;
}

describe('`code.requirement-specs`: one check, registered once (7.2)', () => {
  it('is advisory and registered under its id', () => {
    expect(CHECKS['code.requirement-specs']).toBe(requirementSpecsCheck);
    expect(requirementSpecsCheck.mode).toBe('advisory');
  });

  it('at the last phase: a missing spec is flagged, one on no manifest not checked, the rest clear', () => {
    const delivery = {
      source: 'detailed_design',
      links: verificationLinksOf(
        design([
          ['R1', [UNIT]],
          ['R2', [E2E]],
          ['D1', [LACK]],
        ]),
      ),
    };
    const result = requirementSpecsCheck.run(delivery, {
      lastPhase: true,
      pathExists: (p) => p === UNIT || p === E2E,
      manifest: new Set([E2E]),
      testDeclarations: () => ({
        tests: ['shows R1 holds', 'shows R2 holds'],
        suites: [],
        generated: 0,
      }),
    });
    expect(result.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'clear' },
      { kind: 'part', id: 'D1', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
    expect(result.findings).toEqual([
      {
        rule: 'requirement_spec_missing',
        source: 'detailed_design',
        missing: [{ requirementId: 'D1', path: LACK }],
      },
    ]);
  });

  it('says nothing at an earlier phase, nor where the phase cannot be told; a tree or an upstream it could not read is `not_checked`', () => {
    const delivery = {
      source: 'detailed_design' as const,
      links: [{ requirementId: 'R1', specs: [LACK] }],
    };
    const empty = { checkId: 'code.requirement-specs', findings: [], items: [] };
    for (const ctx of [
      { lastPhase: false, pathExists: () => false, manifest: new Set<string>() },
      { lastPhase: null, pathExists: () => false, manifest: new Set<string>() },
    ]) {
      expect(requirementSpecsCheck.run(delivery, ctx)).toEqual({
        ...empty,
        applicability: ctx.lastPhase === false ? 'not_yet_required' : 'unavailable',
      });
    }
    // Never silence a reviewer reads as clear (plan-review-on-the-shared-doer-reviewer-base 4.1,
    // 4.2): at the last phase a tree that could not be read leaves the specs not checked; an
    // upstream the facts could not read is not checked wherever the phase is not an earlier one.
    expect(
      requirementSpecsCheck.run(delivery, {
        lastPhase: true,
        pathExists: null,
        manifest: new Set<string>(),
      }),
    ).toEqual({
      ...empty,
      applicability: 'applicable',
      items: [{ kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['tree_unread'] }],
    });
    const unread = { kind: 'part', id: 'detailed_design', outcome: 'not_checked' };
    expect(
      requirementSpecsCheck.run(
        { source: 'detailed_design', links: [] },
        { lastPhase: null, pathExists: () => true, manifest: null, unread: ['detailed_design'] },
      ),
    ).toEqual({
      ...empty,
      applicability: 'unavailable',
      items: [{ ...unread, codes: ['upstream_unread'] }],
    });
    expect(
      requirementSpecsCheck.run(
        { source: 'detailed_design', links: [] },
        { lastPhase: false, pathExists: () => true, manifest: null, unread: ['detailed_design'] },
      ),
    ).toEqual({ ...empty, applicability: 'not_yet_required' });
  });

  // The verification sources are declared, never named (plan-review-on-the-shared-doer-reviewer-
  // base 5.1): the developer's ancestors whose doer adapter declares `verificationOf`, nearest
  // first — the plan's steps a fallback, the detailed design's verification wherever it ran.
  it("reads the plan steps' `verifies` where no detailed design ran, and the design's verification where one did", () => {
    const sources = verificationSourcesOf(developerLevel.id);
    expect(
      sources.map((entry) => [entry.level.id, entry.verifying.verificationFallback === true]),
    ).toEqual([
      ['planner', true],
      ['detailed_design', false],
    ]);
    const [planner, detailed] = sources;
    if (planner === undefined || detailed === undefined) throw new Error('no sources');
    expect(verificationDeliveryOf(planner, { payload: plan() })).toBeNull();
    // A plan that names `verifies` (9.3) links every requirement it satisfies: R1, which no step
    // verifies, with no spec; its source is the planner's level, the only link there is.
    expect(verificationDeliveryOf(planner, { payload: plan({ verifies: ['R2'] }) })).toEqual({
      source: 'planner',
      flagsUnnamed: true,
      links: [
        { requirementId: 'R2', specs: [E2E] },
        { requirementId: 'R1', specs: [] },
      ],
    });
    // A step's specs are its `verifiedBy.specs` and the spec files among its own files.
    expect(planLinksOf(plan({ verifies: ['R2'], specs: [] }))).toEqual([
      { requirementId: 'R2', specs: [E2E] },
      { requirementId: 'R1', specs: [] },
    ]);
    // The detailed design's verification, named by its level.
    expect(verificationDeliveryOf(detailed, { payload: design([['R1', [UNIT]]]) })).toEqual({
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: [UNIT], cases: ['shows R1 holds'] }],
    });
  });
});

const PRESENT = new Set(['src/schedule.ts', UNIT]);

// The tree as delivered (`deliveredPathExists`, the snapshot `prepareGate` takes) is what the
// check reads (plan-review-on-the-shared-doer-reviewer-base 4.1); here, the tree as it was.
function delivered(rel: string): boolean {
  return PRESENT.has(rel);
}

function developerCtx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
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

function delivery(overrides: Partial<SubmitFileChangesInput> = {}): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['Reminders are scheduled.'],
    fileChanges: [
      { filePath: 'src/schedule.ts', operation: 'modify', isTest: false, summary: ['Schedules.'] },
    ],
    ...overrides,
  });
}

describe("the check at the developer's submit (7.2): advisory, recorded for its review", () => {
  const facts = {
    delivery: {
      source: 'detailed_design' as const,
      links: [
        { requirementId: 'R1', specs: [UNIT] },
        { requirementId: 'R2', specs: [E2E] },
      ],
    },
    lastPhase: true,
    manifest: new Set<string>(),
    plan: plan(),
  };

  it('never refuses the submit, and its record keeps what it found', () => {
    const ctx = developerCtx({ requirementSpecs: facts, deliveredPathExists: delivered });
    expect(developerGateFindings(delivery(), ctx)).toEqual([]);
    const output = developerContract.toOutput(delivery(), ctx);
    const recorded = recordedChecksIn(output).find(
      (check) => check.checkId === 'code.requirement-specs',
    );
    expect(recorded).toMatchObject({ mode: 'advisory', codes: ['requirement_spec_missing'] });
    expect(recorded?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
  });

  it('counts what the delivered tree holds and what the delivery defers', () => {
    const written = delivery({
      fileChanges: [
        {
          filePath: 'src/schedule.ts',
          operation: 'modify',
          isTest: false,
          summary: ['Schedules.'],
        },
        { filePath: E2E, operation: 'create', isTest: true, summary: ['The browser spec.'] },
      ],
      deferredSpecs: [E2E],
    });
    // The delivered tree holds the spec it wrote (a fresh snapshot, never the report's word).
    const recorded = developerRecordedChecks(
      written,
      developerCtx({
        requirementSpecs: facts,
        deliveredPathExists: (rel) => delivered(rel) || rel === E2E,
      }),
    );
    expect(recorded.find((check) => check.checkId === 'code.requirement-specs')?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'clear' },
    ]);
  });

  it('a spec the report says it wrote but the delivered tree lacks is flagged', () => {
    const written = delivery({
      fileChanges: [
        {
          filePath: 'src/schedule.ts',
          operation: 'modify',
          isTest: false,
          summary: ['Schedules.'],
        },
        { filePath: E2E, operation: 'create', isTest: true, summary: ['The browser spec.'] },
      ],
    });
    const recorded = developerRecordedChecks(
      written,
      developerCtx({ requirementSpecs: facts, deliveredPathExists: delivered }),
    );
    expect(recorded.find((check) => check.checkId === 'code.requirement-specs')?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
  });

  it('records the check at an earlier phase too, with nothing to say — never nothing at all', () => {
    const ctx = developerCtx({ requirementSpecs: { ...facts, lastPhase: false } });
    expect(
      developerRecordedChecks(delivery(), ctx).filter(
        (check) => check.checkId === 'code.requirement-specs',
      ),
    ).toEqual([
      {
        checkId: 'code.requirement-specs',
        applicability: 'not_yet_required',
        describe: requirementSpecsCheck.describe,
        mode: 'advisory',
        codes: [],
        items: [],
        findings: [],
      },
    ]);
  });
});

// The canned coder delivers what its canned code review is held to: the Null pipeline's detailed
// design names a spec per requirement, so its developer writes them, or its own review refuses.
describe('the canned developer writes the specs its requirements name (7.2)', () => {
  let worktree: string;
  const facts = {
    delivery: {
      source: 'detailed_design' as const,
      links: [
        { requirementId: 'R1', specs: [UNIT] },
        { requirementId: 'R2', specs: [E2E] },
      ],
    },
    lastPhase: true,
    manifest: new Set<string>(),
    plan: plan(),
  };
  const run = () => ({
    worktreePath: worktree,
    changeRequestId: 'cr-1',
    crNumber: 1,
    activityRecordId: 'rec-1',
  });

  beforeEach(() => {
    worktree = mkdtempSync(path.join(tmpdir(), 'null-specs-'));
  });
  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
  });

  it('at the last phase: every named spec is written and reported, one the tree had left alone', async () => {
    mkdirSync(path.join(worktree, path.dirname(UNIT)), { recursive: true });
    writeFileSync(path.join(worktree, UNIT), 'kept\n');
    const ctx = developerCtx({
      requirementSpecs: facts,
      pathExists: (rel) => rel === UNIT,
      phaseFiles: ['src/schedule.ts', E2E],
    });
    await developerContract.nullPrepare?.('full', ctx, run());
    expect(readFileSync(path.join(worktree, UNIT), 'utf8')).toBe('kept\n');
    expect(existsSync(path.join(worktree, E2E))).toBe(true);
    const reported = developerContract
      .nullPayload('full', ctx)
      .fileChanges.map((change) => change.filePath);
    expect(reported).toContain(E2E);
    expect(reported).not.toContain(UNIT);
  });

  it("at an earlier phase: only the specs its phase's plan files name", async () => {
    const ctx = developerCtx({
      requirementSpecs: { ...facts, lastPhase: false },
      phaseFiles: ['src/sender.ts', UNIT],
    });
    await developerContract.nullPrepare?.('full', ctx, run());
    expect(existsSync(path.join(worktree, UNIT))).toBe(true);
    expect(existsSync(path.join(worktree, E2E))).toBe(false);
  });
});

describe("a requirement whose spec is missing is caught at the last phase's code review (7.2)", () => {
  let worktree: string;
  let planFile: PlanFile;
  let plannerOutput: Record<string, unknown> | null;
  let designOutput: Record<string, unknown> | null;

  beforeEach(() => {
    worktree = mkdtempSync(path.join(tmpdir(), 'rogo-req-specs-'));
    for (const file of ['src/schedule.ts', UNIT]) {
      mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
      writeFileSync(path.join(worktree, file), "it('shows R1 holds', () => {});\n");
    }
    planFile = plan();
    plannerOutput = null;
    designOutput = null;
    registerPlanFileStore({
      read: () => Promise.resolve(planFile),
      write: () => Promise.resolve(),
      update: () => Promise.resolve(planFile),
    });
    registerPriorOutputReader({
      latestOutput: (_crId, activityType) => {
        if (activityType === 'release_planner') return Promise.resolve(plannerOutput);
        return Promise.resolve(activityType === 'detailed_design' ? designOutput : null);
      },
      latestOutputsPerPhase: () => Promise.resolve([]),
      latestCrLevelOutput: () => Promise.resolve(null),
    });
    registerChangeRequestService({
      findById: () => Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1' }),
    } as never);
    registerRepositoryService({
      findById: () =>
        Promise.resolve({
          settings: {
            verification: {
              scripts: { 'browser-smoke': { command: 'scripts/verification-smoke.sh' } },
              requiredScripts: ['browser-smoke'],
            },
          },
        }),
    } as never);
    registerDecisionMemory(new FakeDecisionMemory());
  });

  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
    resetPlanFileStore();
    resetPriorOutputReader();
    resetChangeRequestService();
    resetRepositoryService();
    resetDecisionMemory();
  });

  function input(planPhaseId: string): GateContextInput {
    return {
      worktreePath: worktree,
      crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-reminders'),
      activityRecordId: 'ar-1',
      changeRequestId: 'cr-1',
      phaseId: `phase-${planPhaseId}`,
      planPhaseId,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {
        detailed_design: {
          payload: design([
            ['R1', [UNIT]],
            ['R2', [E2E]],
          ]),
        },
      },
      stepParameters: { cycle: 1 },
    };
  }

  const approve: CodeReviewPayload = { ...nullCodeReviewPayload('minimal'), verdict: 'approve' };

  // Code review's gate context over the developer's delivery (plan-review-on-the-shared-doer-
  // reviewer-base 4.1): the developer delivers first on the same tree and the same design — its gate
  // context, its submit's `prepareGate` (the tree as delivered), its record (`outputOf`) — and code
  // review is handed that record as the gatherer hands it. Code review reads the saved result; it
  // never runs the check.
  async function reviewContext(gateInput: GateContextInput) {
    const { detailed_design: design } = gateInput.priorOutputs;
    designOutput = design ?? null;
    const built = await developerContract.buildGateContext(gateInput);
    const payload = delivery();
    const prepared = (await developerContract.prepareGate?.(payload, built)) ?? built;
    const developer = unwrapPriorOutput(outputOf(developerContract, payload, prepared));
    return codeReviewContract.buildGateContext({
      ...gateInput,
      priorOutputs: { ...gateInput.priorOutputs, developer },
    });
  }

  it('refuses the approval at the last phase, naming the requirement and its spec', async () => {
    const ctx = await reviewContext(input('P2'));
    expect(ctx.requirementSpecs?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
    const refused = codeReviewGateFindings(approve, ctx);
    expect(refused.map((finding) => finding.code)).toEqual(['design_test_missing']);
    expect(refused[0]?.reason).toContain('`R2`');
    expect(refused[0]?.reason).toContain(E2E);
  });

  it('passes once the spec is written — on the manifest a plan step lists it on, clear', async () => {
    mkdirSync(path.dirname(path.join(worktree, E2E)), { recursive: true });
    writeFileSync(path.join(worktree, E2E), "it('shows R2 holds', () => {});\n");
    const ctx = await reviewContext(input('P2'));
    expect(ctx.requirementSpecs?.items.find((item) => item.id === 'R2')?.outcome).toBe('clear');
    expect(codeReviewGateFindings(approve, ctx)).toEqual([]);
  });

  it('refuses nothing at an earlier phase: the spec may be a later one’s', async () => {
    const ctx = await reviewContext(input('P1'));
    expect(ctx.requirementSpecs?.findings ?? []).toEqual([]);
    expect(codeReviewGateFindings(approve, ctx)).toEqual([]);
  });

  it('reports omitted links on a current skipped-DD plan without turning them into a refusal', async () => {
    // The plan is the planner's delivered payload (5.1: its verification source), which the plan
    // file is written from.
    plannerOutput = { payload: planFile, toldParameters: { detailedDesign: 'skipped' } };
    const ctx = await reviewContext({ ...input('P2'), priorOutputs: {} });
    expect(ctx.requirementSpecs?.items).toEqual(
      ['R1', 'R2'].map((id) => ({
        kind: 'part',
        id,
        outcome: 'flagged',
        codes: ['requirement_spec_unnamed'],
      })),
    );
    expect(ctx.requirementSpecs?.findings).toEqual([]);
    expect(codeReviewGateFindings(approve, ctx)).toEqual([]);
  });

  // Phase 3 (3.2): told its upstream by id, the plan is the accepted planner's delivery — a newer
  // planner record by recency is not read.
  it('told its upstream, reads the accepted planner’s stamp by id, never the newest record', async () => {
    plannerOutput = { toldParameters: { detailedDesign: true } };
    const accepted = nullReleasePlanPayload('minimal', {
      plannerMode: 'solution_design',
      requirementIds: ['R1', 'R2'],
      designFiles: [],
      beyondCodeList: [],
      planningConditions: [],
    });
    const first = accepted.phases[0];
    if (first === undefined) throw new Error('fixture phase missing');
    const second = structuredClone(first);
    second.id = 'P2';
    accepted.phases.push(second);
    for (const phase of accepted.phases) for (const step of phase.steps) delete step.verifies;
    const skipped = await reviewContext({
      ...input('P2'),
      priorOutputs: {},
      upstream: plannerUpstream({
        shape: 'structured',
        contractId: 'release_plan@1',
        payload: accepted,
        toldParameters: { detailedDesign: 'skipped' },
      }),
    });
    expect(skipped.requirementSpecs?.items.map((item) => item.codes)).toEqual([
      ['requirement_spec_unnamed'],
      ['requirement_spec_unnamed'],
    ]);
    // A missing accepted plan is explicit unavailable evidence, never a recency substitution.
    const none = await reviewContext({
      ...input('P2'),
      priorOutputs: {},
      upstream: plannerUpstream(null),
    });
    expect(none.requirementSpecs?.items).toEqual([
      { kind: 'part', id: 'plan', outcome: 'not_checked', codes: ['upstream_unread'] },
    ]);
  });

  it.each([
    null,
    { toldParameters: { detailedDesign: true } },
  ])('keeps a plan without a skipped-DD stamp compatible (%j)', async (output) => {
    plannerOutput = output;
    const ctx = await reviewContext({ ...input('P2'), priorOutputs: {} });
    expect(ctx.requirementSpecs).toBeNull();
  });

  // The developer's submit could not read the planner's record: no link is invented, and the read
  // is recorded `not_checked` (plan-review-on-the-shared-doer-reviewer-base 4.2) — shown to code
  // review, never a refusal of its own.
  it('does not invent missing links when the planner record cannot be read; the read is `not_checked`', async () => {
    registerPriorOutputReader({
      latestOutput: (_crId, activityType) =>
        activityType === 'release_planner'
          ? Promise.reject(new Error('planner read failed'))
          : Promise.resolve(null),
      latestOutputsPerPhase: () => Promise.resolve([]),
      latestCrLevelOutput: () => Promise.resolve(null),
    });
    const ctx = await reviewContext({ ...input('P2'), priorOutputs: {} });
    expect(ctx.requirementSpecs?.findings).toEqual([]);
    expect(ctx.requirementSpecs?.items).toEqual([
      { kind: 'part', id: 'release_planner', outcome: 'not_checked', codes: ['upstream_unread'] },
    ]);
    expect(codeReviewGateFindings(approve, ctx)).toEqual([]);
  });

  // A developer record delivered before Phase 4 — no saved result for the check, or one without
  // its findings: code review keeps the old re-run on the tree under review, in its one legacy
  // module (`code-review/legacy-requirement-specs.ts`), so an in-flight change request is not sent
  // back for a record the old code wrote.
  it('re-runs the check for a legacy developer record, on the tree under review — the old refusal', async () => {
    const legacySaved = {
      checkId: 'code.requirement-specs',
      describe: requirementSpecsCheck.describe,
      mode: 'advisory',
      codes: ['requirement_spec_missing'],
      items: [{ kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] }],
    };
    for (const developer of [
      { payload: delivery() },
      { payload: delivery(), checks: [legacySaved] },
    ]) {
      const run = vi.spyOn(requirementSpecsCheck, 'run');
      try {
        const ctx = await codeReviewContract.buildGateContext({
          ...input('P2'),
          priorOutputs: { ...input('P2').priorOutputs, developer },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(ctx.requirementSpecs?.notChecked).toBeUndefined();
        expect(ctx.requirementSpecs?.items).toEqual([
          { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
          { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
        ]);
        const refused = codeReviewGateFindings(approve, ctx);
        expect(refused.map((finding) => finding.code)).toEqual(['design_test_missing']);
        expect(refused[0]?.reason).toContain('`R2`');
      } finally {
        run.mockRestore();
      }
    }
  });

  // Phase 5 (5.1): the source is the nearest declaring ancestor that ran, a fallback only where no
  // other did — the detailed design's verification wins over the plan's steps, whatever they name,
  // and the refusal names it as the detailed design's own declaration says.
  it('a detailed design that ran is the source, whatever the plan’s steps name', async () => {
    plannerOutput = {
      payload: plan({ verifies: ['R2'], specs: [LACK] }),
      toldParameters: { detailedDesign: 'skipped' },
    };
    const ctx = await reviewContext(input('P2'));
    expect(ctx.requirementSpecs?.findings).toEqual([
      {
        rule: 'requirement_spec_missing',
        source: 'detailed_design',
        missing: [{ requirementId: 'R2', path: E2E }],
      },
    ]);
    const refused = codeReviewGateFindings(approve, ctx);
    expect(refused[0]?.reason).toContain("the detailed design's verification names");
  });

  // A finding saved before 5.1 named the plan steps' source `plan`: it still reads, as the fallback
  // source's — the refusal names it as the planner's declaration does.
  it('reads a finding saved with the legacy `plan` source as the plan’s steps', async () => {
    const developer = {
      payload: delivery(),
      checks: [
        {
          checkId: 'code.requirement-specs',
          describe: requirementSpecsCheck.describe,
          mode: 'advisory',
          codes: ['requirement_spec_missing'],
          items: [
            { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
          ],
          findings: [
            {
              rule: 'requirement_spec_missing',
              source: 'plan',
              missing: [{ requirementId: 'R2', path: E2E }],
            },
          ],
        },
      ],
    };
    const ctx = await codeReviewContract.buildGateContext({
      ...input('P2'),
      priorOutputs: { developer },
    });
    expect(ctx.requirementSpecs?.sourceNames).toBe("the plan's steps name");
    const refused = codeReviewGateFindings(approve, ctx);
    expect(refused.map((finding) => finding.code)).toEqual(['design_test_missing']);
    expect(refused[0]?.reason).toContain("the plan's steps name");
  });

  // A saved result whose findings do not read: code review cannot tell, so its approval is refused,
  // naming `not checked` — never passed silently, and never re-run.
  it('refuses an approval of a saved result whose findings do not read, naming `not checked`', async () => {
    const developer = {
      payload: delivery(),
      checks: [
        {
          checkId: 'code.requirement-specs',
          describe: requirementSpecsCheck.describe,
          mode: 'advisory',
          codes: ['requirement_spec_missing'],
          items: [
            { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
          ],
          findings: [{ rule: 'requirement_spec_missing', missing: 'not a list' }],
        },
      ],
    };
    const run = vi.spyOn(requirementSpecsCheck, 'run');
    try {
      const ctx = await codeReviewContract.buildGateContext({
        ...input('P2'),
        priorOutputs: { developer },
      });
      expect(run).not.toHaveBeenCalled();
      expect(ctx.requirementSpecs?.notChecked).toBe('findings_unread');
      const refused = codeReviewGateFindings(approve, ctx);
      expect(refused.map((finding) => finding.code)).toEqual(['design_tests_not_checked']);
      expect(refused[0]?.reason).toContain('not checked');
    } finally {
      run.mockRestore();
    }
  });
});

// ── 7.3 deviations ───────────────────────────────────────────────────────────

const DEVIATION = {
  guidance: "I1's retry route: the detailed design retries the provider call in the route handler",
  instead: 'The retry runs in the sender, behind the provider port.',
  why: 'The route handler has no idempotency key to retry with; the sender does.',
};

describe('deviations from the design (7.3)', () => {
  it('ride on the submit, optional: a payload stored before them still parses', () => {
    expect(delivery({ deviations: [DEVIATION] }).deviations).toEqual([DEVIATION]);
    const old = storedFileChangesSchema.parse({
      summary: 'Reminders are scheduled.',
      fileChanges: [
        { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: 'Schedules.' },
      ],
    });
    expect(old.deviations).toBeUndefined();
    // A revise sends the whole new list when it changes, as with deferredSpecs.
    expect(reviseFileChangesSchema.shape.deviations).toBeDefined();
  });

  it('are never refused', () => {
    expect(developerGateFindings(delivery({ deviations: [DEVIATION] }), developerCtx())).toEqual(
      [],
    );
  });

  it("reach code review's brief, after the roster; a delivery with none adds nothing", () => {
    const withDeviation = { developer: { payload: delivery({ deviations: [DEVIATION] }) } };
    const brief = renderCodeReviewBrief('## Reviewers this round', withDeviation);
    expect(brief).toContain('## Reviewers this round\n\n## Deviations from the design');
    expect(brief).toContain(`**${DEVIATION.guidance}**`);
    expect(brief).toContain(DEVIATION.why);
    expect(brief).toContain('never a send-back to the design');
    // A delivery whose every check found nothing adds nothing (its checks saved in full, the
    // engine's among them — `outputOf`).
    expect(
      renderCodeReviewBrief('## Reviewers this round', {
        developer: outputOf(developerContract, delivery(), developerCtx()),
      }),
    ).toBe('## Reviewers this round');
    // One that saved no result for them (a record from before) reads each `not checked`, never
    // clear (plan-review-on-the-shared-doer-reviewer-base 4.1).
    const unsaved =
      renderCodeReviewBrief('## Reviewers this round', { developer: { payload: delivery() } }) ??
      '';
    for (const check of LEVEL_REGISTRY.checksOf(developerLevel.id)) {
      expect(unsaved).toContain(
        `- \`${check.id}\` (${check.mode}): ${check.describe} — not checked`,
      );
    }
    expect(renderCodeReviewBrief(null, {})).toBeNull();
  });

  it("show the developer's recorded checks in code review's brief, beside the deviations", () => {
    const output = developerContract.toOutput(
      delivery({ deviations: [DEVIATION] }),
      developerCtx({
        requirementSpecs: {
          delivery: { source: 'detailed_design', links: [{ requirementId: 'R2', specs: [E2E] }] },
          lastPhase: true,
          manifest: new Set(),
          plan: null,
        },
        deliveredPathExists: (rel) => PRESENT.has(rel),
      }),
    );
    const brief = renderCodeReviewBrief(null, { developer: output });
    expect(brief).toContain('## Deviations from the design');
    expect(brief).toContain('## Checked at the submit');
    expect(brief).toContain('- `code.requirement-specs` (advisory)');
    expect(brief).toContain('part `R2`: flagged (requirement_spec_missing)');
  });

  it('are in the changes document the reviewer reads beside the diff', () => {
    const [doc] = renderFileChangesDocs({
      crNumber: 1,
      crSlug: 'reminders',
      crTitle: 'Reminders',
      payload: delivery({ deviations: [DEVIATION] }),
    });
    expect(doc?.content).toContain('## Deviations from the design');
    expect(doc?.content).toContain(DEVIATION.instead);
  });
});

// ── 7.4 `[code]` checklist items ─────────────────────────────────────────────

describe("a moved checklist item is on code review's list, not the detailed design's (7.4)", async () => {
  const catalog = (await compileDocumentIndex(REPO_ROOT)).documents;
  // A change all three level checklists reach.
  const facts: DocumentCrFacts = {
    areas: ['harnesses'],
    changedPaths: [
      'harness-runtimes/dsh/package.json',
      'apps/api/src/shared/infrastructure/temporal/worker.ts',
    ],
    requestKind: 'feature',
    rigor: null,
  };
  const idsFor = (type: string): string[] => {
    const definition = activityTypeDefinition(type);
    if (definition === null) throw new Error(`unknown activity ${type}`);
    const superset = buildDocumentProfile(
      { documents: catalog, warnings: [] },
      liveActivityTypes(),
      facts,
    );
    const slice = profileForActivity(superset, activityDocumentFacts(definition), facts);
    return obligationLedgerFor(slice.entries).obligations.map((o) => o.id);
  };

  it.each([
    'check.side-effects#3',
    'check.observability-design#7',
    'check.harness-change#1',
  ])('%s', (id) => {
    for (const type of ['developer', 'code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(idsFor(type), type).toContain(id);
    }
    for (const type of ['detailed_design', 'detailed_design_review_l2', 'solution_architect']) {
      expect(idsFor(type), type).not.toContain(id);
    }
  });
});

// A run's upstream read by id holding the planner's delivery, or none.
function plannerUpstream(output: Record<string, unknown> | null) {
  return {
    levelDoers: new Set(['solution_architect', 'detailed_design', 'release_planner']),
    deliveries: new Map(
      output === null ? [] : [['release_planner', { recordId: 'plan-1', output }] as const],
    ),
  };
}
