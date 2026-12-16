// Is this an acceptable spec path (_plans/one-citation-reader-and-shared-helpers.md, 7.2): one
// `specPathProblem`, the manifest's segment rule plus the repository's spec globs, held by the
// developer gate's `deferredSpecs` (D8/D9), the release-plan gate's `verifiedBy.specs` (R19) and
// the runner's spec manifest (`prepareSpecManifest`). What this spec holds:
//   • every case the rule decides: not repository-relative, a path a test runner cannot be
//     handed, not a spec by the patterns — and what passes;
//   • `apps/web/src/app/(marketing)/page.spec.tsx` — a spec the runner would mark `invalid` — is
//     refused at submit, in `deferredSpecs` and in `verifiedBy.specs`;
//   • the gates and the runner agree on the same inputs: a gate refuses exactly what the rule
//     names, the runner marks `invalid` exactly the path half, and nothing a gate accepts reaches
//     the runner `invalid`;
//   • the release plan's gate context carries the repository's own spec patterns, so a repo
//     declaring Python `tests/**` patterns gets its `verifiedBy.specs` accepted.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  SubmitFileChangesInput,
  SubmitReleasePlanInput,
  SubmittedFileChange,
} from '@rogo/api-schemas';
import { submitFileChangesSchema } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  deferredSpecsOf,
  developerGateFindings,
} from '../../../src/change-requests/core/activities/developer/gate.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateFindings } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { specManifestFiles } from '../../../src/change-requests/core/domain/spec-manifest.js';
import { prepareSpecManifest } from '../../../src/change-requests/infrastructure/git/spec-manifest-report.js';
import {
  type SpecPathProblem,
  specManifestPath,
  specPathProblem,
} from '../../../src/shared/core/domain/spec-path.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../src/shared/core/domain/spec-patterns.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../../integration/_setup.js';

const MARKETING = 'apps/web/src/app/(marketing)/page.spec.tsx';

// Every input the rule decides, with the default patterns, and its answer.
const CASES: readonly (readonly [string, SpecPathProblem | null])[] = [
  // accepted
  ['apps/web/test/e2e/billing-export.spec.ts', null],
  ['apps/api/test/e2e/billing.e2e.spec.ts', null],
  // the specs a manifest runs without the stack (scripts/e2e-stack.sh): integration, sim, web unit
  ['apps/api/test/integration/billing.int.spec.ts', null],
  ['apps/api/test/sim/billing.sim.spec.ts', null],
  ['apps/web/src/billing/BillingPanel.spec.tsx', null],
  ['e2e/login.e2e.ts', null],
  ['src/a.test.tsx', null],
  ['packages/@scope/a+b_c-d/x.spec.mjs', null],
  ['./apps/web/test/e2e/a.spec.ts', null],
  ['././a.spec.ts', null],
  ['  apps/web/test/e2e/a.spec.ts  ', null],
  // not repository-relative
  ['/abs/a.spec.ts', 'not_repo_relative'],
  [String.raw`\\host/share/a.spec.ts`, 'not_repo_relative'],
  ['C:/x/a.spec.ts', 'not_repo_relative'],
  ['../elsewhere/x.spec.ts', 'not_repo_relative'],
  ['a/../b.spec.ts', 'not_repo_relative'],
  ['.', 'not_repo_relative'],
  ['./', 'not_repo_relative'],
  ['   ', 'not_repo_relative'],
  // a path a test runner cannot be handed
  [MARKETING, 'unsafe_path'],
  ['apps/web/src/app/[id]/page.spec.tsx', 'unsafe_path'],
  ['apps/web/my tests/a.spec.ts', 'unsafe_path'],
  ['apps/web/$x/a.spec.ts', 'unsafe_path'],
  ['apps/web/*/a.spec.ts', 'unsafe_path'],
  ['apps/web/a;rm.spec.ts', 'unsafe_path'],
  [String.raw`apps\web\a.spec.ts`, 'unsafe_path'],
  ['apps//web/a.spec.ts', 'unsafe_path'],
  ['apps/./web/a.spec.ts', 'unsafe_path'],
  ['apps/web/a.spec.ts/', 'unsafe_path'],
  ['apps/wéb/a.spec.ts', 'unsafe_path'],
  // not a spec by the patterns
  ['src/a.ts', 'not_a_spec'],
  ['README.md', 'not_a_spec'],
  ['spec/helpers.ts', 'not_a_spec'],
  ['tests/e2e/test_login.py', 'not_a_spec'],
  // a safe path (no `.` or `..` segment), but `**` does not reach into a dot-named folder
  ['...x/a.spec.ts', 'not_a_spec'],
  ['.github/e2e/a.spec.ts', 'not_a_spec'],
];

