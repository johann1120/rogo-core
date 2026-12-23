// The ledger's outcome labels (_plans/jev/jev-pilots-implementation.md 5.3, 5.5): the gate's own
// verdict on the round an item was asked at, read from the gate's trail whatever delivered it —
// a headless run, a hosted session, a person's own editor (a contract's result.json in each one's
// formatting, a verdict file, an abandoned marker). A passed round labels its rows `yes`; a
// rejection that repeats an item labels that item `no`; any other rejection, a no-verdict, an
// override or a pass on exhaustion labels nothing. And which events say to look.

//
// mvp-rework 07 (design split): the step after the design gate is the detailed design (4), no
// longer planning triage.
import { pino } from 'pino';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { configureDecide } from '../../../../src/change-requests/core/decide/decide.js';
import { NO_READS } from '../../../../src/change-requests/core/decide/gate-ledger/delivery.js';
import {
  ledgerPlan,
  startLedger,
} from '../../../../src/change-requests/core/decide/gate-ledger/ledger.js';
import {
  GateLedgerOutcomes,
  ledgerOutcomeAt,
} from '../../../../src/change-requests/core/decide/gate-ledger/outcomes.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import { FakeDecisionModel } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { FakeGateTrails } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeGateTrails.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  registerGateTrails,
  resetGateTrails,
} from '../../../../src/change-requests/core/decide/ports/GateTrails.port.js';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import type { WorkflowEventType } from '../../../../src/change-requests/core/domain/workflow.js';
import { gatePositionOf } from '../../../../src/change-requests/core/gate-history/gate.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  type IPhaseService,
  registerPhaseService,
  resetPhaseService,
} from '../../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../../src/models/core/ports/ModelUses.port.js';
import type { EventLogRow } from '../../../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { projectedReview } from '../../../_helpers/finding-history.js';
import { gateDefinitionFixture } from '../../../_helpers/gate-definition-fixture.js';
import {
  codeReview,
  DESIGN_GATE,
  DESIGN_OPENING,
  type DeliveryMode,
  design,
  designReview,
  developer,
  file,
  foldersOf,
  must,
  PHASE_GATE,
  PHASE_OPENING,
  PLAN_GATE,
  PLAN_OPENING,
  planReview,
  resultJson,
  type TrailFile,
} from '../../../_helpers/gate-trail.js';

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const CR = 'cr-7';
const PHASE = 'phase-row-1';
const logger = pino({ level: 'silent' });

let log: FakeDecisionLog;
let trails: FakeGateTrails;
let recordedDefinition: RecordedDefinition | null;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  const definition = await gateDefinitionFixture();
  recordedDefinition = { ...definition, hash: hashDefinitions(definition) };
  registerChangeRequestService({
    readDefinition: () => Promise.resolve(recordedDefinition),
  } as Partial<IChangeRequestService> as IChangeRequestService);
  log = new FakeDecisionLog();
  trails = new FakeGateTrails();
  const uses = new FakeModelUses([JEV]);
  await uses.set(
    'decide.gate_comment_addressed',
    { entryId: 'e-jev', fallbackEntryIds: [] },
    'test',
  );
  registerDecisionModel(new FakeDecisionModel());
  registerDecisionLog(log);
  registerModelUses(uses);
  registerGateTrails(trails);
  const phases: Partial<IPhaseService> = {
    findById: (id: string) =>
      Promise.resolve(id === PHASE ? ({ id, phaseNumber: 1 } as never) : null),
  };
  registerPhaseService(phases as IPhaseService);
  configureDecide({
    timeoutMs: 1000,
    maxInFlight: 8,
    act: [],
    captureContent: false,
    random: () => 0,
  });
});

afterEach(() => {
  resetChangeRequestService();
  resetDecisionModel();
  resetDecisionLog();
  resetModelUses();
  resetGateTrails();
  resetPhaseService();
});

let seq = 0;
function event(
  eventType: WorkflowEventType,
  eventData: Record<string, unknown>,
  phaseId: string | null = null,
): EventLogRow {
  seq += 1;
  const at = new Date(1_000_000 + seq * 1000);
  return {
    id: `row-${String(seq)}`,
    eventId: `ev-${String(seq)}`,
    eventType,
    changeRequestId: CR,
    correlationId: 'corr-1',
    occurredAt: at,
    entityType: 'change_request',
    entityId: phaseId ?? CR,
    eventData,
    createdAt: at,
  };
}

