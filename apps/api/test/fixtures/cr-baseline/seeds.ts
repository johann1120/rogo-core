// The seeded change requests of the CR baseline (_plans/one-cr-store.md, Phase 1.1), one per
// shape the store must keep: asks and answers, a redo, a step-in, two runs, a multi-phase plan,
// parallel deliveries and a recovered (restarted) generation. Each is written the way its rows
// land today — the CR through the gateway, its records, run history, asks, step-ins, redos,
// tickets and events into their fakes, its state through the projection port (one projection
// event per write) and its steps' deliveries through `deliverStepFiles` into the worktree.
// Fixed ids (`uid`) and minutes (`at`); `README.md` beside this file lists what each one is.

import { stringify as yamlOf } from 'yaml';
import { crPlanFileRel } from '../../../src/change-requests/core/deliverables/index.js';
import { clearFor } from '../../../src/change-requests/core/state/clear.js';
import {
  ANN,
  addAsk,
  addEvent,
  addRecord,
  addRedo,
  addRound,
  addRun,
  addStepIn,
  addTicket,
  at,
  type BaselineWorld,
  deliver,
  inputAt,
  next,
  parkAt,
  produced,
  project,
  type RoundInput,
  renderDocument,
  reported,
  reserveRestart,
  reviewed,
  type SeededCr,
  type SeedRecord,
  startCr,
  stateOf,
  uid,
} from './world.js';

export interface Scenario {
  // The goldens' folder: `cr-baseline/<name>/`.
  name: string;
  scenario: number;
  seed(world: BaselineWorld): Promise<SeededCr>;
}

// ── shared steps ────────────────────────────────────────────────────────────

const SA = 'solution_design@1';
const DD = 'detailed_design@1';
const DR = 'design_review@1';
const DDR = 'detailed_design_review@1';

function triage(s: number, run: string, round: string, start: number): SeedRecord {
  return {
    id: uid(s, 301),
    activityType: 'design_triage',
    stepKey: 'default-cr-1--design_triage/cycle-1',
    cycle: 1,
    status: 'success',
    start,
    end: start + 2,
    output: produced('design_triage@1', 'Standard depth.', { depth: 'standard' }),
    runId: run,
    roundId: round,
    session: { id: uid(s, 901), tokensInput: 1200, tokensOutput: 300, apiCostUsd: 0.02 },
  };
}

function round(
  s: number,
  n: number,
  input: Omit<RoundInput, 'id' | 'kind' | 'number' | 'openedBy'> &
    Partial<Pick<RoundInput, 'kind' | 'number' | 'openedBy'>>,
): RoundInput {
  return { id: uid(s, n), kind: 'activity', number: 1, openedBy: 'first', ...input };
}

// The design steps' rounds of one run, opened at `minute`.
function designRounds(world: BaselineWorld, s: number, runId: string, minute: number) {
  return {
    triage: addRound(
      world,
      round(s, 201, { runId, stepKey: 'default-cr-1', stepIndex: 1, openedAt: minute }),
    ),
    architect: addRound(
      world,
      round(s, 202, { runId, stepKey: 'default-cr-2', stepIndex: 2, openedAt: minute }),
    ),
    designGate: addRound(
      world,
      round(s, 203, {
        runId,
        stepKey: 'default-cr-3',
        stepIndex: 3,
        kind: 'gate_cycle',
        gateCycle: 1,
        openedAt: minute,
      }),
    ),
  };
}

// The architect's first attempt in `run`, at `minute`: it asked one question (record 308, ask 401,
// ticket 501), which the person answered five minutes later and its re-run read a minute after.
function answeredAsk(
  world: BaselineWorld,
  cr: SeededCr,
  run: string,
  roundId: string,
  minute: number,
  question: string,
): void {
  const s = cr.scenario;
  const asking = addRecord(world, cr, {
    id: uid(s, 308),
    activityType: 'solution_architect',
    stepKey: 'default-cr-2--solution_architect/cycle-1',
    cycle: 1,
    status: 'asked',
    start: minute,
    end: minute + 4,
    runId: run,
    roundId,
  });
  addTicket(world, cr, {
    id: uid(s, 501),
    activityType: 'solution_architect',
    activityRecordId: asking.id,
    kind: 'ask',
    stepKey: 'default-cr-2--solution_architect/cycle-1',
    minute: minute + 4,
    status: 'resolved',
    outcome: 'answered',
    resolvedAt: minute + 5,
  });
  addAsk(world, cr, {
    id: uid(s, 401),
    activityType: 'solution_architect',
    stepKey: 'default-cr-2--solution_architect/cycle-1',
    activityRecordId: asking.id,
    ticketId: uid(s, 501),
    minute: minute + 4,
    question: { id: 'q1', question, options: ['The first', 'The second'] },
    answered: { optionId: 'o1', minute: minute + 5, delivered: minute + 6 },
  });
}

// ── 1. asks and answers ─────────────────────────────────────────────────────

