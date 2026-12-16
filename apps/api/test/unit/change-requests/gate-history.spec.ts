// The gate history's pure core (_plans/gate-cycle-history.md, Phase 1): where
// a run sits in its gate, which step folders belong to THIS gate run, and how
// the rounds read. The fixtures are step folders as the executor commits them.

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import {
  buildGateTrail,
  type GatePosition,
  gatePositionOf,
  maxCyclesFor,
  renderGateHistory,
  type StepFolder,
} from '../../../src/change-requests/core/gate-history/index.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { withGateSettings } from '../../../src/change-requests/core/pipeline/gate-settings.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';

// The default project shares one module registry per worker: a file before this one may leave a
// stand-in contract registered for an activity type, which `contractFor` would read first.
beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});

const PHASE_GATE = 'phase-1--default-phase-2';
const OPENING_DEV = 'phase-1--default-phase-1--developer';
const DESIGN_GATE = 'default-cr-3';
const DOCS = '_rogo/change-requests/CR-1-readme';

function position(stepKey: string, activityType: string): GatePosition {
  const p = gatePositionOf(stepKey, activityType);
  if (p === null) throw new Error(`no gate position for ${stepKey}`);
  return p;
}

function json(stepId: string, cycle: number, at: number, payload: unknown): StepFolder {
  return {
    stepId,
    cycle,
    files: [{ name: 'result.json', content: JSON.stringify(payload), committedAt: at }],
  };
}

function md(stepId: string, cycle: number, at: number, name: string, content: string): StepFolder {
  return { stepId, cycle, files: [{ name, content, committedAt: at }] };
}

function dev(summary: string, files: string[]) {
  return {
    summary: [summary],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: ['changed'],
    })),
  };
}

interface FindingSpec {
  id: string;
  file: string;
  line: number;
  severity: 'blocking' | 'major' | 'minor' | 'nit';
  finding: string[];
}

function review(verdict: 'approve' | 'revise', findings: FindingSpec[]) {
  return {
    verdict,
    findings: findings.map((f) => ({
      ...f,
      quote: 'quoted line of code',
      category: 'correctness',
      verification: 'static_confirmed',
    })),
    summary: [`${verdict} — see findings`],
  };
}

const PASSED = 'RESULT: passed\n\nverification passed\n';
const FAILED = 'RESULT: failed\n\n$ npm test (exit 1)\nError: README lint\n';

// Prod CR-1: the developer dropped `package.json` from its REPORT, never from
// the worktree, and every later round was rejected for it.
function cr1Trail(): StepFolder[] {
  return [
    json(
      OPENING_DEV,
      1,
      100,
      dev('Added the README line. Also made npm test pass.', [
        'README.md',
        'package.json',
        `${DOCS}/documents-profile.json`,
        `${DOCS}/plan.yaml`,
      ]),
    ),
    json(
      `${PHASE_GATE}--code_review_l2`,
      1,
      110,
      review('revise', [
        {
          id: 'f1',
          file: 'biome.json',
          line: 19,
          severity: 'blocking',
          finding: ['Check is red on Rogo JSON. Exclude _rogo.', 'Second fact.'],
        },
        {
          id: 'f2',
          file: 'package.json',
          line: 33,
          severity: 'major',
          finding: ['Out of scope; drop the hunk.'],
        },
      ]),
    ),
    md(`${PHASE_GATE}--local_verification`, 1, 111, 'result.md', FAILED),
    json(
      `${PHASE_GATE}--developer`,
      2,
      120,
      dev('README line plus !_rogo in biome.json.', ['README.md', 'biome.json']),
    ),
    json(
      `${PHASE_GATE}--code_review_l2`,
      2,
      130,
      review('revise', [
        {
          id: 'f1',
          file: 'package.json',
          line: 33,
          severity: 'major',
          finding: ['The package.json hunk is still there.', 'Revert it entirely.'],
        },
      ]),
    ),
    md(`${PHASE_GATE}--local_verification`, 2, 131, 'result.md', PASSED),
  ];
}

function comment(kind: string, text: string) {
  return { id: 'c1', doc: 'design/design.md', sectionId: 'design#approach', comment: [text], kind };
}