describe('specPathProblem', () => {
  it.each(CASES)('%j → %s', (input, problem) => {
    expect(specPathProblem(input, DEFAULT_SPEC_PATTERNS)).toBe(problem);
  });

  it('judges the path alone without patterns: what the runner, which has none, can judge', () => {
    for (const [input, problem] of CASES) {
      expect(specPathProblem(input, null)).toBe(problem === 'not_a_spec' ? null : problem);
    }
  });

  it("holds the globs to the repository's own patterns", () => {
    const python = ['tests/**/test_*.py'];
    expect(specPathProblem('tests/e2e/test_login.py', python)).toBeNull();
    expect(specPathProblem('apps/web/test/e2e/a.spec.ts', python)).toBe('not_a_spec');
    expect(specPathProblem('tests/e2e/test login.py', python)).toBe('unsafe_path');
  });

  it('keeps 300 characters, the schemas’ cap, and refuses one more', () => {
    const at = `${'a/'.repeat(145)}aa.spec.ts`;
    expect(at).toHaveLength(300);
    expect(specPathProblem(at, DEFAULT_SPEC_PATTERNS)).toBeNull();
    expect(specPathProblem(`a${at}`, DEFAULT_SPEC_PATTERNS)).toBe('unsafe_path');
  });

  it('is the manifest’s own normalisation of an entry', () => {
    expect(specManifestPath('  ././apps/a.spec.ts ')).toBe('apps/a.spec.ts');
    expect(specManifestFiles([' ./a.spec.ts', 'a.spec.ts', '   '])).toEqual(['a.spec.ts']);
  });
});

// ── the gates ──────────────────────────────────────────────────────────────

function developerCtx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
  return {
    listing: null,
    pathExists: () => true,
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

const PAGE_CHANGE: SubmittedFileChange = {
  filePath: 'apps/web/src/app/page.tsx',
  operation: 'create',
  isTest: false,
  summary: ['The page.'],
};

function developerPayload(deferredSpecs: string[]): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['The page and its spec.'],
    fileChanges: [PAGE_CHANGE],
    deferredSpecs,
  });
}

// The developer gate's codes for one deferred entry, with that entry in the delivered diff.
function developerCodes(entry: string, specPatterns?: readonly string[]): string[] {
  const delivered = new Set([specManifestPath(entry)]);
  return developerGateFindings(
    developerPayload([entry]),
    developerCtx({
      deliveredPaths: delivered,
      ...(specPatterns !== undefined && { specPatterns }),
    }),
  ).map((finding) => finding.code);
}

function releasePlanCtx(overrides: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  return {
    requirementIds: ['R1'],
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: [],
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: listingOf(['src/existing.ts']),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    ...overrides,
  };
}

function releasePlan(specs: string[], secondStepSpecs: string[] = []): SubmitReleasePlanInput {
  const files = ['src/existing.ts', 'src/existing.spec.ts'];
  const step = (id: string, verified: string[]) => ({
    id,
    title: 'Add the operation',
    does: ['Implement the operation end to end.'],
    files,
    doneMeans: ['The operation typechecks and its unit tests pass.'],
    after: [],
    ...(verified.length > 0 && { verifiedBy: { specs: verified } }),
  });
  return {
    summary: ['Add the operation end to end.'],
    phases: [
      {
        id: 'P1',
        title: 'Add the operation',
        delivers: ['The whole path from entry point to printed output.'],
        files: [
          { path: 'src/existing.ts', status: 'existing' },
          { path: 'src/existing.spec.ts', status: 'new' },
        ],
        after: [],
        beyondCode: [],
        createsFunctionalAreas: [],
        satisfies: ['R1'],
        steps: [
          step('S1', specs),
          ...(secondStepSpecs.length > 0 ? [step('S2', secondStepSpecs)] : []),
        ],
      },
    ],
    documentConformance: [],
  };
}

