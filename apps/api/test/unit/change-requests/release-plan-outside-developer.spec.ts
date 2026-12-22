// Plans give the developer only steps its sandbox can do (developer-loop-speed-and-judge-
// convergence 5.2, 5.3): the planner's brief names the repository's required verification
// scripts as facts from its settings, a step may carry `verifiedBy: { specs }`, and the gate
// refuses a `doneMeans` naming a required-script command, the package script it runs or
// `check:all` — with or without `verifiedBy`. Stored payloads without the field still parse.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SubmitReleasePlanInput } from '@rogo/api-schemas';
import {
  planFileSchema,
  storedReleasePlanSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import type { AgentConfig } from '../../../src/agent-execution/core/domain/agent.js';
import { renderPhasePlan } from '../../../src/change-requests/core/activities/phase-planner/render.js';
import { renderReleasePlanBrief } from '../../../src/change-requests/core/activities/release-plan/brief.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import {
  releasePlanGateFindings,
  releasePlanGateReason,
} from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { renderReleasePlanDocs } from '../../../src/change-requests/core/activities/release-plan/renderers.js';
import { RELEASE_PLAN_CONTRACT_ID } from '../../../src/change-requests/core/activities/release-plan/tools.js';
import type { RequiredVerificationFact } from '../../../src/change-requests/core/domain/required-verification-facts.js';
import {
  namedOutsideDeveloper,
  outsideDeveloperNames,
  readRequiredVerificationFacts,
  requiredCommandAliases,
  requiredVerificationFacts,
  terminalInvocationOfScript,
} from '../../../src/change-requests/core/domain/required-verification-facts.js';
import { getContextGatherer } from '../../../src/change-requests/core/ports/ContextGatherer.port.js';
import { contractPromptBrief } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../../integration/_setup.js';

// ── fixtures ───────────────────────────────────────────────────────────────

const SMOKE: RequiredVerificationFact = {
  name: 'browser-smoke',
  command: 'bash scripts/verification-smoke.sh',
  aliases: ['scripts/verification-smoke.sh', 'e2e:smoke'],
};

const PNPM_SMOKE: RequiredVerificationFact = {
  name: 'browser-smoke',
  command: 'pnpm e2e:smoke',
  aliases: ['e2e:smoke'],
};

function ctx(overrides: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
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

type Phase = SubmitReleasePlanInput['phases'][number];
type Step = Phase['steps'][number];

const FILES = ['src/existing.ts', 'src/existing.spec.ts', 'src/helper.ts'];

function step(overrides: Partial<Step> = {}): Step {
  return {
    id: 'S1',
    title: 'Add the operation',
    does: ['Implement the operation end to end.'],
    files: FILES,
    doneMeans: ['The operation typechecks and its unit tests pass.'],
    after: [],
    ...overrides,
  };
}

function plan(stepOverrides: Partial<Step> = {}): SubmitReleasePlanInput {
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
          { path: 'src/helper.ts', status: 'new' },
        ],
        after: [],
        beyondCode: [],
        createsFunctionalAreas: [],
        satisfies: ['R1'],
        steps: [step(stepOverrides)],
      },
    ],
    documentConformance: [],
  };
}

const VERIFIED_BY = { specs: ['apps/api/test/e2e/operation.e2e.spec.ts'] };

// ── the gate ───────────────────────────────────────────────────────────────