function verdict(v: string, comments: unknown[]) {
  return { verdict: v, revisionId: 1, comments };
}

describe('gatePositionOf', () => {
  it('uses the supplied frozen review, final-review and L1 allowances', () => {
    const settings = {
      'review-and-ship.maxCycles': 8,
      'review-and-ship.finalReviewMaxCycles': 7,
      'review-and-ship.l1MaxCycles': 4,
    };
    const definition = {
      cr: withGateSettings(buildDefaultDefinition('cr'), settings),
      phase: withGateSettings(buildDefaultDefinition('phase'), settings),
    };
    const design = gatePositionOf(
      `${DESIGN_GATE}--design_review_l1/cycle-2`,
      'design_review_l1',
      definition,
    );
    if (design === null) throw new Error('missing frozen design gate');
    expect(design.l1MaxCycles).toBe(4);
    expect(design.maxCycles).toBe(8);
    const finalRow = definition.cr.steps.find(
      (step) => step.kind === 'gate_cycle' && step.config.cycleBudget === 'final_review',
    );
    if (finalRow?.kind !== 'gate_cycle') throw new Error('missing frozen final gate');
    const final = gatePositionOf(`${finalRow.id}--cr_reviewer/cycle-2`, 'cr_reviewer', definition);
    if (final === null) throw new Error('missing final gate position');
    expect(final.maxCycles).toBe(7);
    expect(
      gatePositionOf(`${DESIGN_GATE}--design_review_l1/cycle-2`, 'design_review_l1', null),
    ).toBeNull();
  });

  it('uses recorded gate and opening identities even when current code has different IDs', () => {
    const definition = {
      cr: buildDefaultDefinition('cr'),
      phase: buildDefaultDefinition('phase'),
    };
    const opening = definition.cr.steps.find((step) => step.id === 'default-cr-2');
    const gate = definition.cr.steps.find((step) => step.id === DESIGN_GATE);
    if (opening === undefined || gate?.kind !== 'gate_cycle') throw new Error('missing design');
    opening.id = 'recorded-design';
    gate.id = 'recorded-review';
    gate.config.maxCycles = 1;
    expect(
      gatePositionOf('recorded-review--design_review_l1/cycle-1', 'design_review_l1', definition),
    ).toMatchObject({ openingStepId: 'recorded-design--solution_architect', maxCycles: 1 });
    gate.config.maxCycles = 8;
    expect(
      gatePositionOf('recorded-review--design_review_l1/cycle-2', 'design_review_l1', definition),
    ).toMatchObject({ openingStepId: 'recorded-design--solution_architect', maxCycles: 8 });
    expect(
      gatePositionOf('recorded-review--design_review_l1/cycle-2', 'design_review_l1'),
    ).toBeNull();
  });

  it('reads the phase gate, the round and the opening delivery out of the step key', () => {
    const p = position(`${PHASE_GATE}--developer/cycle-3`, 'developer');
    expect(p).toMatchObject({
      role: 'producer',
      cycle: 3,
      gateStepId: PHASE_GATE,
      producer: 'developer',
      openingStepId: OPENING_DEV,
      maxCycles: 5,
    });
    expect(p.validators).toEqual([
      'code_review_l1',
      'local_verification',
      'code_review_l2',
      'code_review_l3',
    ]);
  });

  it('knows a design concern reviewer and the design step that opened the gate', () => {
    const p = position(`${DESIGN_GATE}--design_review_security/cycle-2`, 'design_review_security');
    expect(p).toMatchObject({
      role: 'reviewer',
      openingStepId: 'default-cr-2--solution_architect',
      discountable: true,
    });
  });

  it('is null outside a cycling gate', () => {
    expect(
      gatePositionOf('default-cr-2--solution_architect/cycle-1', 'solution_architect'),
    ).toBeNull();
    expect(gatePositionOf('default-cr-8--cr_reviewer/cycle-1', 'cr_reviewer')).toBeNull();
    expect(gatePositionOf(`${PHASE_GATE}--refutation/cycle-1`, 'refutation')).toBeNull();
    expect(gatePositionOf('some-record-id/cycle-1', 'developer')).toBeNull();
  });

  it('states the budget only when the run can know it', () => {
    const design = position(`${DESIGN_GATE}--solution_architect/cycle-2`, 'solution_architect');
    expect(maxCyclesFor(design, {})).toBeNull();
    expect(maxCyclesFor(design, { assuranceLevel: 1 })).toBeNull();
    expect(maxCyclesFor(design, { assuranceLevel: 2 })).toBeNull();
    const phase = position(`${PHASE_GATE}--developer/cycle-2`, 'developer');
    expect(maxCyclesFor(phase, {})).toBeNull();
    expect(
      maxCyclesFor(phase, {
        gateBudget: {
          physicalCycle: 2,
          reviewRounds: 1,
          roundAllowance: 8,
          baseRoundAllowance: 5,
          checkFailures: 3,
          checkAllowance: 5,
        },
      }),
    ).toBe(8);
  });
});

