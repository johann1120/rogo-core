import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The diff-time escalation — baseline (cr-throughput-review-and-verification 0.2, kept by 5.2).
//
// Once the developer has written code, every changed file resolves to its OWN folder
// (`resolveLabels(index, filePath).rigor`, inherited floors included), `touchedAreasOf` demands
// level 3 when one of them is `full`, the developer's output hoists it (`touched-areas-hoist.ts`
// on the prose path, the developer contract's `toOutput` on the structured one), and the phase's
// code review raises its inherited level from it (`PHASE_STEPS`, `inheritedAssurance`). This
// spec runs that chain from real policy files to the reviewer the gate calls:
//
//   policy files on disk → compileAreaIndex → touchedAreasOf → the hoist → runGateCycle
//
// What it pins: a diff in a `full` folder lands the code review at L3; a diff only in an area's
// web folders — CR-4's shape — hoists nothing, whatever the area reads at triage. Phase 5 moves
// the triage's escalation onto exactly this; it must leave everything here as it is.
//
// Already covered elsewhere, and not repeated: `touchedAreasOf` over hand-built index entries
// (assurance-level.spec.ts, "touchedAreasOf (developer)"); the compiler folding a parent's
// `rigor: full` into a child folder (area-map.spec.ts, code-map-central-list.spec.ts); the
// developer `toOutput` on an unmapped repo (developer-contract.spec.ts); a phase gate raising a
// literal inherited level (gate-validators-by-level.spec.ts). None of them compiles a map with
// `full` and non-`full` folders in one area, goes through `hoistTouchedAreas`, or ends at the
// code review gate from a diff.
//
// Fixtures: `test/fixtures/triage-outcome/cr-4-areas` (hand-built: CR-4's two areas, each with a
// `full` backend folder and web folders that declare no rigor) and `…/rig` (`rogo-mvp-test`'s map,
// copied from `origin/main`). Both are written into a scratch worktree under the OS temp folder,
// policies at their real `_rogo/policy.yaml` paths, because the prose hoist compiles from disk.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture and scratch folders */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledAreaIndex, SubmitFileChangesInput } from '@rogo/api-schemas';
import { flatLegacyView, submitFileChangesSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { designTriageContract } from '../../../src/change-requests/core/activities/design-triage/contract.js';
import type { DesignTriageGateContext } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { designTriageGateReason } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import {
  ANALYSIS_KINDS,
  submitDesignTriageSchema,
} from '../../../src/change-requests/core/activities/design-triage/schema.js';
import { normaliseDesignTriage } from '../../../src/change-requests/core/activities/design-triage/server-filled.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import {
  ASSURANCE_LEVEL_KEY,
  ASSURANCE_PINNED_KEY,
  hoistedAssuranceLevel,
  hoistedTouchedAreas,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { gateCycleStepConfigSchema } from '../../../src/change-requests/core/domain/workflow-config-schemas.js';
import { PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import type { ParsedOutput } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { hoistTouchedAreas } from '../../../src/change-requests/infrastructure/agents/execution/touched-areas-hoist.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  assuranceHoist,
  type HumanStepResolver,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { resolveLabels } from '../../../src/governance/core/code-map-driven-governance/labels.js';
import { touchedAreasOf } from '../../../src/governance/core/code-map-driven-governance/touched-areas.js';
import {
  isListFile,
  isPolicyFile,
  LIST_FIXTURE,
  policyFixturePath,
} from '../../_helpers/code-map-baseline.js';

const FIXTURES = fileURLToPath(new URL('../../fixtures/triage-outcome/', import.meta.url));

type MapName = 'cr-4-areas' | 'rig';

// ── the scratch worktrees ────────────────────────────────────────────────────

let scratch = '';
const worktrees = new Map<MapName, string>();
const indexes = new Map<MapName, CompiledAreaIndex>();

// Every listed file, at its repository path: the policies and the list with the fixture's
// bytes, everything else empty (a `files:` entry must name a path that exists).
async function materialize(map: MapName): Promise<string> {
  const source = path.join(FIXTURES, map);
  const root = path.join(scratch, map);
  const listing = await readFile(path.join(source, 'files.txt'), 'utf8');
  for (const repoPath of listing.split('\n').filter((line) => line !== '')) {
    const target = path.join(root, repoPath);
    await mkdir(path.dirname(target), { recursive: true });
    let content = '';
    if (isListFile(repoPath)) content = await readFile(path.join(source, LIST_FIXTURE), 'utf8');
    else if (isPolicyFile(repoPath)) {
      content = await readFile(path.join(source, policyFixturePath(repoPath)), 'utf8');
    }
    await writeFile(target, content);
  }
  return root;
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'rogo-touched-areas-'));
  for (const map of ['cr-4-areas', 'rig'] as const) {
    const root = await materialize(map);
    worktrees.set(map, root);
    indexes.set(map, await compileAreaIndex(root));
  }
});

