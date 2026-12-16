// The doer/reviewer framework (design-levels-adoption Phase 1): the registry holds together, a
// declaration that does not is refused when the registry is built, every registered level's
// adapters keep the ports' promises (Liskov — run against each registered doer and reviewer
// adapter, the fixture level's included), each level's declared checks are the ones its doer's
// gate runs, and a check's result is what the reviewer is shown.

/* eslint-disable security/detect-non-literal-fs-filename -- fixture paths are fixed */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { nullCodeReviewPayload } from '../../../src/change-requests/core/activities/code-review/null-payload.js';
import { DETAILED_DESIGN_GATE_CHECK_IDS } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { DEVELOPER_GATE_CHECK_IDS } from '../../../src/change-requests/core/activities/developer/gate.js';
import { nullFileChangesPayload } from '../../../src/change-requests/core/activities/developer/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullPlanReviewPayload } from '../../../src/change-requests/core/activities/plan-review/null-payload.js';
import { PLANNER_GATE_CHECK_IDS } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { ARCHITECT_GATE_CHECK_IDS } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import type { AnyCheck } from '../../../src/change-requests/core/doer-reviewer/check.js';
import {
  checkStep,
  gateCheckIds,
  gateDeclarationErrors,
  levelGateSteps,
  ruleStep,
} from '../../../src/change-requests/core/doer-reviewer/gate-steps.js';
import type { LevelDefinition } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import {
  recordedChecksIn,
  recordedChecksOf,
  renderRecordedChecks,
  withProducerChecks,
} from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import {
  createLevelRegistry,
  type LevelRegistry,
  registryErrors,
} from '../../../src/change-requests/core/doer-reviewer/registry.js';
import {
  CHECKS,
  CHECKS_THE_ENGINE_RUNS,
  checkOf,
} from '../../../src/change-requests/core/levels/checks.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import type {
  DoerProtocolAdapter,
  ReviewerProtocolAdapter,
} from '../../../src/change-requests/core/review-protocol/adapter.js';
import { claimsCheck } from '../../../src/change-requests/core/structured-contract/checks/claims.js';
import { obligationLedgerCheck } from '../../../src/change-requests/core/structured-contract/checks/obligation-ledger.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { type FixturePayload, fixtureDoerAdapter } from '../../_helpers/fixture-level/doer.js';
import { fixtureLevel } from '../../_helpers/fixture-level/level.js';
import { FIXTURE_REGISTRY } from '../../_helpers/fixture-level/registry.js';
import {
  type FixtureReviewPayload,
  fixtureReviewerAdapter,
} from '../../_helpers/fixture-level/reviewer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '../../fixtures');

function json(relative: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(FIXTURES, relative), 'utf8')) as Record<string, unknown>;
}

// ── the registry ──────────────────────────────────────────────────────────────