describe('buildGateTrail + renderGateHistory', () => {
  it('renders CR-1 for the round-3 developer: every earlier round, the newest pointing at the comments', () => {
    const p = position(`${PHASE_GATE}--developer/cycle-3`, 'developer');
    const trail = buildGateTrail(p, cr1Trail());
    expect(trail.rounds.map((r) => r.cycle)).toEqual([1, 2]);

    const text = renderGateHistory({
      position: p,
      maxCycles: 3,
      trail,
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: true,
      now: null,
    });
    expect(text).toContain('## Gate history — attempt 3');
    expect(text).toContain('### Cycle 1\ndeveloper: Added the README line.');
    expect(text).toContain('Reported: README.md, package.json, 2 pipeline records');
    expect(text).toContain(
      'code_review_l2: REVISE\n  - [blocking] biome.json:19 — Check is red on Rogo JSON.',
    );
    expect(text).toContain('local_verification: fail\n  $ npm test (exit 1)');
    expect(text).toContain(
      '### Cycle 2 (latest — the Review Comments below are the ask, verbatim)',
    );
    // Digested, not repeated: the verbatim text is under Review Comments.
    expect(text).toContain('- [major] package.json:33 — The package.json hunk is still there.');
    expect(text).not.toContain('Revert it entirely.');
    expect(text).toContain('local_verification: pass');
  });

  it('gives a reviewer the newest round in full — every fact, as the reviewer wrote it', () => {
    const p = position(`${PHASE_GATE}--code_review_l2/cycle-3`, 'code_review_l2');
    const text = renderGateHistory({
      position: p,
      maxCycles: 3,
      trail: buildGateTrail(p, cr1Trail()),
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: false,
      now: null,
    });
    expect(text).toContain('### Cycle 2 (latest)\n');
    expect(text).toContain(
      '  - [major] package.json:33 (correctness, static_confirmed)\n    The package.json hunk is still there.\n    Revert it entirely.',
    );
  });

  it('shows nothing of the round in flight, and nothing at all in cycle 1', () => {
    const p2 = position(`${PHASE_GATE}--code_review_l2/cycle-2`, 'code_review_l2');
    expect(buildGateTrail(p2, cr1Trail()).rounds.map((r) => r.cycle)).toEqual([1]);
    const p1 = position(`${PHASE_GATE}--code_review_l2/cycle-1`, 'code_review_l2');
    const trail = buildGateTrail(p1, cr1Trail());
    expect(trail.rounds).toEqual([]);
    expect(
      renderGateHistory({
        position: p1,
        maxCycles: 3,
        trail,
        crDocsDirRel: DOCS,
        reviewCommentsCarryNewest: false,
        now: null,
      }),
    ).toBeNull();
  });

  it('keeps four parallel design reviewers of one round, in the gate order', () => {
    const p = position(`${DESIGN_GATE}--solution_architect/cycle-2`, 'solution_architect');
    const folders = [
      json('default-cr-2--solution_architect', 1, 100, nullDesignPayload('minimal', ['R1'])),
      json(`${DESIGN_GATE}--design_review_cost`, 1, 110, verdict('approve', [])),
      json(
        `${DESIGN_GATE}--design_review_l2`,
        1,
        110,
        verdict('revise', [comment('must_fix', 'Name the retry bound.')]),
      ),
      json(
        `${DESIGN_GATE}--design_review_ops`,
        1,
        111,
        verdict('approve', [comment('suggestion', 'Consider a dashboard.')]),
      ),
      json(
        `${DESIGN_GATE}--design_review_security`,
        1,
        112,
        verdict('revise', [comment('question', 'Who can call this?')]),
      ),
    ];
    const trail = buildGateTrail(p, folders);
    expect(trail.rounds[0]?.reviewers.map((r) => r.activityType)).toEqual([
      'design_review_l2',
      'design_review_security',
      'design_review_ops',
      'design_review_cost',
    ]);
    const text = renderGateHistory({
      position: p,
      maxCycles: null,
      trail,
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: true,
      now: null,
    });
    expect(text).toContain('## Gate history — attempt 2\n');
    expect(text).toMatch(/solution_architect: .+\n {2}Components: /);
    expect(text).toContain(
      'design_review_l2: REVISE\n  - [must_fix] design#approach — Name the retry bound.',
    );
    expect(text).toContain(
      'design_review_security: REVISE\n  - [question] design#approach — Who can call this?',
    );
    // A suggestion is not an ask in a digest.
    expect(text).toContain('design_review_ops: APPROVE\n');
    expect(text).not.toContain('Consider a dashboard.');
  });

  it('drops a folder a redo of the opening step left behind', () => {
    const p = position(`${PHASE_GATE}--developer/cycle-2`, 'developer');
    const folders = [
      // The first run, escalated to L3, then the developer step was redone.
      json(
        `${PHASE_GATE}--code_review_l3`,
        1,
        20,
        review('revise', [
          { id: 'f1', file: 'a.ts', line: 1, severity: 'major', finding: ['Old finding.'] },
        ]),
      ),
      json(OPENING_DEV, 1, 100, dev('Redone.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l2`,
        1,
        110,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: ['New finding.'] },
        ]),
      ),
    ];
    const round = buildGateTrail(p, folders).rounds[0];
    expect(round?.reviewers.map((r) => r.activityType)).toEqual(['code_review_l2']);
  });

  it('drops what a blocked run left in a later cycle once resume re-runs the gate', () => {
    const p = position(`${PHASE_GATE}--developer/cycle-3`, 'developer');
    const folders = [
      json(OPENING_DEV, 1, 100, dev('Opened.', ['README.md'])),
      // First run: cycle 2 escalated to L3 and blocked on a no-verdict.
      json(
        `${PHASE_GATE}--code_review_l3`,
        2,
        140,
        review('revise', [
          { id: 'f1', file: 'a.ts', line: 1, severity: 'major', finding: ['Stale.'] },
        ]),
      ),
      // Resume re-ran the gate from cycle 1.
      json(
        `${PHASE_GATE}--code_review_l2`,
        1,
        200,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: ['Fresh one.'] },
        ]),
      ),
      md(`${PHASE_GATE}--local_verification`, 1, 200, 'result.md', PASSED),
      json(`${PHASE_GATE}--developer`, 2, 210, dev('Revised.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l2`,
        2,
        220,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 2, severity: 'major', finding: ['Fresh two.'] },
        ]),
      ),
      // Its folder holds the first run's end marker AND this run's report.
      {
        stepId: `${PHASE_GATE}--local_verification`,
        cycle: 2,
        files: [
          {
            name: 'failed.md',
            content: 'STATUS: failed\nAT: x\nBY: system\n\nno verdict\n',
            committedAt: 140,
          },
          { name: 'result.md', content: PASSED, committedAt: 221 },
        ],
      },
    ];
    const rounds = buildGateTrail(p, folders).rounds;
    expect(rounds[1]?.reviewers.map((r) => r.activityType)).toEqual([
      'local_verification',
      'code_review_l2',
    ]);
    expect(rounds[1]?.reviewers[0]?.result.kind).toBe('md');
  });

  it('follows an escalation: the reviewer set changes between rounds', () => {
    const p = position(`${PHASE_GATE}--developer/cycle-3`, 'developer');
    const folders = [
      json(OPENING_DEV, 1, 100, dev('Opened.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l1`,
        1,
        110,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: ['L1 finding.'] },
        ]),
      ),
      json(`${PHASE_GATE}--developer`, 2, 120, dev('Revised.', ['README.md', 'src/door.ts'])),
      json(
        `${PHASE_GATE}--code_review_l3`,
        2,
        130,
        review('revise', [
          {
            id: 'f1',
            file: 'src/door.ts',
            line: 3,
            severity: 'blocking',
            finding: ['L3 finding.'],
          },
        ]),
      ),
    ];
    const rounds = buildGateTrail(p, folders).rounds;
    expect(rounds.map((r) => r.reviewers.map((v) => v.activityType))).toEqual([
      ['code_review_l1'],
      ['code_review_l3'],
    ]);
  });

  it('marks a finding the L3 refuter killed, and does not count it as an ask', () => {
    const p = position(`${PHASE_GATE}--code_review_l3/cycle-2`, 'code_review_l3');
    const folders = [
      json(OPENING_DEV, 1, 100, dev('Opened.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l3`,
        1,
        110,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: ['Killed claim.'] },
          { id: 'f2', file: 'README.md', line: 2, severity: 'major', finding: ['Real claim.'] },
        ]),
      ),
      json(`${PHASE_GATE}--refutation`, 1, 115, {
        verdicts: [
          {
            findingId: 'f1',
            outcome: 'refuted',
            reason: ['The code does not do that.'],
            file: 'README.md',
            line: 1,
          },
          { findingId: 'f2', outcome: 'survives', reason: ['Could not kill it.'] },
        ],
      }),
    ];
    const text = renderGateHistory({
      position: p,
      maxCycles: 3,
      trail: buildGateTrail(p, folders),
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: false,
      now: null,
    });
    expect(text).toContain('- [major] README.md:1 (correctness, static_confirmed) (refuted)');
    expect(text).toContain('refutation: refuted f1 — not asks');
  });

  it('shows a round whose producer failed, never drops it', () => {
    const p = position(`${PHASE_GATE}--code_review_l2/cycle-3`, 'code_review_l2');
    const folders = [
      ...cr1Trail().filter((f) => !(f.stepId === `${PHASE_GATE}--developer` && f.cycle === 2)),
      md(
        `${PHASE_GATE}--developer`,
        2,
        120,
        'failed.md',
        'STATUS: failed\nAT: x\nBY: system\n\nturn cap reached\n',
      ),
    ];
    const text = renderGateHistory({
      position: p,
      maxCycles: 3,
      trail: buildGateTrail(p, folders),
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: false,
      now: null,
    });
    expect(text).toContain('### Cycle 2 (latest)\ndeveloper: failed — turn cap reached');
  });

  it('caps the section oldest first and never cuts the newest round', () => {
    const p = position(`${PHASE_GATE}--code_review_l2/cycle-3`, 'code_review_l2');
    const long = 'x'.repeat(1900);
    const folders = [
      json(OPENING_DEV, 1, 100, dev('Opened.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l2`,
        1,
        110,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: [`Old. ${long}`] },
        ]),
      ),
      json(`${PHASE_GATE}--developer`, 2, 120, dev('Revised.', ['README.md'])),
      json(
        `${PHASE_GATE}--code_review_l2`,
        2,
        130,
        review('revise', [
          { id: 'f1', file: 'README.md', line: 1, severity: 'major', finding: [`Newest. ${long}`] },
          { id: 'f2', file: 'README.md', line: 2, severity: 'major', finding: [long] },
          { id: 'f3', file: 'README.md', line: 3, severity: 'major', finding: [long] },
        ]),
      ),
    ];
    const text = renderGateHistory({
      position: p,
      maxCycles: 3,
      trail: buildGateTrail(p, folders),
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: false,
      now: null,
      cap: 3000,
    });
    expect(text).toContain(`Newest. ${long}`);
    expect(text).toContain('### Cycle 1\n(left out for length — see the step folders)');
    expect(text).not.toContain('Old.');
  });
});
