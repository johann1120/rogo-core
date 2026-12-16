import { gateDefinitionFixture } from '../../../_helpers/gate-definition-fixture.js';
// The gate comment ledger in the prompt (_plans/jev/jev-pilots-implementation.md 7.3, 7.4): off by
// default — the reviewer's section is the one built with nothing of Decide wired, byte for byte,
// and nothing is waited for even while the model hangs; on (`gate_comment_addressed` listed and a
// threshold for the answering model) the items judged not addressed above it are listed under
// "Still open from earlier rounds", read back for the exact delivery under review — waited for up to
// DECIDE_TIMEOUT_MS, a parallel reviewer's rows included — and today's section is left as it is when
// the answers are missing, came from a fallback with no threshold of its own, belong to another
// delivery or to another question version. A producer and round 1 never read anything back.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import {
  configureDecide,
  type DecideSettings,
} from '../../../../src/change-requests/core/decide/decide.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import { FakeDecisionModel } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecisionModelReply,
  type DecisionModelRequest,
  registerDecisionModel,
  resetDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type { Answer } from '../../../../src/change-requests/core/decide/types.js';
import { renderStillOpen } from '../../../../src/change-requests/core/gate-history/still-open.js';
import type {
  CrHistory,
  CrHistoryInput,
} from '../../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import { GateHistoryBuilder } from '../../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { resetGitService } from '../../../../src/shared/core/ports/GitService.port.js';
import { clearActThresholds, setActThresholds } from '../../../_helpers/act-switches.js';
import {
  DESIGN_GATE,
  DESIGN_OPENING,
  DOCS,
  design,
  designReview,
  file,
  resultJson,
  stubGit,
  type TrailFile,
  writeTrail,
} from '../../../_helpers/gate-trail.js';

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const JEV_KEY = 'typesafe/jev-1.13.0';
const BACKUP = fakeEntry({
  id: 'e-backup',
  providerId: 'local',
  servedName: 'system-one-local',
  label: 'Local System One',
  family: 'jev',
  contextWindow: 64_000,
});
const BACKUP_KEY = 'local/system-one-local';

const SETTINGS: DecideSettings = {
  timeoutMs: 1000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};
const ON: DecideSettings = { ...SETTINGS, act: ['gate_comment_addressed'] };

// Round 1 of the design gate: the l2 reviewer asks a must-fix and a question, the security lens
// two must-fixes; round 2's revise turn delivered, its reviewers in flight.
const TRAIL: TrailFile[] = [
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
    resultJson(
      designReview('revise', [
        {
          id: 'c1',
          sectionId: 'design#approach',
          comment: ['The retry has no bound.'],
          kind: 'must_fix',
        },
        {
          id: 'c2',
          sectionId: 'design#components',
          comment: ['Which component owns the backoff clock? The design names none.'],
          kind: 'question',
        },
      ]),
    ),
    110,
  ),
  file(
    `${DESIGN_GATE}--design_review_security`,
    1,
    'result.json',
    resultJson(
      designReview('revise', [
        {
          id: 's1',
          sectionId: 'design#interfaces',
          comment: [
            'Name who may call the retry endpoint.',
            "Say where the caller's token is verified.",
          ],
          kind: 'must_fix',
        },
      ]),
    ),
    111,
  ),
  file(
    `${DESIGN_GATE}--solution_architect`,
    2,
    'result.json',
    resultJson(design(['Retry at most three times.'], 'Sender')),
    120,
  ),
  file(`${DESIGN_GATE}--design_review_l2`, 2, 'instructions.md', 'brief', null),
];

let worktree: string;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'ledger-still-open-'));
  configureDecide(SETTINGS);
  stubGit({
    worktree,
    commits: await writeTrail(worktree, TRAIL),
    committed: new Map([[`${DOCS}/design/`, [`${DOCS}/design/design.md`]]]),
    diffRows: () => [{ path: `${DOCS}/design/design.md`, op: 'M', additions: 6, deletions: 2 }],
  });
});

afterEach(async () => {
  clearActThresholds();
  configureDecide(SETTINGS);
  resetGitService();
  resetDecisionModel();
  resetDecisionLog();
  resetModelUses();
  await rm(worktree, { recursive: true, force: true });
});

function input(
  type: string,
  cycle: number,
  role: 'reviewer' | 'producer' = 'reviewer',
): CrHistoryInput {
  return {
    activityType: type,
    activityRole: role,
    crDocsDirRel: DOCS,
    phaseId: null,
    repositoryId: 'repo-1',
    changeRequestId: 'cr-7',
    changeRequestBranch: 'feature/cr-7-retry-bound',
    worktreePath: worktree,
    stepParameters: { assuranceLevel: 2 },
    reviewComments: [],
    stepKey: `${DESIGN_GATE}--${type}/cycle-${String(cycle)}`,
  };
}

const REVIEWER = (): CrHistoryInput => input('design_review_l2', 2);

