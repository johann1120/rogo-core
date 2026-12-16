import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The triage-outcome table — baseline (cr-throughput-review-and-verification 0.2).
//
// For every functional area of three code maps, the design triage's outcome on today's code:
//
//   reading   the area's rigor reading, as Rogo fills it (`normaliseDesignTriage`)
//   level     the assurance level the triage hoists (`toOutput` → `deriveAssuranceLevel`)
//   depth     the lowest design depth the submit gate accepts (G3 rigor floor, G3b migration,
//             G3c one-way door)
//   floor     the routing's `rigorFloor` (`deriveRouting` → `floorFromReadings`)
//   design    the level the design review gate runs at on that triage (`runGateCycle`, the real
//             `Design review` row of `CR_STEPS`: `level_source: 1`, raised by a one-way door)
//   code      the level a phase's code review runs at on the level the CR resolved
//             (`assuranceHoist` → `inheritedAssurance`, the real `Code review` row of
//             `PHASE_STEPS`) when the developer's diff touches no `full` folder
//
// Every value is a literal, and every row is its own test, so a change to the triage's rules
// shows up as edited rows of the table below. Phase 5 of the plan changed `level`, `design` and
// `code` on the rows whose only L3 cause was an area reading `full`, and nothing else; a row
// that moves any other way is a regression.
//
// The code maps (`test/fixtures/triage-outcome/`):
//   sample-repo   the e2e fixture's map, byte for byte as `scripts/make-fixture-repo.sh` writes
//                 it — the drift guard below holds the copy to the script.
//   rig           `rogo-mvp-test`'s map, copied from `origin/main` (`rig/source.json` names the
//                 commit). Never read from the rig's checkout at test time.
//   cr-4-areas    hand-built: `cr-intake` and `sessions`, the two areas CR-4 touched, each with
//                 a `full` backend folder and web folders that declare no rigor. The rig has
//                 neither area — they are Rogo's own.
//
// Policy copies sit at their repository path with the `_rogo/` segment dropped, and the central
// list as `functional-area-list.yaml` at the fixture root (the layout of
// `test/_helpers/code-map-baseline.ts`), so Rogo's own code map never reads them as its own.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { designTriageContract } from '../../../src/change-requests/core/activities/design-triage/contract.js';
import type { DesignTriageGateContext } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { designTriageGateReason } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { deriveRouting } from '../../../src/change-requests/core/activities/design-triage/routing.js';
import type {
  DesignDepth,
  SubmitDesignTriageInput,
} from '../../../src/change-requests/core/activities/design-triage/schema.js';
import {
  ANALYSIS_KINDS,
  submitDesignTriageSchema,
} from '../../../src/change-requests/core/activities/design-triage/schema.js';
import { normaliseDesignTriage } from '../../../src/change-requests/core/activities/design-triage/server-filled.js';
import { hoistedAssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { gateCycleStepConfigSchema } from '../../../src/change-requests/core/domain/workflow-config-schemas.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  assuranceHoist,
  type HumanStepResolver,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { declaredAreas } from '../../../src/governance/core/code-map-driven-governance/labels.js';
import {
  isListFile,
  isPolicyFile,
  LIST_FIXTURE,
  policyFixturePath,
} from '../../_helpers/code-map-baseline.js';

const FIXTURES = fileURLToPath(new URL('../../fixtures/triage-outcome/', import.meta.url));
const FIXTURE_SCRIPT = fileURLToPath(
  new URL('../../../scripts/make-fixture-repo.sh', import.meta.url),
);

const MAPS = ['sample-repo', 'rig', 'cr-4-areas'] as const;
type MapName = (typeof MAPS)[number];

// ── the fixtures ─────────────────────────────────────────────────────────────

async function fixtureFiles(map: MapName): Promise<string[]> {
  const listing = await readFile(path.join(FIXTURES, map, 'files.txt'), 'utf8');
  return listing.split('\n').filter((line) => line !== '');
}

// The real compiler over the fixture's listing. A policy file or list the listing names but
// the fixture lacks rejects: a broken copy never reads as "no file".
async function compileFixture(map: MapName): Promise<CompiledAreaIndex> {
  const root = path.join(FIXTURES, map);
  return compileAreaIndexFromFiles(await fixtureFiles(map), (repoPath) => {
    if (isListFile(repoPath)) return readFile(path.join(root, LIST_FIXTURE), 'utf8');
    if (isPolicyFile(repoPath))
      return readFile(path.join(root, policyFixturePath(repoPath)), 'utf8');
    return Promise.resolve(null);
  });
}

const indexes = new Map<MapName, CompiledAreaIndex>();

beforeAll(async () => {
  for (const map of MAPS) indexes.set(map, await compileFixture(map));
});

function indexOf(map: MapName): CompiledAreaIndex {
  const index = indexes.get(map);
  if (index === undefined) throw new Error(`fixture ${map} was not compiled`);
  return index;
}

// ── the triage, run the way a submit runs it ─────────────────────────────────

type Signal = 'none' | 'migration' | 'one-way door';
type Level = 1 | 2 | 3;

interface Outcome {
  reading: string;
  level: Level;
  depth: DesignDepth;
  floor: 'minimal' | 'full' | null;
  design: Level;
  code: Level;
}

const ONE_WAY_DECISION = {
  slug: 'store-the-new-shape',
  title: 'Store the new shape',
  context: 'Rows written before the change do not carry the field.',
  decision: 'Write the field on every new row.',
  consequences: 'Old rows stay without it; every reader handles both.',
  reversibility: 'one_way',
  areas: [],
  tags: [],
} as const;

// What the analyst submits: the advertised shape, so no `rigor` — Rogo fills it.
function submission(depth: DesignDepth, signal: Signal): Record<string, unknown> {
  return {
    request: { restated: ['The change under triage.'] },
    verdict: { depth, confidence: 'high', reason: ['Fixture verdict.'] },
    mustCover: [],
    requiredAnalyses: [],
    risks:
      signal === 'migration'
        ? [{ risk: 'Stored rows gain a field', location: 'data/db.json', kind: 'migration' }]
        : [],
    questions: { forDesign: [], forRequester: [] },
    decisions: signal === 'one-way door' ? [ONE_WAY_DECISION] : [],
  };
}

function gateContext(index: CompiledAreaIndex, areas: string[]): DesignTriageGateContext {
  return {
    areaIndex: index,
    assessmentAreas: areas.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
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
}

// The lowest depth the submit gate accepts: `minimal` first, `full` when the gate refuses it.
// The normalise → parse → gate order is the submit path's.
function acceptedPayload(ctx: DesignTriageGateContext, signal: Signal): SubmitDesignTriageInput {
  const refusals: string[] = [];
  for (const depth of ['minimal', 'full'] as const) {
    const payload = submitDesignTriageSchema.parse(
      normaliseDesignTriage(submission(depth, signal), ctx),
    );
    const reason = designTriageGateReason(payload, ctx);
    if (reason === null) return payload;
    refusals.push(`${depth}: ${reason}`);
  }
  throw new Error(`the gate accepts no depth:\n${refusals.join('\n')}`);
}

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

function gateRow(
  rows: readonly { stepIndex: number; kind: string; config?: unknown }[],
  label: string,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const row = rows.find(
    (candidate) =>
      candidate.kind === 'gate_cycle' &&
      (candidate.config as { label?: string } | undefined)?.label === label,
  );
  if (row === undefined) throw new Error(`no gate labelled ${label}`);
  return {
    id: `gate-${String(row.stepIndex)}`,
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

// Runs the gate with every reviewer approving, and reads the level off who was called: each
// level's own reviewer is `<…>_l<N>`.
async function levelRun(
  step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  stepResults: Map<number, StepExecutionResult>,
  inheritedAssurance?: Record<string, unknown> | null,
): Promise<Level> {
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
  await runGateCycle(
    {
      correlationId: 'corr-1',
      changeRequestId: 'cr-1',
      currentPhaseId: null,
      stepResults,
      ...(inheritedAssurance === undefined ? {} : { inheritedAssurance }),
    },
    step,
    execute,
    () => Promise.resolve(),
    NO_HUMAN,
    () => true,
  );
  const levels = calls.flatMap((call) => {
    const match = /_l([123])$/.exec(call);
    return match === null ? [] : [Number(match[1]) as Level];
  });
  const [level] = levels;
  if (levels.length !== 1 || level === undefined) {
    throw new Error(`expected one level reviewer, got ${calls.join(', ')}`);
  }
  return level;
}

async function triageOutcome(map: MapName, areas: string[], signal: Signal): Promise<Outcome> {
  const ctx = gateContext(indexOf(map), areas);
  const payload = acceptedPayload(ctx, signal);
  const triage = designTriageContract.toOutput(payload, ctx);
  const level = hoistedAssuranceLevel(triage);
  if (level === null) throw new Error('the triage hoisted no level');

  // The CR workflow: step 1 is the triage, the design review reads its level from there.
  const crResults = results([[1, triage]]);
  const design = await levelRun(gateRow(CR_STEPS, 'Design review'), crResults);
  // A phase sees only the CR's resolved level, plus its own developer output — here one whose
  // diff touched nothing `full`, so it hoists no level of its own.
  const developer = { shape: 'code_change', summary: 'diff', fileChanges: [], touchedAreas: [] };
  const code = await levelRun(
    gateRow(PHASE_STEPS, 'Code review'),
    results([[1, developer]]),
    assuranceHoist(crResults),
  );

  return {
    reading: payload.rigor.readings
      .map((reading) => `${reading.area}=${reading.rigor ?? 'null'}`)
      .join(' '),
    level,
    depth: payload.verdict.depth,
    floor: deriveRouting(payload).rigorFloor,
    design,
    code,
  };
}

// ── the table ────────────────────────────────────────────────────────────────

interface Row extends Outcome {
  map: MapName;
  areas: string;
  signal: Signal;
}

// `areas` is space-separated: the assessment's classification, primary first.
// What Phase 5 (5.1) moved — only rows whose L3 came from a `full` area reading alone (the triage
// no longer escalates on an area's rigor class; the developer's diff does, see
// touched-areas-escalation.baseline.spec.ts):
//   · rig `signing-in` and `signing-in look-and-feel`, and every cr-4-areas `none` row:
//     `level`, `design` and `code` 3 → 2;
//   · every one-way-door row: `level` and `code` → 3 (5.1: a door known at triage escalates; before,
//     it raised only the CR-level gates, so sample-repo's and the rig's read 2 / 3 / 2).
// `reading`, `depth` and `floor` stayed on every row (G3 keeps the area floor for design depth),
// and every migration row stayed at L3.
// biome-ignore format: one row per line, so a changed outcome is a one-line diff of its row
const TABLE: Row[] = [
  // sample-repo — no area declares a rigor class; no folder earns the L1 discount (the root
  // declares no `risk`, `src/` is a contract surface).
  { map: 'sample-repo', areas: 'sample-app', signal: 'none', reading: 'sample-app=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'arithmetic', signal: 'none', reading: 'arithmetic=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'reliability', signal: 'none', reading: 'reliability=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'adding-numbers', signal: 'none', reading: 'adding-numbers=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'styling', signal: 'none', reading: 'styling=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'shared', signal: 'none', reading: 'shared=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'sample-repo', areas: 'arithmetic', signal: 'migration', reading: 'arithmetic=null', level: 3, depth: 'full', floor: 'full', design: 3, code: 3 },
  { map: 'sample-repo', areas: 'arithmetic', signal: 'one-way door', reading: 'arithmetic=null', level: 3, depth: 'full', floor: null, design: 3, code: 3 },

  // rig — `signing-in` is the one area with a `full` folder (server/auth); its web folder
  // (src/auth) declares none.
  { map: 'rig', areas: 'keeping-your-data', signal: 'none', reading: 'keeping-your-data=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'amounts', signal: 'none', reading: 'amounts=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'signing-in', signal: 'none', reading: 'signing-in=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'rig', areas: 'clients', signal: 'none', reading: 'clients=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'dashboard', signal: 'none', reading: 'dashboard=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'when-something-goes-wrong', signal: 'none', reading: 'when-something-goes-wrong=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'invoicing', signal: 'none', reading: 'invoicing=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'getting-paid', signal: 'none', reading: 'getting-paid=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'raising-invoices', signal: 'none', reading: 'raising-invoices=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'look-and-feel', signal: 'none', reading: 'look-and-feel=null', level: 2, depth: 'minimal', floor: null, design: 2, code: 2 },
  { map: 'rig', areas: 'signing-in look-and-feel', signal: 'none', reading: 'signing-in=full look-and-feel=null', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'rig', areas: 'clients', signal: 'migration', reading: 'clients=null', level: 3, depth: 'full', floor: 'full', design: 3, code: 3 },
  { map: 'rig', areas: 'clients', signal: 'one-way door', reading: 'clients=null', level: 3, depth: 'full', floor: null, design: 3, code: 3 },

  // cr-4-areas — CR-4's own classification is the `cr-intake sessions` row.
  { map: 'cr-4-areas', areas: 'change-requests', signal: 'none', reading: 'change-requests=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'cr-intake', signal: 'none', reading: 'cr-intake=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'agent-execution', signal: 'none', reading: 'agent-execution=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'agents', signal: 'none', reading: 'agents=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'sessions', signal: 'none', reading: 'sessions=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'cr-intake sessions', signal: 'none', reading: 'cr-intake=full sessions=full', level: 2, depth: 'full', floor: 'full', design: 2, code: 2 },
  { map: 'cr-4-areas', areas: 'cr-intake sessions', signal: 'migration', reading: 'cr-intake=full sessions=full', level: 3, depth: 'full', floor: 'full', design: 3, code: 3 },
  { map: 'cr-4-areas', areas: 'cr-intake sessions', signal: 'one-way door', reading: 'cr-intake=full sessions=full', level: 3, depth: 'full', floor: 'full', design: 3, code: 3 },
];

describe('the triage-outcome table (baseline)', () => {
  it.each(
    TABLE,
  )('$map · $areas · $signal → L$level, $depth, floor $floor; design review L$design, code review L$code', async ({
    map,
    areas,
    signal,
    ...expected
  }) => {
    expect(await triageOutcome(map, areas.split(' '), signal)).toEqual(expected);
  });
});

const byName = (a: string, b: string): number => a.localeCompare(b);

// ── what the table rests on ──────────────────────────────────────────────────

describe('the fixtures under the table', () => {
  it.each(MAPS)('%s compiles with no warning, error or hierarchy error', (map) => {
    const index = indexOf(map);
    expect(index.warnings).toEqual([]);
    expect(index.errors).toEqual([]);
    expect(index.hierarchyErrors).toEqual([]);
  });

  // "For each area": a functional area the map gains or loses changes this list, and the table
  // must gain or lose its row with it.
  it.each(MAPS)('%s has exactly one no-signal, single-area row per declared area', (map) => {
    const declared = declaredAreas(indexOf(map)).map((area) => area.area);
    const rows = TABLE.filter(
      (row) => row.map === map && row.signal === 'none' && !row.areas.includes(' '),
    ).map((row) => row.areas);
    expect(rows.toSorted(byName)).toEqual(declared.toSorted(byName));
  });

  it('sample-repo is byte for byte what make-fixture-repo.sh writes', async () => {
    const script = await readFile(FIXTURE_SCRIPT, 'utf8');
    const root = path.join(FIXTURES, 'sample-repo');
    const written = [...script.matchAll(/^cat > (\S+) <<'YAML'\n([\s\S]*?)^YAML$/gm)].map(
      ([, repoPath, body]) => ({ repoPath: repoPath ?? '', body: body ?? '' }),
    );
    expect(written.map((file) => file.repoPath).toSorted(byName)).toEqual([
      '_rogo/functional-area-list.yaml',
      '_rogo/policy.yaml',
      'src/_rogo/policy.yaml',
      'src/validation/_rogo/policy.yaml',
    ]);
    for (const { repoPath, body } of written) {
      const copy = isListFile(repoPath) ? LIST_FIXTURE : policyFixturePath(repoPath);
      expect(await readFile(path.join(root, copy), 'utf8'), repoPath).toBe(body);
    }
  });
});
