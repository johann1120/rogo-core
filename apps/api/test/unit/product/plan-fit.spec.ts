import path from 'node:path';
import type { PlanFitAnswer } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import { registerModelCompletion } from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { FakePlanFitJudge } from '../../../src/product/core/ports/__fakes__/FakePlanFitJudge.js';
import {
  coverageRefusal,
  judgePlanFit,
  type PlanFitContext,
  questionOf,
} from '../../../src/product/core/work/plan-fit.js';
import { parsePlanGrid } from '../../../src/product/core/work/plan-grid.js';
import {
  AskPlanFitJudge,
  factsOf,
} from '../../../src/product/infrastructure/models/AskPlanFitJudge.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { AREA, fitAnswer, PLAN, CONTEXT as RULES } from './plan-grid.fixture.js';

const grid = () => parsePlanGrid(PLAN).grid;
const CONTEXT: PlanFitContext = {
  scope: {
    clientId: RULES.clientId,
    customerId: RULES.customerId,
    repositoryId: RULES.repositoryId,
  },
  existing: [
    {
      id: AREA,
      title: 'Billing exports',
      parentId: null,
      path: ['Billing exports'],
      description: 'Export and audit invoices.',
      openWorkItems: [{ displayNumber: 'RQ-4', title: 'Export to PDF' }],
    },
  ],
};
const edited = (change: (answer: PlanFitAnswer) => void) => {
  const answer = fitAnswer();
  change(answer);
  return answer;
};
const changedItem = (answer: PlanFitAnswer, index = 0) => {
  const item = answer.workItems.at(index);
  if (item === undefined) throw new Error('Missing item');
  return item;
};