describe('a developer step’s doneMeans names only what its sandbox can do', () => {
  it('accepts a step with verifiedBy and an executable doneMeans', () => {
    expect(
      releasePlanGateReason(
        plan({ verifiedBy: VERIFIED_BY }),
        ctx({ requiredVerification: [SMOKE] }),
      ),
    ).toBeNull();
  });

  it.each([
    ['without verifiedBy', {}],
    ['with verifiedBy', { verifiedBy: VERIFIED_BY }],
  ])('refuses e2e:smoke, the package script the required command runs, %s', (_label, extra) => {
    const reason = releasePlanGateReason(
      plan({ ...extra, doneMeans: ['`pnpm e2e:smoke` passes.'] }),
      ctx({ requiredVerification: [SMOKE] }),
    );
    expect(reason).toMatch(/phase P1, step S1 names [^;.]*`e2e:smoke`/);
    expect(reason).toContain('`bash scripts/verification-smoke.sh`');
    expect(reason).toContain('with or without verifiedBy');
  });

  it.each([
    ['without verifiedBy', {}],
    ['with verifiedBy', { verifiedBy: VERIFIED_BY }],
  ])('refuses the configured command itself, %s', (_label, extra) => {
    const findings = releasePlanGateFindings(
      plan({ ...extra, doneMeans: ['Run bash scripts/verification-smoke.sh and it exits 0.'] }),
      ctx({ requiredVerification: [SMOKE] }),
    );
    expect(findings.map((f) => f.code)).toEqual(['outside_developer_done_means']);
    expect(findings[0]?.reason).toMatch(
      /step S1 names [^;]*`bash scripts\/verification-smoke\.sh`/,
    );
  });

  it('refuses the script file the configured command runs, named alone', () => {
    expect(
      releasePlanGateReason(
        plan({ doneMeans: ['./scripts/verification-smoke.sh is green.'] }),
        ctx({ requiredVerification: [SMOKE] }),
      ),
    ).toMatch(/step S1 names [^;]*`scripts\/verification-smoke\.sh`/);
  });

  it.each([
    ['without verifiedBy', {}],
    ['with verifiedBy', { verifiedBy: VERIFIED_BY }],
  ])('refuses check:all, required scripts or none, %s', (_label, extra) => {
    const doneMeans = ['pnpm check:all is green.'];
    for (const context of [ctx(), ctx({ requiredVerification: [PNPM_SMOKE] })]) {
      const reason = releasePlanGateReason(plan({ ...extra, doneMeans }), context);
      expect(reason).toMatch(/phase P1, step S1 names [^;]*`check:all`/);
    }
  });

  it('names every offending step in one refusal', () => {
    const payload = plan({ doneMeans: ['pnpm e2e:smoke passes.'] });
    const phase = payload.phases[0];
    if (phase === undefined) throw new Error('one phase');
    phase.steps.push(step({ id: 'S2', after: ['S1'], doneMeans: ['Then pnpm check:all.'] }));
    const findings = releasePlanGateFindings(payload, ctx({ requiredVerification: [PNPM_SMOKE] }));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.reason).toMatch(/step S1 names [^;]*`e2e:smoke`/);
    expect(findings[0]?.reason).toMatch(/step S2 names [^;]*`check:all`/);
  });

  it('matches whole names only: pnpm check, e2e:smoke-web, precheck:all and prose pass', () => {
    const doneMeans = [
      'pnpm check is green.',
      'The e2e:smoke-web script is untouched.',
      'precheck:all still lists the file.',
      'The smoke suite would pass once verification runs it.',
    ];
    expect(
      releasePlanGateReason(plan({ doneMeans }), ctx({ requiredVerification: [PNPM_SMOKE] })),
    ).toBeNull();
  });
});

// ── the facts ──────────────────────────────────────────────────────────────

describe('verifiedBy needs a required verification script to run it', () => {
  it('refuses verifiedBy where the repository has no required verification script', () => {
    const findings = releasePlanGateFindings(
      plan({ verifiedBy: VERIFIED_BY }),
      ctx({ specsRunAfterDelivery: false }),
    );
    expect(findings.map((f) => f.code)).toEqual(['verified_by_without_verification']);
    expect(findings[0]?.reason).toContain('phase P1, step S1');
    expect(findings[0]?.reason).toContain('apps/api/test/e2e/operation.e2e.spec.ts');
    expect(findings[0]?.reason).toContain('no required verification script');
  });

  it('accepts verifiedBy where a required script runs, or where the settings were not read', () => {
    expect(
      releasePlanGateReason(
        plan({ verifiedBy: VERIFIED_BY }),
        ctx({ requiredVerification: [SMOKE], specsRunAfterDelivery: true }),
      ),
    ).toBeNull();
    expect(releasePlanGateReason(plan({ verifiedBy: VERIFIED_BY }), ctx())).toBeNull();
  });

  it('asks nothing of a plan with no verifiedBy', () => {
    expect(releasePlanGateReason(plan(), ctx({ specsRunAfterDelivery: false }))).toBeNull();
    expect(
      releasePlanGateReason(
        plan({ verifiedBy: { specs: [] } }),
        ctx({ specsRunAfterDelivery: false }),
      ),
    ).toBeNull();
  });
});