const asks: Scenario = {
  name: 'asks',
  scenario: 1,
  async seed(world) {
    const s = 1;
    const cr = await startCr(world, s, {
      title: 'Asks and answers',
      requirements: 'Record payments against invoices.',
      startedAt: 5,
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    const triageRow = addRecord(world, cr, triage(s, run, rounds.triage, 10));
    const askingSa = addRecord(world, cr, {
      id: uid(s, 302),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'asked',
      start: 12,
      end: 20,
      runId: run,
      roundId: rounds.architect,
      session: { id: uid(s, 902), tokensInput: 9000, tokensOutput: 1500, apiCostUsd: 0.21 },
    });
    addTicket(world, cr, {
      id: uid(s, 501),
      activityType: 'solution_architect',
      activityRecordId: askingSa.id,
      kind: 'ask',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      minute: 20,
    });
    addAsk(world, cr, {
      id: uid(s, 401),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      activityRecordId: askingSa.id,
      ticketId: uid(s, 501),
      minute: 20,
      question: {
        id: 'q1',
        question: 'Partial payments: one ledger row each?',
        options: ['Yes', 'No'],
      },
    });
    // Seq 1: the architect asked; the step waits on the ask.
    const asked = stateOf(world, cr, { status: 'blocked' });
    asked.park = parkAt(asked, {
      id: uid(s, 801),
      kind: 'ask_wait',
      cause: { kind: 'person', code: 'ask' },
      reasonRef: { kind: 'ask', id: uid(s, 401) },
      since: at(20).toISOString(),
      allowedInputs: ['ask_answer', 'redo'],
      sourceRef: { kind: 'ask', id: uid(s, 401) },
    });
    asked.rounds = { 'default-cr-1': 1, 'default-cr-2': 1 };
    asked.run = 1;
    await project(asked, 'asked the person');
    // The answer: its ticket resolved, the ask answered and delivered to the re-run.
    const answered = world.h.store.interactiveTickets.get(uid(s, 501));
    if (answered !== undefined)
      world.h.store.interactiveTickets.set(answered.id, {
        ...answered,
        status: 'resolved',
        outcome: 'answered',
        resolvedAt: at(35),
        resolvedByUserId: ANN,
      });
    addAsk(world, cr, {
      id: uid(s, 401),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      activityRecordId: askingSa.id,
      ticketId: uid(s, 501),
      minute: 20,
      question: {
        id: 'q1',
        question: 'Partial payments: one ledger row each?',
        options: ['Yes', 'No'],
      },
      answered: { optionId: 'o1', minute: 35, delivered: 40 },
    });
    // Seq 2: the answer accepted as an input against the ask's park.
    const withAnswer = next(asked, (draft) => {
      draft.inputs = [
        inputAt(draft, {
          id: uid(s, 811),
          kind: 'ask_answer',
          askId: uid(s, 401),
          source: { kind: 'ask', id: uid(s, 401) },
        }),
      ];
    });
    await project(withAnswer, 'ask answered');
    const sa = addRecord(world, cr, {
      id: uid(s, 303),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'success',
      start: 40,
      end: 55,
      output: produced(SA, 'An append-only ledger.', { summary: 'An append-only ledger.' }),
      runId: run,
      roundId: rounds.architect,
      session: { id: uid(s, 903), tokensInput: 21_000, tokensOutput: 4200, apiCostUsd: 0.62 },
    });
    const review = addRecord(world, cr, {
      id: uid(s, 304),
      activityType: 'design_review_l1',
      stepKey: 'default-cr-3--design_review_l1/cycle-1',
      cycle: 1,
      status: 'success',
      start: 56,
      end: 60,
      output: reviewed(DR, 'approved', 'The ledger answers the requirement.'),
      runId: run,
      roundId: rounds.designGate,
    });
    const ddRound = addRound(
      world,
      round(s, 204, { runId: run, stepKey: 'default-cr-4', stepIndex: 4, openedAt: 61 }),
    );
    const askingDd = addRecord(world, cr, {
      id: uid(s, 305),
      activityType: 'detailed_design',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      cycle: 1,
      status: 'asked',
      start: 61,
      end: 70,
      runId: run,
      roundId: ddRound,
    });
    addTicket(world, cr, {
      id: uid(s, 502),
      activityType: 'detailed_design',
      activityRecordId: askingDd.id,
      kind: 'ask',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      minute: 70,
    });
    addAsk(world, cr, {
      id: uid(s, 402),
      activityType: 'detailed_design',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      activityRecordId: askingDd.id,
      ticketId: uid(s, 502),
      minute: 70,
      question: {
        id: 'q1',
        question: 'Refunds: a negative row or a reversal?',
        options: ['Negative row', 'Reversal'],
      },
    });
    // Seq 3: the detailed design asked in its turn; the design steps behind it are done.
    const second = stateOf(world, cr, { status: 'blocked' });
    second.seq = 3;
    second.park = parkAt(second, {
      id: uid(s, 802),
      kind: 'ask_wait',
      cause: { kind: 'person', code: 'ask' },
      reasonRef: { kind: 'ask', id: uid(s, 402) },
      since: at(70).toISOString(),
      allowedInputs: ['ask_answer', 'redo'],
      sourceRef: { kind: 'ask', id: uid(s, 402) },
    });
    second.rounds = { 'default-cr-1': 1, 'default-cr-2': 1, 'default-cr-3': 1, 'default-cr-4': 1 };
    second.run = 1;
    await project(second, 'asked the person');
    for (const row of [triageRow, sa, review]) await deliver(cr, row);
    return cr;
  },
};

// ── 2. a redo ───────────────────────────────────────────────────────────────

const redo: Scenario = {
  name: 'redo',
  scenario: 2,
  async seed(world) {
    const s = 2;
    const cr = await startCr(world, s, {
      title: 'A redo of the design',
      requirements: 'Export invoices as CSV.',
      startedAt: 5,
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    // The architect's first attempt asked, and the person answered before the re-run.
    answeredAsk(world, cr, run, rounds.architect, 12, 'Which delimiter: comma or semicolon?');
    const rows = [
      addRecord(world, cr, triage(s, run, rounds.triage, 10)),
      addRecord(world, cr, {
        id: uid(s, 302),
        activityType: 'solution_architect',
        stepKey: 'default-cr-2--solution_architect/cycle-1',
        cycle: 1,
        status: 'success',
        start: 18,
        end: 30,
        output: produced(SA, 'A CSV writer.', { summary: 'A CSV writer.' }),
        runId: run,
        roundId: rounds.architect,
        session: { id: uid(s, 902), tokensInput: 18_000, tokensOutput: 3000, apiCostUsd: 0.5 },
      }),
      addRecord(world, cr, {
        id: uid(s, 303),
        activityType: 'design_review_l1',
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 30,
        end: 35,
        output: reviewed(DR, 'rejected', 'The export has no encoding.'),
        runId: run,
        roundId: rounds.designGate,
      }),
    ];
    const sendBack = addRound(
      world,
      round(s, 205, {
        runId: run,
        stepKey: 'default-cr-3',
        stepIndex: 3,
        kind: 'gate_cycle',
        number: 2,
        openedBy: 'send_back',
        gateCycle: 2,
        openedAt: 35,
      }),
    );
    rows.push(
      addRecord(world, cr, {
        id: uid(s, 304),
        activityType: 'solution_architect',
        stepKey: 'default-cr-3--solution_architect/cycle-2',
        cycle: 2,
        status: 'success',
        start: 35,
        end: 50,
        output: produced(SA, 'A CSV writer, UTF-8.', { summary: 'A CSV writer, UTF-8.' }),
        runId: run,
        roundId: sendBack,
      }),
      addRecord(world, cr, {
        id: uid(s, 305),
        activityType: 'design_review_l1',
        stepKey: 'default-cr-3--design_review_l1/cycle-2',
        cycle: 2,
        status: 'success',
        start: 50,
        end: 55,
        output: reviewed(DR, 'approved', 'Encoding named.'),
        runId: run,
        roundId: sendBack,
      }),
    );
    const ddRound = addRound(
      world,
      round(s, 206, { runId: run, stepKey: 'default-cr-4', stepIndex: 4, openedAt: 55 }),
    );
    rows.push(
      addRecord(world, cr, {
        id: uid(s, 306),
        activityType: 'detailed_design',
        stepKey: 'default-cr-4--detailed_design/cycle-1',
        cycle: 1,
        status: 'success',
        start: 55,
        end: 80,
        output: produced(DD, 'Writer and its tests.', { summary: 'Writer and its tests.' }),
        runId: run,
        roundId: ddRound,
      }),
    );
    const before = stateOf(world, cr, { status: 'design' });
    before.rounds = { 'default-cr-1': 1, 'default-cr-2': 1, 'default-cr-3': 2, 'default-cr-4': 1 };
    before.run = 1;
    await project(before, 'detailed design delivered');
    for (const row of rows) await deliver(cr, row);
    // The person redoes the solution design with an instruction; the workflow applies it.
    const request = addRedo(world, cr, {
      id: uid(s, 601),
      number: 1,
      stepIndex: 2,
      stepKey: 'default-cr-2--',
      label: 'Solution design',
      minute: 85,
      appliedAt: 86,
      instructions: 'Stream the rows; never hold the file in memory.',
    });
    const redoRound = addRound(
      world,
      round(s, 207, {
        runId: run,
        stepKey: 'default-cr-2',
        stepIndex: 2,
        number: 2,
        openedBy: 'redo',
        redoRequestId: request.id,
        openedAt: 86,
      }),
    );
    addRecord(world, cr, {
      id: uid(s, 307),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'in_progress',
      start: 86,
      runId: run,
      roundId: redoRound,
    });
    const cleared = clearFor(
      { ...structuredClone(before), seq: before.seq + 1 },
      {
        kind: 'redo',
        targetStepKey: 'cr/default-cr-2',
      },
    ).state;
    const step = cleared.steps['cr/default-cr-2'];
    if (step === undefined) throw new Error('no architect step');
    step.status = 'running';
    step.cycle = 1;
    cleared.position = {
      ...cleared.position,
      crStepKey: 'cr/default-cr-2',
      crStepIndex: 2,
      activityType: 'solution_architect',
      cycle: 1,
      gateAt: null,
    };
    cleared.rounds = { ...before.rounds, 'default-cr-2': 2 };
    cleared.roundRedos = { 'default-cr-2': { requestId: request.id, generation: 0 } };
    await project(cleared, `redo ${String(request.number)} applied`);
    return cr;
  },
};

// ── 3. a step-in ────────────────────────────────────────────────────────────

const stepIn: Scenario = {
  name: 'step-in',
  scenario: 3,
  async seed(world) {
    const s = 3;
    const cr = await startCr(world, s, {
      title: 'A person steps in',
      requirements: 'Remind customers of overdue invoices.',
      startedAt: 5,
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    const triageRow = addRecord(world, cr, triage(s, run, rounds.triage, 10));
    const running = stateOf(world, cr, { status: 'design' });
    running.rounds = { 'default-cr-1': 1 };
    running.run = 1;
    await project(running, 'triaged');
    await deliver(cr, triageRow);
    const sa = addRecord(world, cr, {
      id: uid(s, 302),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'stepped_in',
      start: 12,
      end: 25,
      runId: run,
      roundId: rounds.architect,
      session: { id: uid(s, 902), tokensInput: 6000, tokensOutput: 900, apiCostUsd: 0.14 },
    });
    addStepIn(world, {
      id: uid(s, 701),
      changeRequestId: cr.id,
      activityRecordId: sa.id,
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      phaseId: null,
      mode: 'steer',
      requestedBy: ANN,
      conversationId: `headless-run:${sa.id}`,
      outcome: 'stopped',
      anchor: {
        key: `step:${sa.id}`,
        providerSessionId: 'provider-sa-1',
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        cwd: cr.worktreePath,
        agentId: null,
        seat: {
          changeRequestId: cr.id,
          stepId: 'default-cr-2',
          phaseId: null,
          cycle: 1,
          activityType: 'solution_architect',
          member: null,
        },
      },
      requestedAt: at(24),
      stoppedAt: at(25),
      endedAt: null,
      stopWaitMs: 60_000,
      carryOnMessage: null,
      carriedOnBy: null,
      carriedOnAt: null,
      carryOnRecordId: null,
      carryOnResumed: null,
    });
    const stepped = stateOf(world, cr, {
      status: 'stepped_in',
      stepIn: { id: uid(s, 701), by: ANN, since: at(25), conversationId: `headless-run:${sa.id}` },
      updatedAt: at(25),
    });
    stepped.seq = 2;
    stepped.rounds = { 'default-cr-1': 1, 'default-cr-2': 1 };
    stepped.run = 1;
    await project(stepped, 'stepped in');
    return cr;
  },
};

// ── 4. two runs ─────────────────────────────────────────────────────────────

const twoRuns: Scenario = {
  name: 'two-runs',
  scenario: 4,
  async seed(world) {
    const s = 4;
    const cr = await startCr(world, s, {
      title: 'Two runs',
      requirements: 'Show the balance on the invoice page.',
      startedAt: 5,
    });
    const first = uid(s, 100);
    addRun(world, cr, {
      id: first,
      number: 1,
      reason: 'start',
      redoRequestId: null,
      startedAt: 5,
      endedAt: 40,
    });
    const r1 = designRounds(world, s, first, 10);
    addRecord(world, cr, triage(s, first, r1.triage, 10));
    // Run 1's architect asked and was answered; its re-run then failed.
    answeredAsk(world, cr, first, r1.architect, 12, 'Show the balance before or after tax?');
    addRecord(world, cr, {
      id: uid(s, 302),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'failed',
      start: 18,
      end: 30,
      errorMessage: 'The model ended without calling submit_solution_design.',
      runId: first,
      roundId: r1.architect,
      session: { id: uid(s, 902), tokensInput: 40_000, tokensOutput: 2000, apiCostUsd: 0.9 },
    });
    addEvent(world, cr, {
      id: uid(s, 1001),
      type: 'cr.state.changed',
      minute: 30,
      data: { fromStatus: 'design', toStatus: 'failed', reason: 'solution_architect failed' },
    });
    const failed = stateOf(world, cr, { status: 'failed', completedAt: at(30) });
    failed.rounds = { 'default-cr-1': 1, 'default-cr-2': 1 };
    failed.run = 1;
    await project(failed, 'solution_architect failed');
    addEvent(world, cr, {
      id: uid(s, 1002),
      type: 'cr.workflow.failed',
      minute: 30,
      data: { reason: 'solution_architect failed' },
    });
    // Started over from its first step: the redo request the restart files, the run it opens.
    const request = addRedo(world, cr, {
      id: uid(s, 601),
      number: 1,
      stepIndex: 1,
      stepKey: 'default-cr-1--',
      label: 'Design triage',
      minute: 39,
      appliedAt: 40,
      instructions: null,
    });
    const reserved = await reserveRestart(cr, 'cr/default-cr-1');
    const second = uid(s, 110);
    addRun(world, cr, {
      id: second,
      number: 2,
      reason: 'restart',
      redoRequestId: request.id,
      startedAt: 40,
    });
    const r2 = {
      triage: addRound(
        world,
        round(s, 211, { runId: second, stepKey: 'default-cr-1', stepIndex: 1, openedAt: 41 }),
      ),
      architect: addRound(
        world,
        round(s, 212, { runId: second, stepKey: 'default-cr-2', stepIndex: 2, openedAt: 41 }),
      ),
      designGate: addRound(
        world,
        round(s, 213, {
          runId: second,
          stepKey: 'default-cr-3',
          stepIndex: 3,
          kind: 'gate_cycle',
          gateCycle: 1,
          openedAt: 41,
        }),
      ),
      detail: addRound(
        world,
        round(s, 214, { runId: second, stepKey: 'default-cr-4', stepIndex: 4, openedAt: 41 }),
      ),
      detailGate: addRound(
        world,
        round(s, 215, {
          runId: second,
          stepKey: 'default-cr-5',
          stepIndex: 5,
          kind: 'gate_cycle',
          gateCycle: 1,
          openedAt: 41,
        }),
      ),
      closer: addRound(
        world,
        round(s, 216, { runId: second, stepKey: 'default-cr-13', stepIndex: 13, openedAt: 41 }),
      ),
    };
    const rows = [
      addRecord(world, cr, {
        ...triage(s, second, r2.triage, 41),
        id: uid(s, 311),
        session: { id: uid(s, 911), tokensInput: 1100, tokensOutput: 280, apiCostUsd: 0.02 },
      }),
      addRecord(world, cr, {
        id: uid(s, 312),
        activityType: 'solution_architect',
        stepKey: 'default-cr-2--solution_architect/cycle-1',
        cycle: 1,
        status: 'success',
        start: 43,
        end: 60,
        output: produced(SA, 'Balance read from the ledger.', {
          summary: 'Balance read from the ledger.',
        }),
        runId: second,
        roundId: r2.architect,
        session: { id: uid(s, 912), tokensInput: 30_000, tokensOutput: 5000, apiCostUsd: 0.8 },
      }),
      addRecord(world, cr, {
        id: uid(s, 313),
        activityType: 'design_review_l1',
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 60,
        end: 64,
        output: reviewed(DR, 'approved', 'Reads the ledger, writes nothing.'),
        runId: second,
        roundId: r2.designGate,
      }),
      addRecord(world, cr, {
        id: uid(s, 314),
        activityType: 'detailed_design',
        stepKey: 'default-cr-4--detailed_design/cycle-1',
        cycle: 1,
        status: 'success',
        start: 64,
        end: 90,
        output: produced(DD, 'One query and a view.', { summary: 'One query and a view.' }),
        runId: second,
        roundId: r2.detail,
        session: { id: uid(s, 914), tokensInput: 25_000, tokensOutput: 6000, apiCostUsd: 0.7 },
      }),
      addRecord(world, cr, {
        id: uid(s, 315),
        activityType: 'detailed_design_review_l1',
        stepKey: 'default-cr-5--detailed_design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 90,
        end: 95,
        output: reviewed(DDR, 'approved', 'Buildable.'),
        runId: second,
        roundId: r2.detailGate,
      }),
      addRecord(world, cr, {
        id: uid(s, 316),
        activityType: 'cr_closer',
        stepKey: 'default-cr-13--cr_closer/cycle-1',
        cycle: 1,
        status: 'success',
        start: 200,
        end: 205,
        output: reported('Merged.', {
          merged: true,
          integrated: true,
          prUrl: 'https://github.com/johann1120/sample/pull/4',
          mergeSha: 'merge'.padEnd(40, '4'),
        }),
        runId: second,
        roundId: r2.closer,
        deliveredSha: 'merge'.padEnd(40, '4'),
      }),
    ];
    addEvent(world, cr, {
      id: uid(s, 1003),
      type: 'cr.state.changed',
      minute: 205,
      data: { fromStatus: 'final_review', toStatus: 'completed', reason: 'merged' },
    });
    const done = stateOf(world, cr, {
      status: 'completed',
      completedAt: at(205),
      prUrl: 'https://github.com/johann1120/sample/pull/4',
      generation: reserved.generation,
    });
    done.seq = 1;
    done.run = 2;
    done.rounds = {
      'default-cr-1': 1,
      'default-cr-2': 1,
      'default-cr-3': 1,
      'default-cr-4': 1,
      'default-cr-5': 1,
      'default-cr-13': 1,
    };
    done.executionEpoch = reserved.executionEpoch;
    done.definitionHash = reserved.definitionHash;
    await project(done, 'merged');
    addEvent(world, cr, { id: uid(s, 1004), type: 'cr.workflow.completed', minute: 205, data: {} });
    for (const row of rows) await deliver(cr, row);
    return cr;
  },
};

// ── 5. a multi-phase plan ───────────────────────────────────────────────────

const PLAN = {
  version: 1,
  cr: 'CR-5',
  summary: 'Two phases: the ledger, then its report.',
  status: 'in_progress',
  phases: [
    {
      id: 'P1',
      title: 'The ledger',
      status: 'completed',
      satisfies: ['R1'],
      files: ['src/ledger.ts'],
      beyondCode: [],
      steps: [
        {
          id: 'P1.S1',
          title: 'Append-only rows',
          does: ['Write the ledger table and its writer.'],
          files: ['src/ledger.ts'],
          doneMeans: ['A payment writes one row.'],
          after: [],
          status: 'done',
        },
      ],
    },
    {
      id: 'P2',
      title: 'The report',
      status: 'in_progress',
      satisfies: ['R2'],
      files: ['src/report.ts'],
      beyondCode: [],
      steps: [
        {
          id: 'P2.S1',
          title: 'Monthly totals',
          does: ['Sum the ledger per month.'],
          files: ['src/report.ts'],
          doneMeans: ['The report lists each month.'],
          after: ['P1.S1'],
          status: 'in_progress',
        },
      ],
    },
  ],
};

const multiPhase: Scenario = {
  name: 'multi-phase',
  scenario: 5,
  async seed(world) {
    const s = 5;
    const cr = await startCr(world, s, {
      title: 'A two-phase plan',
      requirements: 'A ledger and a monthly report.',
      startedAt: 5,
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    const r = (n: number, stepKey: string, stepIndex: number, extra: Partial<RoundInput> = {}) =>
      addRound(world, round(s, n, { runId: run, stepKey, stepIndex, openedAt: 10, ...extra }));
    const detail = r(204, 'default-cr-4', 4);
    const detailGate = r(205, 'default-cr-5', 5, { kind: 'gate_cycle', gateCycle: 1 });
    const testDecision = r(209, 'default-cr-6', 6);
    const planner = r(206, 'default-cr-7', 7);
    const planGate = r(207, 'default-cr-8', 8, { kind: 'gate_cycle', gateCycle: 1 });
    const implementation = r(208, 'default-cr-9', 9, { kind: 'child_workflow' });
    const p1 = uid(s, 801);
    const p2 = uid(s, 802);
    const phase1 = r(220, 'phase-1', 0, {
      kind: 'phase',
      parentRoundId: implementation,
      phaseId: p1,
      phaseNumber: 1,
    });
    const phase2 = r(240, 'phase-2', 1, {
      kind: 'phase',
      parentRoundId: implementation,
      phaseId: p2,
      phaseNumber: 2,
    });
    const inPhase = (
      n: number,
      parent: string,
      phaseId: string,
      phaseNumber: number,
      stepKey: string,
      stepIndex: number,
      kind: RoundInput['kind'] = 'activity',
    ) =>
      r(n, stepKey, stepIndex, {
        kind,
        parentRoundId: parent,
        phaseId,
        phaseNumber,
        ...(kind === 'gate_cycle' ? { gateCycle: 1 } : {}),
      });
    const p1Rounds = {
      planner: inPhase(221, phase1, p1, 1, 'default-phase-0', 0),
      developer: inPhase(222, phase1, p1, 1, 'default-phase-1', 1),
      gate: inPhase(223, phase1, p1, 1, 'default-phase-2', 2, 'gate_cycle'),
      ci: inPhase(224, phase1, p1, 1, 'default-phase-3', 3),
      committer: inPhase(225, phase1, p1, 1, 'default-phase-4', 4),
      closer: inPhase(226, phase1, p1, 1, 'default-phase-5', 5),
    };
    const p2Rounds = {
      planner: inPhase(241, phase2, p2, 2, 'default-phase-0', 0),
      developer: inPhase(242, phase2, p2, 2, 'default-phase-1', 1),
    };
    world.h.store.implementationPhases.set(p1, {
      id: p1,
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'The ledger',
      status: 'completed',
      description: 'Append-only rows.',
      commitSha: 'phase1'.padEnd(40, '1'),
    });
    world.h.store.implementationPhases.set(p2, {
      id: p2,
      changeRequestId: cr.id,
      phaseNumber: 2,
      phaseName: 'The report',
      status: 'in_progress',
      description: 'Monthly totals.',
      commitSha: null,
    });
    world.h.store.phaseChanges.set(p1, {
      phaseId: p1,
      parentSha: 'head51'.padEnd(40, '0'),
      sha: 'phase1'.padEnd(40, '1'),
      files: [
        { path: 'src/ledger.ts', op: 'A', additions: 40, deletions: 0, pipeline: false },
        { path: 'src/ledger.spec.ts', op: 'A', additions: 30, deletions: 0, pipeline: false },
      ],
      diff: '+export function append() {}\n',
      truncated: false,
      createdAt: at(116),
    });
    const design: SeedRecord[] = [
      triage(s, run, rounds.triage, 10),
      {
        id: uid(s, 302),
        activityType: 'solution_architect',
        stepKey: 'default-cr-2--solution_architect/cycle-1',
        cycle: 1,
        status: 'success',
        start: 12,
        end: 25,
        output: produced(SA, 'Ledger and report.', { summary: 'Ledger and report.' }),
        runId: run,
        roundId: rounds.architect,
      },
      {
        id: uid(s, 303),
        activityType: 'design_review_l1',
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 25,
        end: 28,
        output: reviewed(DR, 'approved', 'Two parts, cleanly split.'),
        runId: run,
        roundId: rounds.designGate,
      },
      {
        id: uid(s, 304),
        activityType: 'detailed_design',
        stepKey: 'default-cr-4--detailed_design/cycle-1',
        cycle: 1,
        status: 'success',
        start: 28,
        end: 45,
        output: produced(DD, 'Table, writer, report.', { summary: 'Table, writer, report.' }),
        runId: run,
        roundId: detail,
      },
      {
        id: uid(s, 305),
        activityType: 'detailed_design_review_l1',
        stepKey: 'default-cr-5--detailed_design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 45,
        end: 47,
        output: reviewed(DDR, 'approved', 'Buildable.'),
        runId: run,
        roundId: detailGate,
      },
      {
        id: uid(s, 308),
        activityType: 'test_determination',
        stepKey: 'default-cr-6--test_determination/cycle-1',
        cycle: 1,
        status: 'success',
        start: 47,
        end: 48,
        output: produced('test_determination@1', 'Two tests.', { summary: 'Two tests.' }),
        runId: run,
        roundId: testDecision,
      },
      {
        id: uid(s, 306),
        activityType: 'release_planner',
        stepKey: 'default-cr-7--release_planner/cycle-1',
        cycle: 1,
        status: 'success',
        start: 48,
        end: 60,
        output: produced('release_plan@1', 'Two phases.', { summary: 'Two phases.' }),
        runId: run,
        roundId: planner,
        session: { id: uid(s, 906), tokensInput: 15_000, tokensOutput: 3500, apiCostUsd: 0.4 },
      },
      {
        id: uid(s, 307),
        activityType: 'plan_review_l1',
        stepKey: 'default-cr-8--plan_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 60,
        end: 63,
        output: reviewed('plan_review@1', 'approved', 'Phases in order.'),
        runId: run,
        roundId: planGate,
      },
    ];
    const phase1Rows: SeedRecord[] = [
      {
        id: uid(s, 321),
        activityType: 'phase_planner',
        stepKey: 'phase-1--default-phase-0--phase_planner/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 64,
        end: 65,
        output: reported('Phase 1 planned.'),
        runId: run,
        roundId: p1Rounds.planner,
      },
      {
        id: uid(s, 322),
        activityType: 'developer',
        stepKey: 'phase-1--default-phase-1--developer/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 65,
        end: 100,
        output: produced('developer@1', 'Ledger written.', { summary: 'Ledger written.' }),
        runId: run,
        roundId: p1Rounds.developer,
        session: { id: uid(s, 922), tokensInput: 60_000, tokensOutput: 12_000, apiCostUsd: 1.6 },
        headAtStart: 'head51'.padEnd(40, '0'),
        deliveredSha: 'dev51'.padEnd(40, '0'),
      },
      {
        id: uid(s, 323),
        activityType: 'code_review_l1',
        stepKey: 'phase-1--default-phase-2--code_review_l1/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 100,
        end: 105,
        output: reviewed('code_review@1', 'approved', 'Tests cover the writer.'),
        runId: run,
        roundId: p1Rounds.gate,
      },
      {
        id: uid(s, 324),
        activityType: 'local_verification',
        stepKey: 'phase-1--default-phase-2--local_verification/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 100,
        end: 108,
        output: reported('Verification passed.', {
          decision: 'approved',
          comments: 'All checks passed.',
        }),
        runId: run,
        roundId: p1Rounds.gate,
      },
      {
        id: uid(s, 325),
        activityType: 'remote_ci',
        stepKey: 'phase-1--default-phase-3--remote_ci/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 108,
        end: 115,
        output: reported('CI passed.'),
        runId: run,
        roundId: p1Rounds.ci,
      },
      {
        id: uid(s, 326),
        activityType: 'phase_committer',
        stepKey: 'phase-1--default-phase-4--phase_committer/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 115,
        end: 116,
        output: reported('Committed.', { commitSha: 'phase1'.padEnd(40, '1') }),
        runId: run,
        roundId: p1Rounds.committer,
      },
      {
        id: uid(s, 327),
        activityType: 'phase_closer',
        stepKey: 'phase-1--default-phase-5--phase_closer/cycle-1',
        cycle: 1,
        phaseId: p1,
        status: 'success',
        start: 116,
        end: 117,
        output: reported('Phase 1 closed.'),
        runId: run,
        roundId: p1Rounds.closer,
      },
    ];
    const phase2Rows: SeedRecord[] = [
      {
        id: uid(s, 341),
        activityType: 'phase_planner',
        stepKey: 'phase-2--default-phase-0--phase_planner/cycle-1',
        cycle: 1,
        phaseId: p2,
        status: 'success',
        start: 118,
        end: 119,
        output: reported('Phase 2 planned.'),
        runId: run,
        roundId: p2Rounds.planner,
      },
      {
        id: uid(s, 342),
        activityType: 'developer',
        stepKey: 'phase-2--default-phase-1--developer/cycle-1',
        cycle: 1,
        phaseId: p2,
        status: 'in_progress',
        start: 119,
        runId: run,
        roundId: p2Rounds.developer,
        headAtStart: 'phase1'.padEnd(40, '1'),
      },
    ];
    const written = [...design, ...phase1Rows, ...phase2Rows].map((row) =>
      addRecord(world, cr, row),
    );
    const state = stateOf(world, cr, {
      status: 'implementation',
      phases: [
        {
          id: p1,
          number: 1,
          name: 'The ledger',
          description: 'Append-only rows.',
          status: 'completed',
        },
        {
          id: p2,
          number: 2,
          name: 'The report',
          description: 'Monthly totals.',
          status: 'in_progress',
        },
      ],
    });
    state.run = 1;
    state.rounds = {
      'default-cr-1': 1,
      'default-cr-2': 1,
      'default-cr-3': 1,
      'default-cr-4': 1,
      'default-cr-5': 1,
      'default-cr-6': 1,
      'default-cr-7': 1,
      'default-cr-8': 1,
      'default-cr-9': 1,
      'default-cr-9/phase-1': 1,
      'default-cr-9/phase-1/default-phase-0': 1,
      'default-cr-9/phase-1/default-phase-1': 1,
      'default-cr-9/phase-1/default-phase-2': 1,
      'default-cr-9/phase-1/default-phase-3': 1,
      'default-cr-9/phase-1/default-phase-4': 1,
      'default-cr-9/phase-1/default-phase-5': 1,
      'default-cr-9/phase-2': 1,
      'default-cr-9/phase-2/default-phase-0': 1,
      'default-cr-9/phase-2/default-phase-1': 1,
    };
    state.definitionHash = cr.definition.hash;
    await project(state, 'phase 2 started');
    const plannerRow = written.find((row) => row.activityType === 'release_planner');
    if (plannerRow === undefined) throw new Error('no planner');
    const planPath = crPlanFileRel(cr.number, cr.slug);
    await renderDocument(
      cr,
      plannerRow.id,
      planPath,
      yamlOf({ ...PLAN, cr: `CR-${String(cr.number)}` }),
    );
    for (const row of written) {
      if (row.status !== 'success') continue;
      await deliver(cr, row, row.id === plannerRow.id ? [planPath] : []);
    }
    return cr;
  },
};

// ── 6. parallel deliveries ──────────────────────────────────────────────────

const parallel: Scenario = {
  name: 'parallel-deliveries',
  scenario: 6,
  async seed(world) {
    const s = 6;
    const cr = await startCr(world, s, {
      title: 'Parallel deliveries',
      requirements: 'Let customers pay in two currencies.',
      startedAt: 5,
      // Started with a stop after the detailed design, which it has not reached: designing.
      stopAfter: 'detailed_design',
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    const ddRound = addRound(
      world,
      round(s, 204, { runId: run, stepKey: 'default-cr-4', stepIndex: 4, openedAt: 60 }),
    );
    const triageRow = addRecord(world, cr, triage(s, run, rounds.triage, 10));
    // The solution design's panel: two members designing side by side, then the consolidator.
    const members = ['m1', 'm2'].map((key, index) =>
      addRecord(world, cr, {
        id: uid(s, 311 + index),
        activityType: 'solution_architect',
        stepKey: `default-cr-2--solution_architect~${key}/cycle-1`,
        cycle: 1,
        status: 'success',
        start: 12,
        end: 30 + index,
        output: produced(SA, `Design ${key}.`, { summary: `Design ${key}.` }),
        runId: run,
        roundId: rounds.architect,
        seat: { kind: 'panel_member', key },
        panel: { role: 'member', key },
        session: {
          id: uid(s, 911 + index),
          tokensInput: 20_000,
          tokensOutput: 4000,
          apiCostUsd: 0.55,
        },
      }),
    );
    const consolidated = addRecord(world, cr, {
      id: uid(s, 313),
      activityType: 'solution_architect',
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      cycle: 1,
      status: 'success',
      start: 32,
      end: 40,
      output: produced(SA, 'Both designs, one currency table.', {
        summary: 'Both designs, one currency table.',
      }),
      runId: run,
      roundId: rounds.architect,
      seat: { kind: 'panel_consolidator', key: 'consolidator' },
      panel: { role: 'consolidator', key: 'consolidator' },
    });
    // The three reviewers of the gate's cycle, delivering into one worktree at once.
    const reviewers = (['design_review_l1', 'design_review_l2', 'design_review_l3'] as const).map(
      (type, index) =>
        addRecord(world, cr, {
          id: uid(s, 321 + index),
          activityType: type,
          stepKey: `default-cr-3--${type}/cycle-1`,
          cycle: 1,
          status: 'success',
          start: 40,
          end: 50 + index,
          output: reviewed(DR, 'approved', `${type} has no finding.`),
          runId: run,
          roundId: rounds.designGate,
        }),
    );
    addRecord(world, cr, {
      id: uid(s, 331),
      activityType: 'detailed_design',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      cycle: 1,
      status: 'in_progress',
      start: 60,
      runId: run,
      roundId: ddRound,
    });
    const state = stateOf(world, cr, { status: 'design' });
    state.run = 1;
    state.rounds = { 'default-cr-1': 1, 'default-cr-2': 1, 'default-cr-3': 1, 'default-cr-4': 1 };
    state.panels = {
      'cr/default-cr-2#1': {
        stepKey: 'cr/default-cr-2',
        cycle: 1,
        seats: members.map((row, index) => ({
          key: `m${String(index + 1)}`,
          agentId: `agent-m${String(index + 1)}`,
          recordId: row.id,
        })),
      },
    };
    await project(state, 'detailed design started');
    await deliver(cr, triageRow);
    await Promise.all(members.map((row) => deliver(cr, row)));
    await deliver(cr, consolidated);
    await Promise.all(reviewers.map((row) => deliver(cr, row)));
    return cr;
  },
};

// ── 7. a recovered (restarted) generation ───────────────────────────────────

const recovered: Scenario = {
  name: 'recovered-generation',
  scenario: 7,
  async seed(world) {
    const s = 7;
    const cr = await startCr(world, s, {
      title: 'A recovered generation',
      requirements: 'Send the invoice by email.',
      startedAt: 5,
    });
    const run = uid(s, 100);
    addRun(world, cr, { id: run, number: 1, reason: 'start', redoRequestId: null, startedAt: 5 });
    const rounds = designRounds(world, s, run, 10);
    const ddRound = addRound(
      world,
      round(s, 204, { runId: run, stepKey: 'default-cr-4', stepIndex: 4, openedAt: 40 }),
    );
    const rows = [
      addRecord(world, cr, triage(s, run, rounds.triage, 10)),
      addRecord(world, cr, {
        id: uid(s, 302),
        activityType: 'solution_architect',
        stepKey: 'default-cr-2--solution_architect/cycle-1',
        cycle: 1,
        status: 'success',
        start: 12,
        end: 30,
        output: produced(SA, 'A mailer behind a port.', { summary: 'A mailer behind a port.' }),
        runId: run,
        roundId: rounds.architect,
      }),
      addRecord(world, cr, {
        id: uid(s, 303),
        activityType: 'design_review_l1',
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        cycle: 1,
        status: 'success',
        start: 30,
        end: 35,
        output: reviewed(DR, 'approved', 'The port keeps the provider out.'),
        runId: run,
        roundId: rounds.designGate,
      }),
    ];
    addRecord(world, cr, {
      id: uid(s, 304),
      activityType: 'detailed_design',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      cycle: 1,
      status: 'failed',
      start: 40,
      end: 70,
      errorMessage: 'activity heartbeat timed out: the worker was lost',
      runId: run,
      roundId: ddRound,
      session: { id: uid(s, 904), tokensInput: 12_000, tokensOutput: 800, apiCostUsd: 0.3 },
    });
    addEvent(world, cr, {
      id: uid(s, 1001),
      type: 'cr.blocked',
      minute: 70,
      data: {
        reason: 'activity heartbeat timed out: the worker was lost',
        blockKind: 'error',
        stepIndex: 4,
        gate: null,
        cause: 'lease_lost',
      },
    });
    const parked = stateOf(world, cr, { status: 'blocked' });
    parked.run = 1;
    parked.rounds = { 'default-cr-1': 1, 'default-cr-2': 1, 'default-cr-3': 1, 'default-cr-4': 1 };
    await project(parked, 'parked on a lost worker');
    for (const row of rows) await deliver(cr, row);
    // `recover_cr`: the old execution terminated, the next generation reserved from the detailed
    // design on, the redo the recovery files, and the step run again in the same run.
    const request = addRedo(world, cr, {
      id: uid(s, 601),
      number: 1,
      stepIndex: 4,
      stepKey: 'default-cr-4--',
      label: 'Detailed design',
      minute: 80,
      appliedAt: 81,
      instructions: null,
    });
    const reserved = await reserveRestart(cr, 'cr/default-cr-4');
    const again = addRound(
      world,
      round(s, 205, {
        runId: run,
        stepKey: 'default-cr-4',
        stepIndex: 4,
        number: 2,
        openedBy: 'redo',
        redoRequestId: request.id,
        openedAt: 81,
      }),
    );
    addRecord(world, cr, {
      id: uid(s, 305),
      activityType: 'detailed_design',
      stepKey: 'default-cr-4--detailed_design/cycle-1',
      cycle: 1,
      status: 'in_progress',
      start: 81,
      runId: run,
      roundId: again,
    });
    const resumed = next(reserved, (draft) => {
      draft.lifecycle = { kind: 'active' };
      const step = draft.steps['cr/default-cr-4'];
      if (step === undefined) throw new Error('no detailed design step');
      step.status = 'running';
      step.cycle = 1;
      draft.position = {
        ...draft.position,
        crStepKey: 'cr/default-cr-4',
        crStepIndex: 4,
        activityType: 'detailed_design',
        cycle: 1,
        gateAt: null,
      };
      draft.rounds = { ...draft.rounds, 'default-cr-4': 2 };
      draft.roundRedos = {
        'default-cr-4': { requestId: request.id, generation: draft.generation },
      };
    });
    await project(resumed, 'recovered: detailed design again');
    return cr;
  },
};

export const SCENARIOS: readonly Scenario[] = [
  asks,
  redo,
  stepIn,
  twoRuns,
  multiPhase,
  parallel,
  recovered,
];