function releasePlanCodes(
  specs: string[],
  ctx: ReleasePlanGateContext = releasePlanCtx(),
): string[] {
  return releasePlanGateFindings(releasePlan(specs), ctx).map((finding) => finding.code);
}

describe('a spec the runner would mark invalid is refused at submit', () => {
  it(`refuses ${MARKETING} in deferredSpecs, naming why`, () => {
    const findings = developerGateFindings(
      developerPayload([MARKETING]),
      developerCtx({ deliveredPaths: new Set([MARKETING]) }),
    );
    expect(findings.map((f) => f.code)).toEqual(['deferred_spec_path_unsafe']);
    expect(findings[0]?.reason).toContain(MARKETING);
    expect(findings[0]?.reason).toContain("letters, digits and . _ @ + - between single '/'");
    expect(findings[0]?.reason).toContain('re-submit');
  });

  it(`refuses ${MARKETING} in a step's verifiedBy.specs, naming the phase, the step and why`, () => {
    const findings = releasePlanGateFindings(releasePlan([MARKETING]), releasePlanCtx());
    expect(findings.map((f) => f.code)).toEqual(['verified_by_spec_invalid']);
    expect(findings[0]?.reason).toContain(`phase P1, step S1 names \`${MARKETING}\``);
    expect(findings[0]?.reason).toContain("letters, digits and . _ @ + - between single '/'");
    expect(findings[0]?.reason).toContain('re-submit');
  });

  it('names every bad entry of every step in one finding, each with its problem', () => {
    const findings = releasePlanGateFindings(
      releasePlan(['src/a.ts', 'apps/api/test/e2e/ok.e2e.spec.ts'], ['../x.spec.ts', MARKETING]),
      releasePlanCtx(),
    );
    expect(findings.map((f) => f.code)).toEqual(['verified_by_spec_invalid']);
    const reason = findings[0]?.reason ?? '';
    expect(reason).toContain(
      "phase P1, step S1 names `src/a.ts` (not a spec file by the repository's spec patterns)",
    );
    expect(reason).toContain('phase P1, step S2 names `../x.spec.ts` (not repository-relative)');
    expect(reason).toContain(`phase P1, step S2 names \`${MARKETING}\` (not only letters`);
    expect(reason).not.toContain('ok.e2e.spec.ts');
  });

  it('keeps the developer’s refusals apart: not a spec, not runnable, not in the diff', () => {
    const findings = developerGateFindings(
      developerPayload(['src/a.ts', MARKETING, 'apps/web/test/e2e/untouched.spec.ts']),
      developerCtx({ deliveredPaths: new Set(['src/a.ts', MARKETING]) }),
    );
    expect(findings.map((f) => [f.code, f.reason.split(',')[0]])).toEqual([
      ['deferred_spec_not_a_spec', 'deferredSpecs names src/a.ts'],
      ['deferred_spec_path_unsafe', `deferredSpecs names ${MARKETING}`],
      ['deferred_spec_not_in_diff', 'deferredSpecs names apps/web/test/e2e/untouched.spec.ts'],
    ]);
  });
});