describe('required verification as facts', () => {
  const SCRIPTS = {
    check: 'scripts/check.sh',
    'check:all': 'scripts/check-all.sh',
    'e2e:smoke': 'scripts/e2e-stack.sh --shards 1 up && scripts/e2e-stack.sh test --smoke',
    'verify:smoke': 'bash scripts/verification-smoke.sh',
  };

  it('a pnpm command goes by its package script', () => {
    expect(requiredCommandAliases('pnpm e2e:smoke', SCRIPTS)).toEqual(['e2e:smoke']);
    expect(requiredCommandAliases('npm run e2e:smoke', SCRIPTS)).toEqual(['e2e:smoke']);
  });

  it('a script file goes by its path and every package script that runs it', () => {
    expect(requiredCommandAliases('bash scripts/verification-smoke.sh', SCRIPTS)).toEqual([
      'scripts/verification-smoke.sh',
      'verify:smoke',
    ]);
  });

  it('reads the required names from the settings and nothing else', () => {
    const settings = {
      verification: {
        scripts: {
          'browser-smoke': { command: 'pnpm e2e:smoke', timeoutMs: 1_200_000 },
          lint: { command: 'pnpm lint' },
        },
        requiredScripts: ['browser-smoke'],
      },
    };
    expect(requiredVerificationFacts(settings, SCRIPTS)).toEqual([
      { name: 'browser-smoke', command: 'pnpm e2e:smoke', aliases: ['e2e:smoke'] },
    ]);
    expect(requiredVerificationFacts({}, SCRIPTS)).toEqual([]);
    // Malformed required settings park `local_verification`; they are no fact here.
    expect(
      requiredVerificationFacts({ verification: { requiredScripts: ['missing'] } }, SCRIPTS),
    ).toEqual([]);
  });

  it('check:all is always run outside the developer', () => {
    expect(outsideDeveloperNames([])).toEqual(['check:all']);
    expect(namedOutsideDeveloper('Run `pnpm check:all`.', outsideDeveloperNames([]))).toEqual([
      'check:all',
    ]);
  });
});

// ── the brief ──────────────────────────────────────────────────────────────

describe('the planner is told what runs outside the developer', () => {
  it('names each required script, its command and aliases, and check:all', () => {
    const brief = renderReleasePlanBrief(
      {},
      { activityType: 'release_planner', stepParameters: {}, requiredVerification: [SMOKE] },
    );
    expect(brief).toContain('## Verification that runs outside the developer');
    expect(brief).toContain(
      '- `browser-smoke` — `bash scripts/verification-smoke.sh` (also `scripts/verification-smoke.sh`, `e2e:smoke`)',
    );
    expect(brief).toContain('They and `check:all` run outside the developer.');
    expect(brief).toContain('`verifiedBy.specs`');
  });

  it('says nothing of it when the repository requires no script', () => {
    const brief = renderReleasePlanBrief(
      {},
      { activityType: 'release_planner', stepParameters: {} },
    );
    expect(brief).not.toContain('outside the developer');
  });
});

// ── the schemas, the plan file and the phase plan ──────────────────────────