describe('native cohesion fit', () => {
  it('asks about complete link sets and hierarchy and needs no phase ownership verdict', async () => {
    const judge = new FakePlanFitJudge([fitAnswer()]);
    const outcome = await judgePlanFit(grid(), CONTEXT, judge);
    expect(outcome).toMatchObject({ fit: { status: 'checked' }, errors: [], warnings: [] });
    expect(judge.questions[0]).toMatchObject({
      formatVersion: 2,
      areas: [
        { ref: 'A1', areaId: AREA },
        { ref: 'A2', parentRef: 'A1' },
      ],
      workItems: expect.arrayContaining([
        expect.objectContaining({ ref: 'W1', productAreaRefs: ['A1', 'A2'] }),
      ]),
    });
    expect(judge.questions[0]?.existing[0]?.path).toEqual(['Billing exports']);
  });
  it('accepts cohesive work across many product and functional areas', async () => {
    const plan = grid();
    plan.workItems[0]?.productAreaRefs.push(AREA);
    plan.workItems[0]?.functionalAreas.push('auth', 'reports');
    expect((await judgePlanFit(plan, CONTEXT, new FakePlanFitJudge([fitAnswer()]))).errors).toEqual(
      [],
    );
  });
  it('makes duplicate areas and required multi-PR splits errors, other size advice warnings', async () => {
    const answer = edited((value) => {
      value.newAreas = [
        { area: 'A2', verdict: 'duplicate_of', of: AREA, reason: 'Same purpose and branch.' },
      ];
      value.workItems = [
        {
          workItem: 'W1',
          verdict: 'split',
          atPhase: 'P2',
          needsMoreThanOnePr: true,
          reason: 'Two independent releases.',
        },
        { workItem: 'W3', verdict: 'merge_with', with: 'W2', reason: 'No independent delivery.' },
        { workItem: 'W2', verdict: 'split', reason: 'Optional delivery sequence.' },
      ];
    });
    const outcome = await judgePlanFit(grid(), CONTEXT, new FakePlanFitJudge([answer]));
    expect(outcome.errors.map((problem) => [problem.code, problem.at])).toEqual([
      ['fit_duplicate_of', 'A2'],
      ['fit_split', 'W1'],
    ]);
    expect(outcome.warnings.map((problem) => problem.code)).toEqual([
      'fit_merge_with',
      'fit_split',
    ]);
  });
  it('clears only the explicitly overridden finding and retains its reason', async () => {
    const plan = grid();
    plan.overrides = [
      {
        on: { kind: 'area', ref: 'A2' },
        finding: 'fit_duplicate_of',
        reason: 'Separate audit audience.',
      },
    ];
    const answer = edited((value) => {
      value.newAreas = [{ area: 'A2', verdict: 'duplicate_of', of: AREA, reason: 'Related.' }];
      changedItem(value).verdict = 'split';
      changedItem(value).needsMoreThanOnePr = true;
    });
    const result = await judgePlanFit(plan, CONTEXT, new FakePlanFitJudge([answer]));
    expect(result.errors.map((problem) => problem.code)).toEqual(['fit_split']);
    expect(result.warnings[0]).toMatchObject({
      code: 'fit_duplicate_of',
      overriddenBy: 'Separate audit audience.',
    });
  });
  it('does not demand a new-area verdict for an existing area', () => {
    expect(coverageRefusal(grid(), CONTEXT, fitAnswer())).toBeNull();
  });
  it.each([
    [
      'missing area',
      (answer: PlanFitAnswer) => {
        answer.newAreas = [];
      },
    ],
    [
      'unknown area',
      (answer: PlanFitAnswer) => {
        answer.newAreas[0] = { area: 'A9', verdict: 'justified', reason: 'Unknown.' };
      },
    ],
    [
      'duplicate area',
      (answer: PlanFitAnswer) => {
        answer.newAreas.push({ area: 'A2', verdict: 'justified', reason: 'Duplicate verdict.' });
      },
    ],
    [
      'unknown duplicate target',
      (answer: PlanFitAnswer) => {
        answer.newAreas = [{ area: 'A2', verdict: 'duplicate_of', reason: 'Unknown.' }];
      },
    ],
    [
      'missing item',
      (answer: PlanFitAnswer) => {
        answer.workItems.pop();
      },
    ],
    [
      'duplicate item',
      (answer: PlanFitAnswer) => {
        answer.workItems.push({ ...changedItem(answer) });
      },
    ],
    [
      'unknown merge',
      (answer: PlanFitAnswer) => {
        changedItem(answer).verdict = 'merge_with';
        changedItem(answer).with = 'W9';
      },
    ],
    [
      'self merge',
      (answer: PlanFitAnswer) => {
        changedItem(answer).verdict = 'merge_with';
        changedItem(answer).with = 'W1';
      },
    ],
    [
      'split before first phase',
      (answer: PlanFitAnswer) => {
        changedItem(answer).verdict = 'split';
        changedItem(answer).atPhase = 'P1';
      },
    ],
  ])('refuses %s', (_name, change) => {
    expect(coverageRefusal(grid(), CONTEXT, edited(change))).not.toBeNull();
  });
  it('asks once more with refusal then never treats missing coverage as clean', async () => {
    const short = edited((answer) => {
      answer.workItems.pop();
    });
    const judge = new FakePlanFitJudge([short, short]);
    const result = await judgePlanFit(grid(), CONTEXT, judge);
    expect(result.fit).toMatchObject({
      status: 'not_checked',
      cause: expect.stringContaining('no verdict for work item W2'),
    });
    expect(judge.questions).toHaveLength(2);
    expect(judge.questions[1]?.refused).toContain('no verdict');
  });
  it('accepts a complete repaired answer on the second try', async () => {
    const short = edited((answer) => {
      answer.newAreas = [];
    });
    expect(
      (await judgePlanFit(grid(), CONTEXT, new FakePlanFitJudge([short, fitAnswer()]))).fit.status,
    ).toBe('checked');
  });
  it.each([
    'timeout',
    'failed',
    'no_model',
  ] as const)('reports %s without a false pass', async (cause) => {
    const judge = new FakePlanFitJudge([{ ok: false, cause }]);
    expect((await judgePlanFit(grid(), CONTEXT, judge)).fit.status).toBe('not_checked');
    expect(judge.questions).toHaveLength(1);
  });
  it('reports an unwired judge and a thrown adapter failure', async () => {
    expect((await judgePlanFit(grid(), CONTEXT)).fit).toEqual({
      status: 'not_checked',
      cause: 'no fit judge is wired',
    });
    expect(
      (await judgePlanFit(grid(), CONTEXT, { judge: () => Promise.reject(new Error('offline')) }))
        .fit,
    ).toEqual({ status: 'not_checked', cause: 'the judge failed: offline' });
  });
  it('renders hierarchy and complete link sets without feature ownership language', () => {
    const facts = factsOf(questionOf(grid(), CONTEXT));
    expect(facts).toContain('product areas [A1, A2]');
    expect(facts).toContain('path Billing exports, parent (root)');
    expect(facts).toContain('Open work items: RQ-4 Export to PDF');
    expect(facts).not.toContain('Its features');
  });
});

describe('Ask adapter uses the same coverage contract', () => {
  let model: FakeModelCompletion;
  beforeEach(() => {
    model = new FakeModelCompletion();
    registerModelCompletion(model);
    registerModelUses(new FakeModelUses());
    registerAskLog(new FakeAskLog());
    configureAsk({ defaultModel: 'fake/model', timeoutMs: 2000, captureContent: false });
  });
  afterEach(() => {
    model.requests.length = 0;
  });
  const promptRoot = path.join(import.meta.dirname, '../../../../../_docs/prompts');
  it('sends the canonical cohesion instructions and reads a complete recorded answer', async () => {
    model.reply(JSON.stringify(fitAnswer()));
    const result = await judgePlanFit(grid(), CONTEXT, new AskPlanFitJudge(promptRoot));
    expect(result.fit).toEqual({ status: 'checked', answer: fitAnswer() });
    const sent = JSON.stringify(model.requests[0]);
    expect(sent).toContain('# Judge plan cohesion and deliverability');
    expect(sent).toContain('Several product-area links');
    expect(sent).toContain('A2');
  });
  it('refuses incomplete recorded answers through Ask and carries refusal into the retry', async () => {
    const short = JSON.stringify(
      edited((answer) => {
        answer.workItems.pop();
      }),
    );
    model.reply(short, short);
    const result = await judgePlanFit(grid(), CONTEXT, new AskPlanFitJudge(promptRoot));
    expect(result.fit.status).toBe('not_checked');
    expect(JSON.stringify(model.requests.at(-1))).toContain('## Your last answer was refused');
  });
});