describe('the gates and the runner agree on the same inputs', () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'rogo-spec-path-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // What the runner marks `invalid`, handed `files` as the verification step hands it a manifest.
  async function runnerInvalid(files: readonly string[]): Promise<string[]> {
    return (await prepareSpecManifest(root, specManifestFiles(files))).invalid;
  }

  it.each(CASES)('%j', async (input, problem) => {
    const devCodes = developerCodes(input);
    const planCodes = releasePlanCodes([input]);
    const pathProblem = problem === 'not_repo_relative' || problem === 'unsafe_path';

    // A gate refuses exactly what the rule names, under the code for its half.
    expect(planCodes).toEqual(problem === null ? [] : ['verified_by_spec_invalid']);
    expect(devCodes).toEqual(
      problem === null
        ? []
        : [problem === 'unsafe_path' ? 'deferred_spec_path_unsafe' : 'deferred_spec_not_a_spec'],
    );

    // The release plan stores the entry as written; the runner marks it invalid exactly when the
    // rule names the path half — so whatever it marks invalid, both gates refused.
    const planned = await runnerInvalid([input]);
    expect(planned.length > 0).toBe(pathProblem && specManifestPath(input) !== '');
    if (planned.length > 0) expect(planCodes.length > 0 && devCodes.length > 0).toBe(true);

    // What the developer's step output keeps of an accepted entry never reaches the runner invalid.
    if (problem === null) {
      expect(await runnerInvalid(deferredSpecsOf(developerPayload([input])))).toEqual([]);
    }
  });

  it("agrees under the repository's own patterns: the runner judges the path alone", async () => {
    const python = ['tests/**/test_*.py'];
    for (const input of ['tests/e2e/test_login.py', 'apps/web/test/e2e/a.spec.ts']) {
      const accepted = specPathProblem(input, python) === null;
      expect(developerCodes(input, python).length === 0).toBe(accepted);
      // Only this rule's code: under these patterns the plan's `src/existing.spec.ts` is no test,
      // which `phase_without_test` (7.1) refuses on its own.
      expect(
        releasePlanCodes([input], releasePlanCtx({ specPatterns: python })).includes(
          'verified_by_spec_invalid',
        ),
      ).toBe(!accepted);
      expect(await runnerInvalid([input])).toEqual([]);
    }
  });
});

// ── the release plan's context reads the repository's spec patterns ─────────

async function crWithPythonSpecs(): Promise<string> {
  const harness = buildTestApp();
  const repo = harness.store.repositories.get(TEST_IDS.repositoryId);
  if (repo === undefined) throw new Error('seed missing the repository');
  harness.store.repositories.set(TEST_IDS.repositoryId, {
    ...repo,
    settings: {
      ...repo.settings,
      verification: { specPatterns: ['tests/**/test_*.py', 'tests/**/*_test.py'] },
    },
  });
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Python specs', requirements: '' },
    'tester',
  );
  return cr.id;
}

describe("the release plan's gate context", () => {
  let worktree: string;

  beforeAll(async () => {
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-spec-path-plan-'));
  });

  afterEach(() => {
    resetAllPorts();
  });

  afterAll(async () => {
    await rm(worktree, { recursive: true, force: true });
  });

  it("accepts a repo's Python verifiedBy.specs by its declared spec patterns", async () => {
    const changeRequestId = await crWithPythonSpecs();
    const gateCtx = await releasePlanContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-x'),
      changeRequestId,
      activityRecordId: 'record-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {},
    });
    expect(gateCtx.specPatterns).toEqual(['tests/**/test_*.py', 'tests/**/*_test.py']);
    const python = ['tests/e2e/test_login.py', 'tests/api/billing_test.py'];
    expect(releasePlanCodes(python, gateCtx)).not.toContain('verified_by_spec_invalid');
    // The same entries against the defaults are not specs.
    expect(releasePlanCodes(python, releasePlanCtx())).toContain('verified_by_spec_invalid');
  });

  it('leaves the patterns out, so the defaults stand, when the settings cannot be read', async () => {
    buildTestApp();
    const gateCtx = await releasePlanContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-x'),
      changeRequestId: 'no-such-cr',
      activityRecordId: 'record-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {},
    });
    expect(gateCtx.specPatterns).toBeUndefined();
    expect(releasePlanCodes(['tests/e2e/test_login.py'], gateCtx)).toContain(
      'verified_by_spec_invalid',
    );
  });
});