const C1 = {
  id: 'c1',
  sectionId: 'design#approach',
  comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
  kind: 'must_fix' as const,
};
const C2 = {
  id: 'c2',
  sectionId: 'design#components',
  comment: ['Which component owns the backoff clock?'],
  kind: 'question' as const,
};
const S1 = 'VERDICT: rejected\n\n- Name who may call the retry endpoint.\n';

// Round 1 of the design gate rejected by the lead reviewer and the security lens; round 2's
// revise turn delivered.
const DESIGN_ROUND_1: TrailFile[] = [
  file(
    DESIGN_OPENING,
    1,
    'result.json',
    resultJson(design(['Retry with backoff.'], 'Sender')),
    100,
  ),
  file(
    `${DESIGN_GATE}--design_review_l2`,
    1,
    'result.json',
    resultJson(designReview('revise', [C1, C2])),
    110,
  ),
  file(`${DESIGN_GATE}--design_review_security`, 1, 'result.md', S1, 111),
  file(
    `${DESIGN_GATE}--design_review_ops`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    112,
  ),
  file(
    `${DESIGN_GATE}--solution_architect`,
    2,
    'result.json',
    resultJson(design(['At most three.'], 'Sender')),
    120,
  ),
];

// Round 2's reviews as one delivery mode commits them.
function round2(
  mode: DeliveryMode,
  l2: Record<string, unknown>,
  security: string | Record<string, unknown> = designReview('approve'),
): TrailFile[] {
  return [
    file(`${DESIGN_GATE}--design_review_l2`, 2, 'result.json', resultJson(l2, mode), 130),
    typeof security === 'string'
      ? file(`${DESIGN_GATE}--design_review_security`, 2, 'result.md', security, 131)
      : file(
          `${DESIGN_GATE}--design_review_security`,
          2,
          'result.json',
          resultJson(security, mode),
          131,
        ),
    file(
      `${DESIGN_GATE}--design_review_ops`,
      2,
      'result.json',
      resultJson(designReview('approve'), mode),
      132,
    ),
  ];
}

// Round 2's ledger asked, as the reviewer's build asks it: one row per item of round 1.
async function askRound2(files: readonly TrailFile[]): Promise<void> {
  const position = must(
    gatePositionOf(`${DESIGN_GATE}--design_review_l2/cycle-2`, 'design_review_l2'),
  );
  const plan = must(ledgerPlan(position, foldersOf(files)));
  const run = startLedger({
    at: { changeRequestId: CR, phaseId: null },
    position,
    plan,
    reads: NO_READS,
    scope: {},
  });
  await run.results;
}

// Each row's `addressed` outcome label, by the start of its item's text.
function labels(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of log.rows.values()) {
    const label = [...log.labels.values()].find(
      (l) => l.decisionId === row.id && l.source === 'outcome' && l.questionId === 'addressed',
    );
    const text = (row.stateSummary.split(' — ')[1] ?? row.stateSummary).split(' (raised')[0] ?? '';
    out[text.replace(/^item_[0-9a-f]+: /, '')] = label === undefined ? null : label.value;
  }
  return out;
}

const outcomes = (): GateLedgerOutcomes => new GateLedgerOutcomes({ logger });

function renamedRound9(entry: TrailFile): TrailFile {
  return {
    ...entry,
    rel: entry.rel
      .replace('default-cr-2', 'recorded-design')
      .replace(DESIGN_GATE, 'recorded-review')
      .replace('/cycle-2/', '/cycle-9/'),
  };
}