// P(yes) per item, in the order the plan asks them: the l2 must-fix, the l2 question, the
// security lens's two asks.
function addressedAt(
  pYes: readonly number[],
  delayMs = 0,
): (req: DecisionModelRequest) => Promise<DecisionModelReply> {
  return async (req) => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const answers: Record<string, Answer> = {};
    for (const q of req.questions) {
      const n = Number.parseInt(q.id, 10);
      answers[q.id] = { kind: 'noul', pYes: pYes.at(n - 1) ?? 0.5 };
    }
    return {
      ok: true,
      modelVersion: req.model.servedName,
      answers,
      inputTokens: 300,
      outputTokens: 0,
      costUsd: 0.000_012_6,
    };
  };
}

const NOT_ADDRESSED = [0.02, 0.5, 0.95, 0.05];

const hang = (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles.
  });

function wire(fallback = false): { model: FakeDecisionModel; log: FakeDecisionLog } {
  const model = new FakeDecisionModel();
  const log = new FakeDecisionLog();
  const uses = new FakeModelUses([JEV, BACKUP]);
  void uses.set(
    'decide.gate_comment_addressed',
    { entryId: 'e-jev', fallbackEntryIds: fallback ? ['e-backup'] : [] },
    'test',
  );
  registerDecisionModel(model);
  registerDecisionLog(log);
  registerModelUses(uses);
  return { model, log };
}

const switchOn = (models: readonly string[] = [JEV_KEY]): void => {
  configureDecide(ON);
  for (const model of models) {
    setActThresholds('gate_comment_addressed', { [model]: { addressed: 0.9 } });
  }
};

// The section with nothing of Decide wired: the 0.5 baseline's world.
async function today(run: CrHistoryInput): Promise<CrHistory> {
  resetDecisionModel();
  resetDecisionLog();
  resetModelUses();
  const builder = new GateHistoryBuilder(gateDefinitionFixture);
  const history = await builder.build(run);
  await builder.settled();
  return history;
}

async function built(run: CrHistoryInput): Promise<{ history: CrHistory; ms: number }> {
  const builder = new GateHistoryBuilder(gateDefinitionFixture);
  const started = Date.now();
  const history = await builder.build(run);
  const ms = Date.now() - started;
  await builder.settled();
  return { history, ms };
}

const STILL_OPEN = [
  {
    text: 'The retry has no bound.',
    at: 'design#approach',
    weight: 'must_fix',
    reviewer: 'design_review_l2',
    raisedIn: [1],
    pOpen: 0.98,
  },
  {
    text: "Say where the caller's token is verified.",
    at: 'design#interfaces',
    weight: 'must_fix',
    reviewer: 'design_review_security',
    raisedIn: [1],
    pOpen: 0.95,
  },
];