describe('verifiedBy is stored, rendered and optional', () => {
  it('a payload and a plan file written before it still parse', () => {
    const old = plan();
    expect(submitReleasePlanSchema.safeParse(old).success).toBe(true);
    expect(storedReleasePlanSchema.safeParse(old).success).toBe(true);
    const [file] = renderReleasePlanDocs({ crNumber: 1, crSlug: 'x', crTitle: 'X', payload: old });
    const parsed = planFileSchema.parse(parseYaml(file?.content ?? ''));
    expect(parsed.phases[0]?.steps[0]).not.toHaveProperty('verifiedBy');
  });

  it('a step’s verifiedBy reaches plan.yaml and the phase plan', () => {
    const payload = submitReleasePlanSchema.parse(plan({ verifiedBy: VERIFIED_BY }));
    expect(payload.phases[0]?.steps[0]?.verifiedBy).toEqual(VERIFIED_BY);
    const [file] = renderReleasePlanDocs({ crNumber: 1, crSlug: 'x', crTitle: 'X', payload });
    const parsed = planFileSchema.parse(parseYaml(file?.content ?? ''));
    expect(parsed.phases[0]?.steps[0]?.verifiedBy).toEqual(VERIFIED_BY);
    const phase = parsed.phases[0];
    if (phase === undefined) throw new Error('one phase');
    const phasePlan = renderPhasePlan({
      cr: parsed.cr,
      phase,
      phaseNumber: 1,
      totalPhases: 1,
      delivers: 'The whole path.',
      planPath: '_rogo/change-requests/CR-1-x/plan.yaml',
    });
    expect(phasePlan).toContain('Verified by (local verification runs these');
    expect(phasePlan).toContain('`apps/api/test/e2e/operation.e2e.spec.ts`');
  });

  it('verifiedBy is exactly { specs: string[] }', () => {
    expect(submitReleasePlanSchema.safeParse(plan({ verifiedBy: { specs: [''] } })).success).toBe(
      false,
    );
  });
});

// ── from the repository's settings, through the gate context and the gatherer ──

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

// A change request on the seeded repository, its settings requiring the smoke script.
async function crWithRequiredSmoke(): Promise<string> {
  const harness = buildTestApp();
  const repo = harness.store.repositories.get(TEST_IDS.repositoryId);
  if (repo === undefined) throw new Error('seed missing the repository');
  harness.store.repositories.set(TEST_IDS.repositoryId, {
    ...repo,
    settings: {
      ...repo.settings,
      verification: {
        scripts: { 'browser-smoke': { command: 'bash scripts/verification-smoke.sh' } },
        requiredScripts: ['browser-smoke'],
      },
    },
  });
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Smoke required', requirements: '' },
    'tester',
  );
  return cr.id;
}

describe('the facts come from the repository’s settings', () => {
  let worktree: string;

  beforeEach(async () => {
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-outside-developer-'));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this spec's own temp dir.
    await writeFile(
      path.join(worktree, 'package.json'),
      JSON.stringify({ scripts: { 'e2e:smoke': 'bash scripts/verification-smoke.sh' } }),
    );
  });

  afterEach(async () => {
    resetAllPorts();
    await rm(worktree, { recursive: true, force: true });
  });

  it('the gate context reads them, with the package script read off the worktree', async () => {
    const changeRequestId = await crWithRequiredSmoke();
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
    expect(gateCtx.requiredVerification).toEqual([
      {
        name: 'browser-smoke',
        command: 'bash scripts/verification-smoke.sh',
        aliases: ['scripts/verification-smoke.sh', 'e2e:smoke'],
      },
    ]);
    expect(gateCtx.specsRunAfterDelivery).toBe(true);
    expect(
      releasePlanGateFindings(plan({ doneMeans: ['e2e:smoke passes.'] }), gateCtx).map(
        (f) => f.code,
      ),
    ).toContain('outside_developer_done_means');
  });

  it('the planner’s context carries them into its brief', async () => {
    const changeRequestId = await crWithRequiredSmoke();
    const ctxOf = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'release_planner',
      changeRequestId,
      activityRecordId: 'record-1',
      stepKey: 'step-5',
      agentConfig: STUB_CONFIG,
    });
    expect(ctxOf.requiredVerification?.map((fact) => fact.command)).toEqual([
      'bash scripts/verification-smoke.sh',
    ]);
    const brief = contractPromptBrief(RELEASE_PLAN_CONTRACT_ID, ctxOf.priorOutputs, {
      activityType: 'release_planner',
      stepParameters: ctxOf.stepParameters,
      ...(ctxOf.requiredVerification !== undefined && {
        requiredVerification: ctxOf.requiredVerification,
      }),
    });
    expect(brief).toContain('- `browser-smoke` — `bash scripts/verification-smoke.sh`');
  });
});