describe('the level registry', () => {
  it('declares the architect, the detailed design, the planner and the developer, each tracing to the one above', () => {
    expect(LEVEL_REGISTRY.levels.map((level) => [level.id, level.doer, level.parent])).toEqual([
      ['architect', 'solution_architect', null],
      ['detailed_design', 'detailed_design', 'architect'],
      ['planner', 'release_planner', 'detailed_design'],
      ['developer', 'developer', 'planner'],
    ]);
    expect(LEVEL_REGISTRY.parentOf('planner')?.id).toBe('detailed_design');
    expect(LEVEL_REGISTRY.levelOfReviewer('plan_review_l3')?.id).toBe('planner');
    expect(LEVEL_REGISTRY.levelOfDoer('detailed_design')?.id).toBe('detailed_design');
    expect(LEVEL_REGISTRY.levelOfDoer('developer')?.id).toBe('developer');
    expect(LEVEL_REGISTRY.levelOfReviewer('code_review_l3')?.id).toBe('developer');
  });

  it('gives each level its stage and where a below-level note goes', () => {
    expect(LEVEL_REGISTRY.levels.map((level) => [level.id, level.stage, level.noteDownTo])).toEqual(
      [
        ['architect', 'architect', 'detailed_design'],
        ['detailed_design', 'design', 'developer'],
        ['planner', 'design', 'developer'],
        ['developer', 'code', null],
      ],
    );
  });

  it('resolves every check a level names, under its own id', () => {
    expect(registryErrors(LEVELS, CHECKS)).toEqual([]);
    for (const level of LEVEL_REGISTRY.levels) {
      expect(LEVEL_REGISTRY.checksOf(level.id).map((check) => check.id)).toEqual(level.checks);
    }
    for (const [key, check] of Object.entries(CHECKS)) expect(check.id).toBe(key);
  });

  it('refuses a declaration that does not hold together, naming why', () => {
    const architect = LEVEL_REGISTRY.level('architect');
    const broken: LevelDefinition[] = [
      { ...architect, checks: ['no.such-check'], noteDownTo: 'nowhere' },
      { ...architect, id: 'twin', doer: 'twin_doer', parent: 'ghost' },
    ];
    expect(() => createLevelRegistry(broken, CHECKS)).toThrow(/does not hold together/);
    expect(registryErrors(broken, CHECKS)).toEqual([
      '"design_review_l1" reviews at two levels',
      '"design_review_l2" reviews at two levels',
      '"design_review_l3" reviews at two levels',
      'level "architect" notes down to "nowhere", which is not declared',
      'level "architect" names check "no.such-check", which is not registered',
      'level "twin" names parent "ghost", which is not declared',
      'level "twin" notes down to "detailed_design", which is not declared',
    ]);
    const looping: LevelDefinition[] = [
      { ...fixtureLevel, id: 'a', doer: 'a', reviewers: { 1: [], 2: [], 3: [] }, parent: 'b' },
      { ...fixtureLevel, id: 'b', doer: 'b', reviewers: { 1: [], 2: [], 3: [] }, parent: 'a' },
    ];
    expect(registryErrors(looping, {})).toEqual([
      'level "a" names check "fixture.trace", which is not registered',
      'level "a"\'s parents loop',
      'level "b" names check "fixture.trace", which is not registered',
      'level "b"\'s parents loop',
    ]);
    expect(registryErrors([], { other: checkOf('claims') })).toEqual([
      'check "claims" is registered under "other"',
    ]);
  });

  it('takes the fixture level by one entry per level and per check, nothing else edited', () => {
    expect(FIXTURE_REGISTRY.levels.map((level) => level.id)).toEqual([
      ...LEVELS.map((level) => level.id),
      'fixture',
    ]);
    expect(FIXTURE_REGISTRY.checksOf('fixture').map((check) => check.id)).toEqual([
      'fixture.trace',
    ]);
    expect(FIXTURE_REGISTRY.parentOf('fixture')?.id).toBe('architect');
  });
});

// ── the declared checks are the doer's ────────────────────────────────────────

// A registered check as a gate step whose delivery and context are never read: only its id and
// mode matter to the declaration it is held to.
function probeCheckStep(id: 'design.trace' | 'architect.interfaces') {
  return checkStep<unknown, unknown, never, never, unknown>(
    checkOf(id),
    () => undefined as never,
    () => undefined as never,
  );
}