afterAll(async () => {
  if (scratch !== '') await rm(scratch, { recursive: true, force: true });
});

function worktreeOf(map: MapName): string {
  const root = worktrees.get(map);
  if (root === undefined) throw new Error(`fixture ${map} was not materialized`);
  return root;
}

function indexOf(map: MapName): CompiledAreaIndex {
  const index = indexes.get(map);
  if (index === undefined) throw new Error(`fixture ${map} was not compiled`);
  return index;
}

// ── the diffs ────────────────────────────────────────────────────────────────

const SESSIONS_API =
  'apps/api/src/agent-execution/infrastructure/agents/sessions/HostedSessions.ts';
const AGENTS_API = 'apps/api/src/agent-execution/infrastructure/agents/model-agent.ts';
const INTAKE_TEMPORAL =
  'apps/api/src/change-requests/infrastructure/temporal/cr-intake/intake-workflow.ts';
const WORKFLOWS = 'apps/api/src/change-requests/infrastructure/temporal/workflows/cr-workflow.ts';
const INTAKE_CORE = 'apps/api/src/change-requests/core/cr-intake/approve.ts';
const SESSIONS_WEB = 'apps/web/src/agent-execution/components/agent-session/AgentSessionView.tsx';
const INTAKE_WEB = 'apps/web/src/change-requests/features/cr-intake/IntakePanel.tsx';
const CR_PAGE_WEB = 'apps/web/src/change-requests/components/CrPage.tsx';

interface Diff {
  name: string;
  map: MapName;
  files: string[];
  // Each file's own `resolveLabels(...).rigor`, in `files` order.
  rigor: ('full' | 'minimal' | null)[];
  areas: string[];
  level: 3 | null;
}

const DIFFS: Diff[] = [
  {
    name: "sessions' backend folder: a `files:` entry under a `full` folder keeps the folder's rigor",
    map: 'cr-4-areas',
    files: [SESSIONS_API],
    rigor: ['full'],
    areas: ['sessions'],
    level: 3,
  },
  {
    name: 'the `full` folder itself',
    map: 'cr-4-areas',
    files: [AGENTS_API],
    rigor: ['full'],
    areas: ['agents'],
    level: 3,
  },
  {
    name: "cr-intake's temporal folder: its own policy declares no rigor and inherits the parent's `full`",
    map: 'cr-4-areas',
    files: [INTAKE_TEMPORAL],
    rigor: ['full'],
    areas: ['cr-intake'],
    level: 3,
  },
  {
    name: 'a folder with no policy of its own under a `full` folder',
    map: 'cr-4-areas',
    files: [WORKFLOWS],
    rigor: ['full'],
    areas: ['change-requests'],
    level: 3,
  },
  {
    name: "CR-4's shape: web folders of cr-intake and sessions only",
    map: 'cr-4-areas',
    files: [SESSIONS_WEB, INTAKE_WEB],
    rigor: [null, null],
    areas: ['cr-intake', 'sessions'],
    level: null,
  },
  {
    name: 'a backend folder of a `full` area that is not itself `full`',
    map: 'cr-4-areas',
    files: [INTAKE_CORE],
    rigor: [null],
    areas: ['cr-intake'],
    level: null,
  },
  {
    name: 'web folders plus one file in a `full` folder',
    map: 'cr-4-areas',
    files: [INTAKE_WEB, CR_PAGE_WEB, SESSIONS_API],
    rigor: [null, null, 'full'],
    areas: ['change-requests', 'cr-intake', 'sessions'],
    level: 3,
  },
  {
    name: 'a file no area covers',
    map: 'cr-4-areas',
    files: ['README.md'],
    rigor: [null],
    areas: ['unclaimed'],
    level: null,
  },
  {
    name: "rig: signing-in's server folder (server/auth declares `rigor: full`)",
    map: 'rig',
    files: ['server/auth/auth.ts'],
    rigor: ['full'],
    areas: ['signing-in'],
    level: 3,
  },
  {
    name: "rig: signing-in's web folder only (src/auth declares no rigor)",
    map: 'rig',
    files: ['src/auth/LoginPage.tsx', 'src/auth/session.ts'],
    rigor: [null, null],
    areas: ['signing-in'],
    level: null,
  },
];