describe('the outcome label, per delivery mode', () => {
  it('labels exact origins on a mixed rejection without splitting or pooling identical text', async () => {
    const reviewer = 'design_review_l2';
    const position = must(gatePositionOf(`${DESIGN_GATE}--${reviewer}/cycle-2`, reviewer));
    const folders = foldersOf([
      ...DESIGN_ROUND_1,
      ...round2('headless', designReview('revise', [C1])),
    ]);
    for (const folder of folders) {
      if (folder.stepId !== `${DESIGN_GATE}--${reviewer}`) continue;
      const record = projectedReview(
        reviewer,
        'solution_architect',
        folder.cycle === 1 ? 'r1' : 'r2',
        folder.cycle === 1 ? undefined : 'r1',
      );
      folder.files = folder.files.map((file) => ({ ...file, record }));
    }
    const plan = must(ledgerPlan(position, folders));
    expect(plan.items.filter((item) => item.originId).map((item) => item.key)).toEqual([
      'finding:r1:a',
      'finding:r1:b',
    ]);
    await startLedger({
      at: { changeRequestId: CR, phaseId: null },
      position,
      plan,
      reads: NO_READS,
      scope: {},
    }).results;
    trails.folders.set(CR, folders);
    expect(
      await outcomes().observe(event('cr.gate.max_cycles', { producer: 'solution_architect' })),
    ).toMatchObject({ round: 2, labelled: 2 });
    const decisions = [...log.rows.values()].map((row) => [
      row.subject.key,
      [...log.labels.values()].find((label) => label.decisionId === row.id)?.value,
    ]);
    expect(decisions).toContainEqual([expect.stringMatching(/finding:r1:a$/), true]);
    expect(decisions).toContainEqual([expect.stringMatching(/finding:r1:b$/), false]);
  });
  it('does not relabel a previous refusal when the next verdict is silent on it', async () => {
    const reviewer = 'design_review_l2';
    const position = must(gatePositionOf(`${DESIGN_GATE}--${reviewer}/cycle-3`, reviewer));
    const folders = foldersOf([
      ...DESIGN_ROUND_1,
      ...round2('headless', designReview('revise', [C1])),
      file(
        `${DESIGN_GATE}--solution_architect`,
        3,
        'result.json',
        resultJson(design(['New revision.'], 'Sender')),
        140,
      ),
      file(
        `${DESIGN_GATE}--${reviewer}`,
        3,
        'result.json',
        resultJson(designReview('approve')),
        150,
      ),
    ]);
    for (const folder of folders) {
      if (folder.stepId !== `${DESIGN_GATE}--${reviewer}` || folder.cycle > 2) continue;
      const record = projectedReview(
        reviewer,
        'solution_architect',
        folder.cycle === 1 ? 'r1' : 'r2',
        folder.cycle === 1 ? undefined : 'r1',
      );
      if (folder.cycle === 2) record.outputData.failedList = [];
      folder.files = folder.files.map((file) => ({ ...file, record }));
    }
    const plan = must(ledgerPlan(position, folders));
    expect(plan.items.some((item) => item.originId === 'finding:r1:b')).toBe(true);
    await startLedger({
      at: { changeRequestId: CR, phaseId: null },
      position,
      plan,
      reads: NO_READS,
      scope: {},
    }).results;
    trails.folders.set(CR, folders);
    expect(
      await outcomes().observe(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toMatchObject({ round: 3, verdict: 'approved' });
    const pending = must(
      [...log.rows.values()].find((row) => row.subject.key.endsWith('finding:r1:b')),
    );
    expect([...log.labels.values()].some((label) => label.decisionId === pending.id)).toBe(false);
  });
  it('labels a later frozen gate round through its recorded IDs, including granted rounds', async () => {
    const recorded = must(recordedDefinition);
    const opening = must(recorded.cr.steps.find((step) => step.id === 'default-cr-2'));
    const gate = must(recorded.cr.steps.find((step) => step.id === DESIGN_GATE));
    if (gate.kind !== 'gate_cycle') throw new Error('missing design gate');
    opening.id = 'recorded-design';
    gate.id = 'recorded-review';
    gate.config.maxCycles = 8;
    gate.config.l1MaxCycles = 4;
    recorded.hash = hashDefinitions({ cr: recorded.cr, phase: recorded.phase });
    const delivery = DESIGN_ROUND_1.map((entry) => renamedRound9(entry));
    const position = must(
      gatePositionOf('recorded-review--design_review_l2/cycle-9', 'design_review_l2', recorded),
    );
    await startLedger({
      at: { changeRequestId: CR, phaseId: null },
      position,
      plan: must(ledgerPlan(position, foldersOf(delivery))),
      reads: NO_READS,
      scope: {},
    }).results;
    trails.folders.set(
      CR,
      foldersOf([
        ...delivery,
        ...round2('headless', designReview('revise', [C2])).map((entry) => renamedRound9(entry)),
      ]),
    );
    expect(
      await outcomes().observe(
        event('cr.gate.max_cycles', {
          producer: 'solution_architect',
          validators: ['design_review_l2'],
        }),
      ),
    ).toMatchObject({ round: 9, verdict: 'rejected', labelled: 1 });
    expect(trails.reads.at(-1)?.gateStepId).toBe('recorded-review');
  });

  it.each([
    'missing',
    'corrupt',
  ])('does not label against current defaults with a %s recorded definition', async (kind) => {
    await askRound2(DESIGN_ROUND_1);
    trails.folders.set(
      CR,
      foldersOf([...DESIGN_ROUND_1, ...round2('headless', designReview('revise', [C2]))]),
    );
    if (kind === 'missing') recordedDefinition = null;
    else must(recordedDefinition).hash = 'wrong-hash';
    expect(
      await outcomes().observe(
        event('cr.gate.max_cycles', {
          producer: 'solution_architect',
          validators: ['design_review_l2'],
        }),
      ),
    ).toBeNull();
    expect(log.labels.size).toBe(0);
    expect(trails.reads).toEqual([]);
  });

  it("a person's verdict file repeating its list item labels that item no", async () => {
    await askRound2(DESIGN_ROUND_1);
    trails.folders.set(
      CR,
      foldersOf([...DESIGN_ROUND_1, ...round2('user_session', designReview('approve'), S1)]),
    );
    await outcomes().observe(
      event('cr.gate.cycle.iterated', {
        cycle: 2,
        accumulated: ['[cycle 2][design_review_security] - Name who may call the retry endpoint.'],
        decisions: ['approved', 'rejected', 'approved'],
      }),
    );
    expect(labels()).toEqual({
      'The retry has no bound. Name the bound and where it is enforced.': null,
      'Which component owns the backoff clock?': null,
      'Name who may call the retry endpoint.': false,
    });
  });

  it('a rejection that repeats nothing, and an abandoned review, label nothing', async () => {
    await askRound2(DESIGN_ROUND_1);
    const fresh = designReview('revise', [
      {
        id: 'c9',
        sectionId: 'design#risks',
        comment: ['Name the failure mode.'],
        kind: 'must_fix',
      },
    ]);
    trails.folders.set(CR, foldersOf([...DESIGN_ROUND_1, ...round2('headless', fresh)]));
    expect(
      await outcomes().observe(
        event('cr.gate.cycle.iterated', {
          cycle: 2,
          accumulated: ['[cycle 2][design_review_l2] x'],
        }),
      ),
    ).toEqual({ round: 2, verdict: 'rejected', labelled: 0, unlabelled: 0 });

    const abandoned = file(
      `${DESIGN_GATE}--design_review_l2`,
      2,
      'abandoned.md',
      '---\nstatus: abandoned\nat: 2026-10-09T00:00:00Z\nby: ada\n---\n',
      130,
    );
    trails.folders.set(CR, foldersOf([...DESIGN_ROUND_1, abandoned]));
    expect(
      await outcomes().observe(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toBeNull();
    expect(log.labels.size).toBe(0);
  });

  it('an exhausted last round labels its repeats no; the override that follows labels nothing yes', async () => {
    const round3Delivery = file(
      `${DESIGN_GATE}--solution_architect`,
      3,
      'result.json',
      resultJson(design(['Three, enforced by the sender.'], 'Sender')),
      140,
    );
    const round2Files = [...DESIGN_ROUND_1, ...round2('headless', designReview('revise', [C2]))];
    await askRound2(DESIGN_ROUND_1);
    // Round 3's ledger: the items of rounds 1 and 2, against round 3's delivery.
    const position = must(
      gatePositionOf(`${DESIGN_GATE}--design_review_l2/cycle-3`, 'design_review_l2'),
    );
    const plan3 = must(ledgerPlan(position, foldersOf([...round2Files, round3Delivery])));
    await startLedger({
      at: { changeRequestId: CR, phaseId: null },
      position,
      plan: plan3,
      reads: NO_READS,
      scope: {},
    }).results;
    const round3 = file(
      `${DESIGN_GATE}--design_review_l2`,
      3,
      'result.json',
      resultJson(designReview('revise', [C2])),
      150,
    );
    trails.folders.set(CR, foldersOf([...round2Files, round3Delivery, round3]));

    const exhausted = await outcomes().observe(
      event('cr.gate.max_cycles', {
        producer: 'solution_architect',
        validators: ['design_review_l2'],
      }),
    );
    expect(exhausted).toEqual({ round: 3, verdict: 'rejected', labelled: 1, unlabelled: 0 });
    // The override moves the run on: the last round still rejected, so nothing is labelled yes.
    expect(
      await outcomes().observe(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toBeNull();
    expect([...log.labels.values()].map((l) => l.value)).toEqual([false]);
  });

  it('a box with no route wrote no rows: the labels find none, nothing throws', async () => {
    trails.folders.set(
      CR,
      foldersOf([...DESIGN_ROUND_1, ...round2('headless', designReview('approve'))]),
    );
    expect(
      await outcomes().observe(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toEqual({ round: 2, verdict: 'approved', labelled: 0, unlabelled: 3 });
  });

  it('a trail that cannot be read only logs', async () => {
    trails.beforeRead = () => Promise.reject(new Error('worktree gone'));
    expect(
      await outcomes().observe(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toBeNull();
  });
});

describe('the phase gate and the plan gate', () => {
  it('the phase gate passes when its next step starts in its phase; an L3 rejection the refuter emptied passes', async () => {
    const files: TrailFile[] = [
      file(
        PHASE_OPENING,
        1,
        'result.json',
        resultJson(developer(['Bounded it.'], [['src/retry.ts', false]])),
        100,
      ),
      file(
        `${PHASE_GATE}--local_verification`,
        1,
        'result.md',
        'RESULT: failed\n\n$ npm run test (exit 1)\nFAIL retry\n',
        105,
      ),
      file(
        `${PHASE_GATE}--developer`,
        2,
        'result.json',
        resultJson(developer(['Fixed it.'], [['src/retry.ts', false]])),
        120,
      ),
    ];
    const position = must(
      gatePositionOf(`${PHASE_GATE}--code_review_l3/cycle-2`, 'code_review_l3'),
    );
    const plan = must(ledgerPlan(position, foldersOf(files)));
    expect(plan.items.map((i) => i.text)).toEqual(['$ npm run test (exit 1) FAIL retry']);
    await startLedger({
      at: { changeRequestId: CR, phaseId: PHASE },
      position,
      plan,
      reads: NO_READS,
      scope: {},
    }).results;

    trails.folders.set(
      CR,
      foldersOf([
        ...files,
        file(`${PHASE_GATE}--local_verification`, 2, 'result.md', 'RESULT: passed\n', 130),
        file(
          `${PHASE_GATE}--code_review_l3`,
          2,
          'result.json',
          resultJson(
            codeReview('revise', [
              { id: 'f1', file: 'src/retry.ts', line: 3, finding: ['Rename n.'] },
            ]),
          ),
          140,
        ),
        file(
          `${PHASE_GATE}--refutation`,
          2,
          'result.json',
          resultJson({ verdicts: [{ findingId: 'f1', outcome: 'refuted' }] }),
          150,
        ),
      ]),
    );
    const summary = await outcomes().observe(
      event('cr.activity.started', { activityType: 'remote_ci', phaseId: PHASE }, PHASE),
    );
    expect(summary).toEqual({ round: 2, verdict: 'approved', labelled: 1, unlabelled: 0 });
    expect(trails.reads.at(-1)).toMatchObject({
      changeRequestId: CR,
      gateStepId: PHASE_GATE,
    });
  });

  it('the plan gate passes when the first phase starts', async () => {
    const files: TrailFile[] = [
      file(PLAN_OPENING, 1, 'result.json', '{"phases":[]}', 100),
      file(
        `${PLAN_GATE}--plan_review_l2`,
        1,
        'result.json',
        resultJson(
          planReview('revise', [{ id: 'p1', phaseId: 'P1', comment: ['Split phase one.'] }]),
        ),
        110,
      ),
      file(`${PLAN_GATE}--release_planner`, 2, 'result.json', '{"phases":[1,2]}', 120),
    ];
    const position = must(gatePositionOf(`${PLAN_GATE}--plan_review_l2/cycle-2`, 'plan_review_l2'));
    await startLedger({
      at: { changeRequestId: CR, phaseId: null },
      position,
      plan: must(ledgerPlan(position, foldersOf(files))),
      reads: NO_READS,
      scope: {},
    }).results;
    trails.folders.set(
      CR,
      foldersOf([
        ...files,
        file(
          `${PLAN_GATE}--plan_review_l2`,
          2,
          'result.json',
          resultJson(planReview('approve')),
          130,
        ),
      ]),
    );
    expect(await outcomes().observe(event('cr.phase.started', { phaseId: PHASE }, PHASE))).toEqual({
      round: 2,
      verdict: 'approved',
      labelled: 1,
      unlabelled: 0,
    });
  });
});

describe('which events say to look', () => {
  it('a round rejected names its gate by the rejecting validators, at its level', () => {
    expect(
      ledgerOutcomeAt(
        event('cr.gate.cycle.iterated', { cycle: 2, accumulated: ['[cycle 2][plan_review_l2] x'] }),
      ),
    ).toMatchObject({ kind: 'cr', gate: { stepIndex: 8 }, round: 2, verdict: 'rejected' });
    expect(
      ledgerOutcomeAt(
        event('cr.gate.cycle.iterated', {
          cycle: 1,
          accumulated: ['[cycle 1][design_review_ops] x'],
        }),
      ),
    ).toMatchObject({ kind: 'cr', gate: { stepIndex: 3 }, round: 1 });
    // The phase table has one gate that cycles.
    expect(
      ledgerOutcomeAt(event('cr.gate.cycle.iterated', { cycle: 2, accumulated: [] }, PHASE)),
    ).toMatchObject({ kind: 'phase', phaseId: PHASE, gate: { stepIndex: 2 } });
    expect(
      ledgerOutcomeAt(event('cr.gate.cycle.iterated', { cycle: 2, accumulated: [] })),
    ).toBeNull();
    expect(ledgerOutcomeAt(event('cr.gate.cycle.iterated', { cycle: 'x' }))).toBeNull();
  });

  it('an exhausted gate by its producer; the step after a gate; nothing else', () => {
    expect(
      ledgerOutcomeAt(event('cr.gate.max_cycles', { producer: 'release_planner' })),
    ).toMatchObject({ gate: { stepIndex: 8 }, round: 'last', verdict: 'rejected' });
    // `developer` produces the final review (CR step 10) and the phase's code review (phase step
    // 2): the level the event was logged at tells them apart.
    expect(ledgerOutcomeAt(event('cr.gate.max_cycles', { producer: 'developer' }))).toMatchObject({
      kind: 'cr',
      gate: { stepIndex: 10 },
      round: 'last',
      verdict: 'rejected',
    });
    expect(
      ledgerOutcomeAt(event('cr.gate.max_cycles', { producer: 'developer' }, PHASE)),
    ).toMatchObject({ kind: 'phase', gate: { stepIndex: 2 }, round: 'last', verdict: 'rejected' });
    expect(
      ledgerOutcomeAt(
        event('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
      ),
    ).toMatchObject({ gate: { stepIndex: 3 }, verdict: 'approved' });
    // A gate's own runs, and a step with no gate before it, are no pass.
    expect(
      ledgerOutcomeAt(
        event('cr.activity.started', { activityType: 'design_review_l2', phaseId: null }),
      ),
    ).toBeNull();
    // The test determination is the step after the detailed design's gate (5) — its pass; the
    // planner follows a step that is no gate.
    expect(
      ledgerOutcomeAt(
        event('cr.activity.started', { activityType: 'test_determination', phaseId: null }),
      ),
    ).toMatchObject({ gate: { stepIndex: 5 }, verdict: 'approved' });
    expect(
      ledgerOutcomeAt(
        event('cr.activity.started', { activityType: 'release_planner', phaseId: null }),
      ),
    ).toBeNull();
    expect(
      ledgerOutcomeAt(
        event('cr.activity.started', { activityType: 'phase_committer', phaseId: PHASE }, PHASE),
      ),
    ).toBeNull();
    expect(ledgerOutcomeAt(event('cr.blocked', {}))).toBeNull();
  });
});