describe('the ledger in the prompt, off by default', () => {
  it('the section is today’s byte for byte, though every item reads not addressed', async () => {
    const expected = await today(REVIEWER());
    const { model, log } = wire();
    model.script(JEV_KEY, addressedAt([0.01, 0.01, 0.01, 0.01]));
    const { history } = await built(REVIEWER());
    expect(history).toEqual(expected);
    expect(history.text).not.toContain('Still open');
    // The shadow ledger asked as before.
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('waits for nothing while the model hangs; listed with no threshold is still off', async () => {
    const expected = await today(REVIEWER());
    const { model } = wire();
    const releases: (() => void)[] = [];
    const held = new Promise<void>((resolve) => {
      releases.push(resolve);
    });
    model.script(JEV_KEY, async (request) => {
      await held;
      return addressedAt(NOT_ADDRESSED)(request);
    });
    configureDecide({ ...SETTINGS, act: ['gate_comment_addressed'], timeoutMs: 60_000 });
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    try {
      const started = Date.now();
      const history = await builder.build(REVIEWER());
      expect(Date.now() - started).toBeLessThan(1000);
      expect(history).toEqual(expected);
    } finally {
      for (const release of releases) release();
      await builder.settled();
    }
  });
});

describe('the ledger in the prompt, on', () => {
  it('lists the items judged still open above the threshold, in order, beside today’s section', async () => {
    const expected = await today(REVIEWER());
    const { model } = wire();
    model.script(JEV_KEY, addressedAt(NOT_ADDRESSED));
    switchOn();

    const { history } = await built(REVIEWER());

    expect(history.reviewCommentsFromCycle).toBe(expected.reviewCommentsFromCycle);
    expect(history.text).toContain('### Still open from earlier rounds');
    expect(history.text).toContain(
      '- [must_fix] design#approach — The retry has no bound. (raised by design_review_l2 in cycle 1; judged still open, 0.98)',
    );
    expect(history.text).toContain(
      "- [must_fix] design#interfaces — Say where the caller's token is verified. (raised by design_review_security in cycle 1; judged still open, 0.95)",
    );
    // At P(yes) 0.5 and 0.95 an item is not listed.
    expect(history.text).not.toContain(
      'Which component owns the backoff clock? The design names none. (raised',
    );
    expect(history.text).not.toContain('Name who may call the retry endpoint. (raised');
    // The block is the only difference from today's section.
    const exact = renderStillOpen(
      STILL_OPEN.map((i, k) => ({ ...i, pOpen: k === 0 ? 0.98 : 0.95 })),
    );
    expect(history.text.replace(`${exact ?? ''}\n\n`, '')).toBe(expected.text);
  });

  it('waits for an answer still coming, within DECIDE_TIMEOUT_MS', async () => {
    const { model } = wire();
    model.script(JEV_KEY, addressedAt(NOT_ADDRESSED, 80));
    switchOn();
    const { history, ms } = await built(REVIEWER());
    expect(ms).toBeGreaterThanOrEqual(70);
    expect(history.text).toContain('### Still open from earlier rounds');
  });

  it('a model that hangs: today’s section once DECIDE_TIMEOUT_MS has passed', async () => {
    const expected = await today(REVIEWER());
    const { model } = wire();
    model.script(JEV_KEY, () => hang());
    switchOn();
    configureDecide({ ...ON, timeoutMs: 150 });
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const started = Date.now();
    const history = await builder.build(REVIEWER());
    const ms = Date.now() - started;
    expect(ms).toBeGreaterThanOrEqual(140);
    expect(ms).toBeLessThan(1500);
    expect(history).toEqual(expected);
  });

  it('no route from this box: nothing to wait for, today’s section', async () => {
    const expected = await today(REVIEWER());
    const { model } = wire();
    model.unrouted.add(JEV_KEY);
    switchOn();
    const { history, ms } = await built(REVIEWER());
    expect(ms).toBeLessThan(500);
    expect(history).toEqual(expected);
  });

  it('a fallback’s answer with no threshold of its own lists nothing; with its own, it does', async () => {
    const expected = await today(REVIEWER());
    let wired = wire(true);
    wired.model.script(JEV_KEY, { ok: false, reason: 'failed', detail: '503' });
    wired.model.script(BACKUP_KEY, addressedAt(NOT_ADDRESSED));
    switchOn([JEV_KEY]);
    expect((await built(REVIEWER())).history).toEqual(expected);
    expect([...wired.log.rows.values()].every((r) => r.model === BACKUP_KEY)).toBe(true);

    wired = wire(true);
    wired.model.script(JEV_KEY, { ok: false, reason: 'failed', detail: '503' });
    wired.model.script(BACKUP_KEY, addressedAt(NOT_ADDRESSED));
    switchOn([BACKUP_KEY]);
    expect((await built(REVIEWER())).history.text).toContain('### Still open from earlier rounds');
  });

  it('reads the exact delivery only: another delivery’s rows, and another question version’s, list nothing', async () => {
    const expected = await today(REVIEWER());
    const { model, log } = wire();
    // The shadow ledger answered every item not addressed — then those rows are made an earlier
    // delivery's (another commit in the subject).
    model.script(JEV_KEY, addressedAt([0.01, 0.01, 0.01, 0.01]));
    await built(REVIEWER());
    for (const [id, row] of log.rows) {
      log.rows.set(id, {
        ...row,
        subject: {
          ...row.subject,
          key: row.subject.key.replace(':sha120000000:', ':sha099000000:'),
        },
      });
    }
    // This delivery addresses everything.
    model.script(JEV_KEY, addressedAt([0.99, 0.99, 0.99, 0.99]));
    switchOn();
    expect((await built(REVIEWER())).history).toEqual(expected);

    // Rows of this delivery at another question version: never read as this version's answers.
    for (const [id, row] of log.rows) {
      if (row.subject.key.includes(':sha120000000:')) {
        log.rows.set(id, {
          ...row,
          questionVersion: 0,
          answers: Object.fromEntries(
            Object.keys(row.answers ?? {}).map((q) => [q, { kind: 'noul', pYes: 0.01 }]),
          ),
        });
      }
    }
    expect((await built(REVIEWER())).history).toEqual(expected);
  });

  it('reads a parallel reviewer’s rows, which it waits for', async () => {
    const { model, log } = wire();
    model.script(JEV_KEY, addressedAt(NOT_ADDRESSED, 60));
    switchOn();
    const l2 = new GateHistoryBuilder(gateDefinitionFixture);
    const security = new GateHistoryBuilder(gateDefinitionFixture);
    const [a, b] = await Promise.all([
      l2.build(REVIEWER()),
      security.build(input('design_review_security', 2)),
    ]);
    await Promise.all([l2.settled(), security.settled()]);
    expect(model.requests).toHaveLength(1);
    expect(log.rows.size).toBe(4);
    for (const history of [a, b]) {
      expect(history.text).toContain('### Still open from earlier rounds');
      expect(history.text).toContain('The retry has no bound. (raised by design_review_l2');
    }
  });

  it('a producer at round 2 and a reviewer at round 1 read nothing back', async () => {
    const producer = input('solution_architect', 2, 'producer');
    const first = input('design_review_l2', 1);
    const expectedProducer = await today(producer);
    const expectedFirst = await today(first);
    const { model, log } = wire();
    model.script(JEV_KEY, addressedAt(NOT_ADDRESSED));
    switchOn();
    expect((await built(producer)).history).toEqual(expectedProducer);
    expect((await built(first)).history).toEqual(expectedFirst);
    expect(log.rows.size).toBe(0);
  });
});