describe('the fixtures compile clean', () => {
  it.each(['cr-4-areas', 'rig'] as const)('%s: no warning, error or hierarchy error', (map) => {
    const index = indexOf(map);
    expect(index.warnings).toEqual([]);
    expect(index.errors).toEqual([]);
    expect(index.hierarchyErrors).toEqual([]);
  });
});

describe('each changed file resolves to its own folder', () => {
  it.each(DIFFS)('$name', ({ map, files, rigor, areas, level }) => {
    const index = indexOf(map);
    expect(files.map((file) => resolveLabels(index, file).rigor)).toEqual(rigor);
    expect(touchedAreasOf(index, files)).toEqual({ areas, level });
  });
});

// ── the hoist onto the developer's output ────────────────────────────────────

function codeChange(files: string[]): ParsedOutput {
  return {
    status: 'success',
    artifacts: [],
    outputData: {
      shape: 'code_change',
      summary: 'diff',
      fileChanges: files.map((filePath) => ({
        filePath,
        operation: 'modify' as const,
        isTest: false,
        summary: ['changed'],
      })),
    },
  };
}

// The prose path: `model-agent.ts` runs this on every coder output.
async function proseHoist(map: MapName, files: string[]): Promise<Record<string, unknown>> {
  const context = { worktreePath: worktreeOf(map) } as AgentContext;
  const hoisted = await hoistTouchedAreas(context, codeChange(files));
  return { ...hoisted.outputData };
}

// The structured path: the developer contract's `toOutput`, from a gate context whose index
// was compiled from the same worktree (`buildGateContext` compiles it the same way).
function structuredHoist(map: MapName, files: string[]): Record<string, unknown> {
  const payload: SubmitFileChangesInput = submitFileChangesSchema.parse({
    summary: ['The change.'],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: ['changed'],
    })),
  });
  const ctx: DeveloperGateContext = {
    listing: null,
    pathExists: null,
    areaIndex: indexOf(map),
    plannedStepIds: [],
    draft: null,
  };
  return { ...developerContract.toOutput(payload, ctx) };
}

describe('the developer output hoists the level the diff demands', () => {
  it.each(DIFFS)('prose path — $name', async ({ map, files, areas, level }) => {
    const out = await proseHoist(map, files);
    expect(hoistedTouchedAreas(out)).toEqual(areas);
    // Absent, never a lower level, when the diff demands nothing.
    expect(ASSURANCE_LEVEL_KEY in flatLegacyView(out)).toBe(level !== null);
    expect(hoistedAssuranceLevel(out)).toBe(level);
  });

  it.each(DIFFS)('structured path — $name', ({ map, files, areas, level }) => {
    const out = structuredHoist(map, files);
    expect(hoistedTouchedAreas(out)).toEqual(areas);
    // Absent, never a lower level, when the diff demands nothing.
    expect(ASSURANCE_LEVEL_KEY in flatLegacyView(out)).toBe(level !== null);
    expect(hoistedAssuranceLevel(out)).toBe(level);
  });

  it('leaves an output that is not a code change alone', async () => {
    const context = { worktreePath: worktreeOf('cr-4-areas') } as AgentContext;
    const document: ParsedOutput = {
      status: 'success',
      artifacts: [],
      outputData: { shape: 'document', summary: 'a plan', documentPath: 'plan.md' },
    };
    expect(await hoistTouchedAreas(context, document)).toBe(document);
  });
});