describe("a level's declared checks", () => {
  beforeAll(() => {
    registerActivityContracts();
  });

  it.each(
    LEVELS.map((level) => [level.id, level] as const),
  )('%s: the framework checks it names are the capabilities its doer declares', (_id, level) => {
    const contract = getStructuredContract(contractIdOf(level.doer));
    expect(level.checks.includes('obligation-ledger')).toBe(
      contract.answersObligations !== undefined,
    );
    const adapter = contract.reviewProtocol;
    expect(level.checks.includes('claims')).toBe(
      adapter?.side === 'doer' && adapter.claimsOf !== undefined,
    );
  });

  // The declaration is the source of truth for what a gate runs (design-levels-adoption, close):
  // each gate's check steps are built through `levelGateSteps`, which refuses at import a check the
  // level does not declare, one it declares that no step runs, or one out of the declared order.
  const GATE_CHECK_IDS: Readonly<Record<string, readonly string[]>> = {
    architect: ARCHITECT_GATE_CHECK_IDS,
    detailed_design: DETAILED_DESIGN_GATE_CHECK_IDS,
    planner: PLANNER_GATE_CHECK_IDS,
    developer: DEVELOPER_GATE_CHECK_IDS,
  };

  it('every level has a gate whose check ids are listed here', () => {
    expect(Object.keys(GATE_CHECK_IDS).toSorted((a, b) => a.localeCompare(b))).toEqual(
      LEVELS.map((l) => l.id).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it.each(
    LEVELS.map((level) => [level.id, level] as const),
  )('%s: its gate runs exactly the checks it declares, in their order, but the engine’s', (id, level) => {
    // eslint-disable-next-line security/detect-object-injection -- a declared level id into a literal map
    const ran = GATE_CHECK_IDS[id] ?? [];
    expect(ran).toEqual(
      level.checks.filter(
        (check) => !(CHECKS_THE_ENGINE_RUNS as readonly string[]).includes(check),
      ),
    );
    expect(gateDeclarationErrors(level, ran, CHECKS_THE_ENGINE_RUNS)).toEqual([]);
  });

  it('the checks the engine runs are the two `judgeGate` appends by capability', () => {
    expect([...CHECKS_THE_ENGINE_RUNS].toSorted((a, b) => a.localeCompare(b))).toEqual(
      [obligationLedgerCheck.id, claimsCheck.id].toSorted((a, b) => a.localeCompare(b)),
    );
  });

  describe('a gate built against its declaration', () => {
    const level = {
      id: 'probe',
      checks: ['obligation-ledger', 'design.trace', 'architect.interfaces'],
    };
    const rule = ruleStep<unknown, unknown, unknown>(() => null);
    const step = probeCheckStep;

    it('passes when its steps run every declared check once, in order, around its rules', () => {
      const steps = [rule, step('design.trace'), rule, step('architect.interfaces')];
      expect(levelGateSteps(level, steps, CHECKS_THE_ENGINE_RUNS)).toBe(steps);
      expect(gateCheckIds(steps)).toEqual(['design.trace', 'architect.interfaces']);
    });

    it('refuses a check the level does not declare, one it never runs, a second run and another order', () => {
      expect(() =>
        levelGateSteps(
          level,
          [step('design.trace'), step('architect.interfaces'), step('design.trace')],
          CHECKS_THE_ENGINE_RUNS,
        ),
      ).toThrow(/runs "design.trace" twice/);
      expect(gateDeclarationErrors(level, ['design.trace'], CHECKS_THE_ENGINE_RUNS)).toEqual([
        'it declares "architect.interfaces", which its gate never runs',
      ]);
      expect(
        gateDeclarationErrors(
          level,
          ['design.trace', 'architect.interfaces', 'design.locator-resolve'],
          CHECKS_THE_ENGINE_RUNS,
        ),
      ).toEqual(['its gate runs "design.locator-resolve", which the level does not declare']);
      expect(
        gateDeclarationErrors(
          level,
          ['obligation-ledger', 'design.trace', 'architect.interfaces'],
          CHECKS_THE_ENGINE_RUNS,
        ),
      ).toEqual(['its gate runs "obligation-ledger", which the engine runs for every contract']);
      expect(
        gateDeclarationErrors(
          level,
          ['architect.interfaces', 'design.trace'],
          CHECKS_THE_ENGINE_RUNS,
        ),
      ).toEqual([
        'its gate runs architect.interfaces, design.trace, not the declared order design.trace, architect.interfaces',
      ]);
    });
  });

  it('the stamp a reviewer is shown is the registered check’s own function', () => {
    const stamped = checkOf('obligation-ledger').stampAnswers(
      [
        {
          documentId: 'rule.a',
          status: 'holds',
          items: [{ n: 1, status: 'holds', locator: 'src/a.ts:1' }],
        },
      ],
      { profile: null, pathExists: null, acceptedDecisionIds: [] },
    );
    expect(stamped).toHaveLength(1);
  });
});

// ── Liskov: every registered adapter keeps its port's promises ────────────────

// One stored payload per contract, as its delivery recorded it.
const SAMPLES: Readonly<Record<string, () => unknown>> = {
  'solution_design@1': () => json('prior-outputs/cr-3/solution_architect.json')['payload'],
  'detailed_design@1': () => json('behaviour-baseline/cr-14/detailed_design.cycle-1.result.json'),
  'release_plan@1': () => json('prior-outputs/cr-3/release_planner.json')['payload'],
  'design_review@1': () => json('review-bench-hld/reviews/cr14-design_review_l3.cycle-1.json'),
  'detailed_design_review@1': () =>
    json('behaviour-baseline/cr-14/detailed_design_review_l3.cycle-1.result.json'),
  'plan_review@1': () => nullPlanReviewPayload('minimal'),
  'developer@1': () => nullFileChangesPayload('full'),
  'code_review@1': () => nullCodeReviewPayload('full'),
};

function contractIdOf(activityType: string): string {
  const id = activityTypeDefinition(activityType)?.structuredContract;
  if (id === undefined) throw new Error(`${activityType} has no contract`);
  return id;
}

interface Adapted<TAdapter> {
  activityType: string;
  adapter: TAdapter;
  sample: unknown;
}

// Every doer and every reviewer of every registered level, with its adapter and a sample payload
// its contract's stored schema reads.
function doersOf(
  registry: LevelRegistry<Readonly<Record<string, AnyCheck>>>,
): Adapted<DoerProtocolAdapter<unknown, unknown>>[] {
  return registry.levels.map((level) => {
    if (level.id === fixtureLevel.id) {
      const sample: FixturePayload = {
        items: [{ id: 'i1', text: 'one', traces: 'P1' }],
        decisions: [],
      };
      return {
        activityType: level.doer,
        adapter: fixtureDoerAdapter,
        sample,
      };
    }
    const id = contractIdOf(level.doer);
    const contract = getStructuredContract(id);
    const adapter = contract.reviewProtocol;
    if (adapter?.side !== 'doer') throw new Error(`${level.doer} declares no doer adapter`);
    return { activityType: level.doer, adapter, sample: readSample(id) };
  });
}

function reviewersOfRegistry(
  registry: LevelRegistry<Readonly<Record<string, AnyCheck>>>,
): Adapted<ReviewerProtocolAdapter<unknown, unknown>>[] {
  return registry.levels.flatMap((level) =>
    reviewersOf(level).map((activityType) => {
      if (level.id === fixtureLevel.id) {
        const sample: FixtureReviewPayload = {
          verdict: 'revise',
          comments: [{ id: 'c1', text: 'i1 traces nothing', target: 'item i1', blocking: true }],
        };
        return {
          activityType,
          adapter: fixtureReviewerAdapter,
          sample,
        };
      }
      const id = contractIdOf(activityType);
      const adapter = getStructuredContract(id).reviewProtocol;
      if (adapter?.side !== 'reviewer') throw new Error(`${activityType} declares no reviewer`);
      return { activityType, adapter, sample: readSample(id) };
    }),
  );
}

function readSample(contractId: string): unknown {
  // eslint-disable-next-line security/detect-object-injection -- a contract id from the activity registry, into a literal map
  const sample = SAMPLES[contractId];
  if (sample === undefined) throw new Error(`no sample payload for ${contractId}`);
  const contract = getStructuredContract(contractId);
  return (contract.storedSchema ?? contract.schema).parse(sample());
}

// Built lazily: the contracts are registered in each describe's `beforeAll`.
const doers = () => doersOf(FIXTURE_REGISTRY);
const reviewers = () => reviewersOfRegistry(FIXTURE_REGISTRY);

describe('Liskov: every registered adapter keeps its port’s promises', () => {
  beforeAll(() => {
    registerActivityContracts();
  });

  it('covers every registered level, the fixture level included', () => {
    expect(doers().map((doer) => doer.activityType)).toEqual([
      'solution_architect',
      'detailed_design',
      'release_planner',
      'developer',
      'fixture_doer',
    ]);
    expect(reviewers()).toHaveLength(15);
  });

  it('DoerAdapter: a doer side, its anchor kinds, its decisions, and nothing changed against itself', () => {
    for (const { activityType, adapter, sample } of doers()) {
      expect(adapter.side, activityType).toBe('doer');
      expect(adapter.anchorKinds.length, activityType).toBeGreaterThan(0);
      expect(Array.isArray(adapter.decisionsOf(sample)), activityType).toBe(true);
      expect(adapter.whatChanged(sample, sample), activityType).toEqual([]);
      expect(Array.isArray(adapter.claimsOf?.(sample) ?? []), activityType).toBe(true);
      // A context with no protocol in it gives no protocol context.
      expect(adapter.contextOf({}), activityType).toBeUndefined();
    }
  });

  it('RevisableDoer: its parts are unique, each has a value, and no edit leaves the payload as it was', () => {
    for (const { activityType, adapter, sample } of doers()) {
      if (adapter.partsOf === undefined) continue;
      const parts = adapter.partsOf(sample);
      expect(new Set(parts).size, activityType).toBe(parts.length);
      if (adapter.partValue !== undefined) {
        for (const part of parts) {
          expect(adapter.partValue(sample, part), `${activityType} ${part}`).not.toBeUndefined();
        }
      }
      if (adapter.apply !== undefined) {
        const applied = adapter.apply(sample, []);
        expect('payload' in applied, activityType).toBe(true);
      }
    }
  });

  it('ReviewerAdapter: a reviewer side, findings with ids and a blocking weight, attestations and questions', () => {
    for (const { activityType, adapter, sample } of reviewers()) {
      expect(adapter.side, activityType).toBe('reviewer');
      expect(adapter.anchorKinds.length, activityType).toBeGreaterThan(0);
      for (const finding of adapter.findingsOf(sample)) {
        expect(typeof finding.id, activityType).toBe('string');
        expect(typeof finding.blocking, activityType).toBe('boolean');
        expect(typeof finding.text, activityType).toBe('string');
      }
      for (const row of adapter.attestationsOf(sample)) {
        expect(['confirmed', 'disputed'], activityType).toContain(row.assessment);
      }
      expect(Array.isArray(adapter.questionsOf(sample)), activityType).toBe(true);
      expect(Array.isArray(adapter.closedRowsOf?.(sample) ?? []), activityType).toBe(true);
      expect(adapter.contextOf({}), activityType).toBeUndefined();
    }
  });
});

// ── a check's result reaches the reviewer ─────────────────────────────────────

describe('checks and their recorded result', () => {
  it('an advisory check never refuses; its result is recorded and shown to the reviewer', () => {
    const check = FIXTURE_REGISTRY.check('fixture.trace');
    const step = checkStep(
      check,
      (payload: FixturePayload) => payload,
      () => ({ parentIds: ['P1'] }),
    );
    const payload: FixturePayload = {
      items: [
        { id: 'i1', text: 'one', traces: 'P1' },
        { id: 'i2', text: 'two', traces: 'P9' },
      ],
    };
    expect(step.findings(payload, null)).toEqual([]);
    const result = step.result?.(payload, null);
    expect(result?.items).toEqual([
      { kind: 'part', id: 'i1', outcome: 'clear' },
      { kind: 'part', id: 'i2', outcome: 'flagged', codes: ['fixture_untraced'] },
    ]);
    const recorded = recordedChecksOf(
      result === undefined ? [] : [result],
      () => check,
      (finding) => (finding as { rule: string }).rule,
    );
    expect(recordedChecksIn({ checks: recorded })).toEqual(recorded);
    expect(renderRecordedChecks(recorded, [check])).toContain(
      '- `fixture.trace` (advisory): every item traces to an id its parent level has — found: fixture_untraced',
    );
    expect(renderRecordedChecks(recorded, [check])).toContain(
      '  - part `i2`: flagged (fixture_untraced)',
    );
    // The record keeps every item, the clear one included, and the typed findings
    // (plan-review-on-the-shared-doer-reviewer-base 4.1); the brief shows only what is not clear.
    expect(recorded[0]?.items).toEqual(result?.items);
    expect(recorded[0]?.findings).toEqual(result?.findings);
    expect(renderRecordedChecks(recorded, [check])).not.toContain('`i1`');
  });

  it('a blocking check refuses through its step; its passing result is recorded in full, clear', () => {
    const check = checkOf('architect.requirement-coverage');
    const step = checkStep(
      check,
      (payload: { satisfies: string[] }) => ({
        derivedRequirements: [],
        components: [{ satisfies: payload.satisfies }],
        notAddressed: [],
      }),
      () => ({ requirementIds: ['R1', 'R2'] }),
    );
    expect(step.findings({ satisfies: ['R1'] }, null)).toEqual([
      { rule: 'coverage_gap', ids: ['R2'] },
    ]);
    const passing = step.result?.({ satisfies: ['R1', 'R2'] }, null);
    expect(passing?.findings).toEqual([]);
    // Recorded all the same (plan-review-on-the-shared-doer-reviewer-base 4.1): "nothing recorded"
    // never stands in for "clear".
    const recorded = recordedChecksOf(
      passing === undefined ? [] : [passing],
      () => check,
      () => '',
    );
    expect(recorded).toEqual([
      {
        checkId: check.id,
        describe: check.describe,
        mode: 'blocking',
        codes: [],
        items: passing?.items ?? [],
        findings: [],
      },
    ]);
    // A clear result adds nothing to its reviewer's brief.
    expect(renderRecordedChecks(recorded, [check])).toBeNull();
  });

  it('a brief over a producer whose checks found nothing reads exactly as before; one with no saved result reads `not checked`', () => {
    const check = FIXTURE_REGISTRY.check('fixture.trace');
    const clear = {
      checkId: check.id,
      describe: check.describe,
      mode: check.mode,
      codes: [],
      items: [{ kind: 'part', id: 'i1', outcome: 'clear' }],
      findings: [],
    };
    expect(withProducerChecks(['## Roster'], { payload: {}, checks: [clear] }, [check])).toBe(
      '## Roster',
    );
    expect(withProducerChecks([null], null, [check])).toBeNull();
    const unsaved = withProducerChecks(['## Roster'], { payload: {} }, [check]) ?? '';
    expect(unsaved).toContain('## Checked at the submit');
    expect(unsaved).toContain(
      `- \`fixture.trace\` (advisory): ${check.describe} — not checked: the delivery saved no result for it`,
    );
  });

  it('reads a producer’s checks through the delivery reader: the same checks and brief in either layout', () => {
    const check = FIXTURE_REGISTRY.check('fixture.trace');
    const flagged = {
      checkId: check.id,
      describe: check.describe,
      mode: check.mode,
      codes: ['fixture_untraced'],
      items: [{ kind: 'part', id: 'i2', outcome: 'flagged', codes: ['fixture_untraced'] }],
      findings: [{ rule: 'fixture_untraced' }],
    };
    // An entry without the fields a saved check has: neither layout keeps it.
    const malformed = { checkId: 'fixture.other', codes: [] };
    const legacy = { shape: 'structured', payload: {}, checks: [flagged, malformed] };
    const moved = {
      shape: 'structured',
      summary: '',
      contractId: 'fixture@1',
      identity: { side: 'doer' },
      payload: {},
      checks: [flagged, malformed],
      delivered: { documents: [] },
    };
    expect(recordedChecksIn(legacy)).toEqual([flagged]);
    expect(recordedChecksIn(moved)).toEqual([flagged]);
    const brief = withProducerChecks(['## Roster'], legacy, [check]);
    expect(brief).toContain('  - part `i2`: flagged (fixture_untraced)');
    expect(withProducerChecks(['## Roster'], moved, [check])).toBe(brief);
    // A record whose `checks` is no list, and a value that is no record, carry none.
    expect(recordedChecksIn({ payload: {}, checks: 'none' })).toEqual([]);
    expect(recordedChecksIn(null)).toEqual([]);
  });

  it('locator-resolve answers per cited path: missing, past its end, and a symbol never read', () => {
    const result = checkOf('design.locator-resolve').run(
      [
        { path: 'src/a.ts', justification: 'x', line: 2 },
        { path: './src/gone.ts', justification: 'y' },
        { path: 'src/b.ts', justification: 'z', symbol: 'thing' },
      ],
      {
        listing: {
          entries: new Map([
            ['src', 'directory'],
            ['src/a.ts', 'file'],
            ['src/b.ts', 'file'],
          ]),
          unwalked: new Set(),
        },
        citedContents: new Map([['src/a.ts', 'one line']]),
      },
    );
    expect(result.findings.map((finding) => finding.rule)).toEqual(['citation_path_missing']);
    expect(result.items).toEqual([
      { kind: 'part', id: 'src/a.ts', outcome: 'clear' },
      { kind: 'part', id: 'src/gone.ts', outcome: 'flagged', codes: ['citation_path_missing'] },
      { kind: 'part', id: 'src/b.ts', outcome: 'not_checked' },
    ]);
  });
});