// ── rogo-mvp's real configuration: a script file whose terminal call is a package script's ──

// This repository's own files, as a worktree of rogo-mvp has them.
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');

async function realFiles(): Promise<{ smokeScript: string; packageJson: string }> {
  /* eslint-disable security/detect-non-literal-fs-filename -- this repository's own two files, fixed paths. */
  return {
    smokeScript: await readFile(path.join(REPO_ROOT, 'scripts/verification-smoke.sh'), 'utf8'),
    packageJson: await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  };
  /* eslint-enable security/detect-non-literal-fs-filename */
}

const ROGO_SETTINGS = {
  verification: {
    scripts: { 'browser-smoke': { command: 'bash scripts/verification-smoke.sh' } },
    requiredScripts: ['browser-smoke'],
  },
};

describe('a required script file goes by the package script that ends on its call', () => {
  let worktree: string;

  beforeEach(async () => {
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-terminal-call-'));
  });

  afterEach(async () => {
    await rm(worktree, { recursive: true, force: true });
  });

  async function worktreeOf(smokeScript: string, packageJson: string): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this spec's own temp dir.
    await mkdir(path.join(worktree, 'scripts'));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this spec's own temp dir.
    await writeFile(path.join(worktree, 'scripts/verification-smoke.sh'), smokeScript);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this spec's own temp dir.
    await writeFile(path.join(worktree, 'package.json'), packageJson);
  }

  it('verification-smoke.sh and e2e:smoke both end on `e2e-stack.sh test --smoke`', async () => {
    const { smokeScript } = await realFiles();
    expect(terminalInvocationOfScript(smokeScript)).toBe('e2e-stack.sh test --smoke');
  });

  it('rogo-mvp’s real config: e2e:smoke is the one package-script alias, and the gate refuses it', async () => {
    const { smokeScript, packageJson } = await realFiles();
    await worktreeOf(smokeScript, packageJson);
    const facts = await readRequiredVerificationFacts(ROGO_SETTINGS, worktree);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.aliases.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'e2e:smoke',
      'scripts/verification-smoke.sh',
    ]);
    const context = ctx({ requiredVerification: facts });
    expect(
      releasePlanGateReason(plan({ doneMeans: ['`pnpm e2e:smoke` passes.'] }), context),
    ).toMatch(/step S1 names [^;]*`e2e:smoke`/);
    expect(
      releasePlanGateReason(
        plan({ verifiedBy: VERIFIED_BY, doneMeans: ['pnpm e2e:smoke passes.'] }),
        context,
      ),
    ).toMatch(/step S1 names [^;]*`e2e:smoke`/);
  });

  it('a near miss — a package script ending on another e2e-stack call — is no alias and passes', async () => {
    const { smokeScript } = await realFiles();
    const packageJson = JSON.stringify({
      scripts: {
        'e2e:up': 'scripts/e2e-stack.sh up && scripts/e2e-stack.sh wait',
        'e2e:smoke-down': 'scripts/e2e-stack.sh test --smoke && scripts/e2e-stack.sh down',
      },
    });
    await worktreeOf(smokeScript, packageJson);
    const facts = await readRequiredVerificationFacts(ROGO_SETTINGS, worktree);
    expect(facts[0]?.aliases).toEqual(['scripts/verification-smoke.sh']);
    expect(
      releasePlanGateReason(
        plan({ doneMeans: ['pnpm e2e:up and pnpm e2e:smoke-down are untouched.'] }),
        ctx({ requiredVerification: facts }),
      ),
    ).toBeNull();
  });

  it('only a script file’s call is compared: a script ending on a bare tool aliases nothing', () => {
    expect(terminalInvocationOfScript('#!/bin/sh\nset -e\npnpm test --smoke\n')).toBeNull();
    expect(
      terminalInvocationOfScript('"$here/e2e-stack.sh" --shards 2 test --smoke >/dev/null 2>&1\n'),
    ).toBe('e2e-stack.sh test --smoke');
  });
});