// ── the phase's code review ──────────────────────────────────────────────────

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

function codeReviewGate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const row = PHASE_STEPS.find((candidate) => candidate.kind === 'gate_cycle');
  if (row === undefined) throw new Error('PHASE_STEPS has no gate');
  return {
    id: 'phase-gate',
    stepIndex: row.stepIndex,
    nextStepIndex: row.stepIndex + 1,
    kind: 'gate_cycle',
    activityType: null,
    config: gateCycleStepConfigSchema.parse(row.config),
  };
}

function results(
  entries: [number, Record<string, unknown> | null][],
): Map<number, StepExecutionResult> {
  return new Map(
    entries.map(([index, outputData]) => [
      index,
      { status: 'success' as const, activityRecordIds: [], outputData },
    ]),
  );
}

// Who the code review gate calls, every reviewer approving: the phase step results are the
// developer's hoisted output at its own step index; the CR's level arrives the way
// `cr-workflow.ts` hands it in, `assuranceHoist` over the CR's step results. The gate runs
// `local_verification` before the level's own reviewer, so it is first in every list.
async function codeReviewers(
  developerOutput: Record<string, unknown>,
  crLevel: Record<string, unknown> | null,
): Promise<string[]> {
  const calls: string[] = [];
  const execute = (input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    calls.push(input.activityType);
    return Promise.resolve({
      activityRecordId: `rec-${String(calls.length)}`,
      result: {
        status: 'success',
        artifacts: [],
        outputData: {
          shape: 'review_decision',
          summary: 'ok',
          decision: 'approved',
          comments: '',
          issues: [],
        },
      },
    });
  };
  const developerIndex = PHASE_STEPS.find((row) => row.activityType === 'developer')?.stepIndex;
  if (developerIndex === undefined) throw new Error('PHASE_STEPS has no developer');
  await runGateCycle(
    {
      correlationId: 'corr-1',
      changeRequestId: 'cr-1',
      currentPhaseId: 'phase-1',
      stepResults: results([[developerIndex, developerOutput]]),
      inheritedAssurance: crLevel === null ? null : assuranceHoist(results([[1, crLevel]])),
    },
    codeReviewGate(),
    execute,
    () => Promise.resolve(),
    NO_HUMAN,
    () => true,
  );
  return calls;
}

const L2 = { [ASSURANCE_LEVEL_KEY]: 2, [ASSURANCE_PINNED_KEY]: false };
const L3 = { [ASSURANCE_LEVEL_KEY]: 3, [ASSURANCE_PINNED_KEY]: false };
const PINNED_L2 = { [ASSURANCE_LEVEL_KEY]: 2, [ASSURANCE_PINNED_KEY]: true };

describe("the phase's code review runs at the level the diff raises it to", () => {
  it('a CR at L2 whose diff touches a `full` folder is reviewed at L3', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_WEB, SESSIONS_API]);
    expect(await codeReviewers(out, L2)).toEqual(['local_verification', 'code_review_l3']);
  });

  it('the inherited floor reaches the review: a child folder of a `full` policy lands at L3', async () => {
    const out = await proseHoist('cr-4-areas', [INTAKE_TEMPORAL]);
    expect(await codeReviewers(out, L2)).toEqual(['local_verification', 'code_review_l3']);
  });

  it('a CR at L2 whose diff is web-only stays at L2', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_WEB, INTAKE_WEB]);
    expect(await codeReviewers(out, L2)).toEqual(['local_verification', 'code_review_l2']);
  });

  // CR-4 before Phase 5: the triage hoisted L3 from the areas' `full` reading, so the web-only
  // diff was reviewed at L3 anyway — levels only rise. A CR at L3 for another reason (a
  // migration, a pin) still is.
  it('a CR the triage put at L3 stays at L3 on a web-only diff', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_WEB, INTAKE_WEB]);
    expect(await codeReviewers(out, L3)).toEqual(['local_verification', 'code_review_l3']);
  });

  it('with no CR level at all, a `full` diff alone raises the review to L3', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_API]);
    expect(await codeReviewers(out, null)).toEqual(['local_verification', 'code_review_l3']);
  });

  it('the structured path raises the review the same way', async () => {
    const full = structuredHoist('cr-4-areas', [SESSIONS_API]);
    const web = structuredHoist('cr-4-areas', [INTAKE_WEB]);
    expect(await codeReviewers(full, L2)).toEqual(['local_verification', 'code_review_l3']);
    expect(await codeReviewers(web, L2)).toEqual(['local_verification', 'code_review_l2']);
  });

  it('an operator pin wins over the diff: pinned L2 stays L2 on a `full` diff', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_API]);
    expect(await codeReviewers(out, PINNED_L2)).toEqual(['local_verification', 'code_review_l2']);
  });

  it('rig: a server/auth diff is reviewed at L3, a src/auth diff at L2', async () => {
    const server = await proseHoist('rig', ['server/auth/auth.ts']);
    const web = await proseHoist('rig', ['src/auth/LoginPage.tsx']);
    expect(await codeReviewers(server, L2)).toEqual(['local_verification', 'code_review_l3']);
    expect(await codeReviewers(web, L2)).toEqual(['local_verification', 'code_review_l2']);
  });
});

// ── from CR-4's triage to the phase's code review (cr-throughput 5.3) ────────
//
// The cases above hand the gate a literal CR level. These start where a CR starts: CR-4's
// triage over the same compiled map — `cr-intake` and `sessions`, both reading `full`, no
// migration, no one-way door — run the way a submit runs it (normalise → parse → gate →
// `toOutput`), and its output handed to the phase as `cr-workflow.ts` does. Since 5.1 that
// triage derives L2 (it no longer escalates on an area's rigor class), so the diff alone decides
// whether the code review runs at L3.

function cr4TriageRun(): {
  payload: ReturnType<typeof submitDesignTriageSchema.parse>;
  output: Record<string, unknown>;
} {
  const ctx: DesignTriageGateContext = {
    areaIndex: indexOf('cr-4-areas'),
    assessmentAreas: [
      { area: 'cr-intake', role: 'primary' },
      { area: 'sessions', role: 'touched' },
    ],
    requirementIds: [],
    acceptedDecisionIds: [],
    knownAnalysisKinds: [...ANALYSIS_KINDS],
    assuranceLevelPin: null,
    documentProfile: {
      schemaVersion: 1,
      profileDigest: 'e3b0c44298fc1c14',
      warnings: [],
      entries: [],
    },
  };
  // `full` depth: the areas' `full` reading still floors the design depth (G3).
  const submission = {
    request: { restated: ['Show the intake conversation in the session view.'] },
    verdict: { depth: 'full', confidence: 'high', reason: ['Fixture verdict.'] },
    mustCover: [],
    requiredAnalyses: [],
    risks: [],
    questions: { forDesign: [], forRequester: [] },
    decisions: [],
  };
  const payload = submitDesignTriageSchema.parse(normaliseDesignTriage(submission, ctx));
  const refusal = designTriageGateReason(payload, ctx);
  if (refusal !== null) throw new Error(`the triage gate refused: ${refusal}`);
  return { payload, output: { ...designTriageContract.toOutput(payload, ctx) } };
}

function cr4Triage(): Record<string, unknown> {
  return cr4TriageRun().output;
}

describe("CR-4's triage, then the phase's code review", () => {
  it('the triage reads both areas `full` and derives L2', () => {
    const { payload, output } = cr4TriageRun();
    expect(payload.rigor.readings).toEqual([
      { area: 'cr-intake', rigor: 'full' },
      { area: 'sessions', rigor: 'full' },
    ]);
    expect(hoistedAssuranceLevel(output)).toBe(2);
  });

  it('a diff touching the `full` sessions folder hoists L3 and the code review runs at L3', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_WEB, SESSIONS_API]);
    expect(hoistedAssuranceLevel(out)).toBe(3);
    expect(await codeReviewers(out, cr4Triage())).toEqual(['local_verification', 'code_review_l3']);
  });

  it('a web-only diff hoists nothing and the code review stays at L2', async () => {
    const out = await proseHoist('cr-4-areas', [SESSIONS_WEB, INTAKE_WEB]);
    expect(hoistedAssuranceLevel(out)).toBeNull();
    expect(await codeReviewers(out, cr4Triage())).toEqual(['local_verification', 'code_review_l2']);
  });
});
