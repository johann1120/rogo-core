import {
  type AssessmentRequirement,
  assessmentRequirementSchema,
  needsAreDue,
  type Proposal,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderBrief } from '../../../src/change-requests/core/cr-intake/brief.js';
import {
  NeedsNotWrittenError,
  needsPrompt,
  type OwnerWords,
  ownerDecisions,
  withNeeds,
  writeNeeds,
} from '../../../src/change-requests/core/cr-intake/needs.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import {
  type IIntakeStore,
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import {
  advertisedProposalDraftSchema,
  advertisedProposalSchema,
} from '../../../src/change-requests/core/cr-intake/server-filled.js';
import { toIntakeResult } from '../../../src/change-requests/core/cr-intake/to-intake-result.js';
import type { Intake, IntakeQuestion } from '../../../src/change-requests/core/cr-intake/types.js';
import { renderAssessmentDocs } from '../../../src/change-requests/core/intake/assessment/renderers.js';
import { FakeNeedsWriter } from '../../../src/change-requests/core/ports/__fakes__/FakeNeedsWriter.js';
import {
  registerNeedsWriter,
  resetNeedsWriter,
} from '../../../src/change-requests/core/ports/NeedsWriter.port.js';
import {
  TRIAGE_CODE_READ,
  TRIAGE_LIKELY_CODE,
  TRIAGE_POSSIBLE_CAUSE,
} from '../../../src/shared/core/domain/triage-sections.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
  type WorkItemReader,
} from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { crOf, edited, repositoryNames, workItemOf } from '../../_helpers/cr-intake.js';
import { needsReply } from '../../_helpers/needs-reply.js';

const FOUND = 'src/secret-reducer.ts';
const HOW = 'one shared event';

const TRIAGED = [
  'Let a customer clear the list.',
  `## ${TRIAGE_CODE_READ}\n\n- ${FOUND}`,
  `## ${TRIAGE_LIKELY_CODE}\n\n- ${FOUND}`,
  `## ${TRIAGE_POSSIBLE_CAUSE}\n\n${FOUND} drops it.`,
  '## Steps\n\nOpen the list.',
].join('\n\n');

const base = workItemOf('request');
const workItem = { ...base, sections: [{ label: 'Description', text: TRIAGED }] };

const question: IntakeQuestion = {
  intakeId: 'i',
  id: 'Q1',
  level: 'product',
  levelSetBy: null,
  batch: 1,
  question: 'Does Clear ask first?',
  why: `${FOUND} has no confirm step`,
  affects: ['C1.R1'],
  location: `${FOUND}:10`,
  options: [
    { id: 'a', label: 'It clears at once', detail: 'No second step.' },
    { id: 'b', label: 'It asks first', detail: 'A second step.' },
  ],
  answer: { optionId: 'a' },
  answeredBy: 'owner',
  answeredAt: new Date(0),
  history: [],
  callId: null,
  askedAt: new Date(0),
};

const words: OwnerWords = {
  workItem,
  questions: [question],
  comments: [{ anchor: 'message', text: 'Keep the sort order.' }],
  decisions: [],
};

const proposal: Proposal = edited(nullProposal('one_cr', workItem), (p) => {
  p.understood = [`${FOUND} holds the list; use ${HOW}.`];
  const cr = crOf(p, 'C1');
  cr.scope.in = [`${HOW} in ${FOUND}`];
  cr.constraints = [{ constraint: `Use ${HOW}`, why: [FOUND] }];
  const [first] = cr.requirements;
  if (first !== undefined) {
    first.statement = [`${FOUND} sends ${HOW}.`];
    first.currentBehavior = { description: 'It is so.', citation: FOUND };
  }
  for (const area of cr.areas) area.reason = FOUND;
});

const NEEDS: AssessmentRequirement[] = [
  {
    id: 'R1',
    title: 'Clear the list',
    type: 'functional',
    statement: ['A customer can clear the list.'],
    acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'The list is empty.', shape: 'example' }],
  },
];

describe('what the owner needs', () => {
  let writer: FakeNeedsWriter;

  beforeEach(() => {
    writer = new FakeNeedsWriter((prompt) => needsReply(prompt));
    registerNeedsWriter(writer);
    registerIntakeStore({
      get: () =>
        Promise.resolve({
          id: 'i',
          kind: 'request',
          purpose: 'shape',
          customerId: 'customer-1',
          workItemId: 'work-1',
        } as unknown as Intake),
      questions: () => Promise.resolve(words.questions),
      comments: () => Promise.resolve(words.comments),
      decisions: () => Promise.resolve(words.decisions),
    } as unknown as IIntakeStore);
    registerWorkItemReader({
      get: () => Promise.resolve(workItem),
    } as unknown as WorkItemReader);
  });
  afterEach(() => {
    resetNeedsWriter();
    resetIntakeStore();
    resetWorkItemReader();
  });

  it("is written from the owner's words alone: nothing intake found or wrote", () => {
    const prompt = needsPrompt(words);
    expect(prompt).toContain('Let a customer clear the list.');
    expect(prompt).toContain('Open the list.');
    expect(prompt).toContain('A: It clears at once. No second step.');
    expect(prompt).toContain('Keep the sort order.');
    expect(prompt).not.toContain(FOUND);
    expect(prompt).not.toContain(HOW);
  });

  it('gets its ids from Rogo and is a valid requirement', async () => {
    const needs = await writeNeeds('i', proposal, words);
    expect(needs[0]).toMatchObject({ id: 'R1', acceptanceCriteria: [{ id: 'R1-AC1' }] });
    for (const need of needs) {
      expect(assessmentRequirementSchema.safeParse(need).success).toBe(true);
    }
    expect(writer.calls).toHaveLength(1);
    expect(writer.calls[0]?.scope).toEqual({
      intakeId: 'i',
      repositoryId: proposal.changeRequests[0]?.repositoryId,
    });
  });

  it('sends a refused reply back with why, and fails after three', async () => {
    let calls = 0;
    writer.setReply((prompt) => {
      calls += 1;
      return calls === 1 ? 'no json' : needsReply(prompt);
    });
    await writeNeeds('i', proposal, words);
    expect(writer.calls[1]?.prompt).toContain('Your last reply was refused');

    writer.setReply(() => 'no json');
    await expect(writeNeeds('i', proposal, words)).rejects.toThrow('could not be written');
    expect(writer.calls).toHaveLength(5);
  });

  it.each([
    ['busy', 'claude_code/claude-opus-5-5', "raises the subscription's max concurrent"],
    ['not_logged_in', 'claude_code/claude-opus-5-5', 'logs it in on the Subscriptions page'],
    ['no_agent', "the 'intake_needs' activity is assigned no model agent", 'Activities page'],
    [
      'unavailable',
      'claude_code/claude-opus-5-5: disabled',
      'claude_code/claude-opus-5-5: disabled',
    ],
  ] as const)('fails the submit with what to do when its writer is %s, asked once', async (reason, detail, whatToDo) => {
    writer.setUnavailable(reason, detail);
    const failed: unknown = await withNeeds('i', proposal, { canned: false }).then(
      (written) => written,
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(NeedsNotWrittenError);
    const { message } = failed as NeedsNotWrittenError;
    expect(message).toContain('What the owner needs could not be written');
    expect(message).toContain(detail);
    expect(message).toContain(whatToDo);
    expect(message).toContain('Nothing was submitted');
    expect(message).not.toContain('Call submit_proposal again');
    expect(writer.calls).toHaveLength(1);
  });

  it("never stands intake's own requirements in for the owner's needs", async () => {
    const written = await withNeeds('i', proposal, { canned: false });
    expect(written.needs).toBeDefined();
    expect(JSON.stringify(written.needs)).not.toContain(FOUND);

    writer.setUnavailable('busy', 'claude_code/claude-opus-5-5');
    await expect(withNeeds('i', proposal, { canned: false })).rejects.toThrow(NeedsNotWrittenError);
    writer.setReply(() => 'no json');
    await expect(withNeeds('i', proposal, { canned: false })).rejects.toThrow(NeedsNotWrittenError);
  });

  it('is due for one change request, never for an Epic or a rework', () => {
    expect(needsAreDue({ kind: 'request', purpose: 'shape' }, proposal)).toBe(true);
    expect(needsAreDue({ kind: 'epic', purpose: 'shape' }, proposal)).toBe(false);
    expect(needsAreDue({ kind: 'request', purpose: 'rework' }, proposal)).toBe(false);
    const epic = nullProposal('epic_two_crs', workItemOf('epic'));
    expect(needsAreDue({ kind: 'request', purpose: 'shape' }, epic)).toBe(false);
  });

  it('is not a field intake is offered', () => {
    expect(Object.keys(advertisedProposalSchema().shape)).not.toContain('needs');
    expect(Object.keys(advertisedProposalDraftSchema().shape)).not.toContain('needs');
  });
});

describe('what the architect gets', () => {
  const result = toIntakeResult({
    proposal: { ...proposal, needs: NEEDS },
    key: 'C1',
    workItem,
    intake: { number: 1, workItemRef: 'RQ-22' },
    ownerDecisions: ownerDecisions(words),
  });
  const docs = renderAssessmentDocs({
    crNumber: 1,
    crSlug: 'clear',
    crTitle: 'Clear',
    payload: result,
    askedQuestions: [],
    factSheet: { found: FOUND },
    degraded: false,
  });

  it('is only what the owner needs and decided', () => {
    expect(submitAssessmentSchema.safeParse(result).success).toBe(true);
    expect(result.requirements).toEqual(NEEDS);
    expect(result.decisions).toEqual([
      expect.objectContaining({ chosen: 'It clears at once', source: 'owner', questionId: 'Q1' }),
    ]);
    expect(JSON.stringify(result)).not.toContain(FOUND);
    expect(JSON.stringify(result)).not.toContain(HOW);
  });

  it('is three documents, none with a code finding', () => {
    expect(docs.map((doc) => doc.relativePath.replace(/^.*assessment\//, 'assessment/'))).toEqual([
      'assessment/requirements.md',
      'assessment/decisions.md',
      'assessment/areas.md',
    ]);
    const text = JSON.stringify(docs);
    expect(text).not.toContain(FOUND);
    expect(text).not.toContain(HOW);
  });

  it("reads the request without triage's code sections", () => {
    const text = renderBrief({ workItem, proposal, key: 'C1', repositoryNames });
    expect(text).toContain('Let a customer clear the list.');
    expect(text).not.toContain(FOUND);
    expect(text).not.toContain(HOW);
  });
});
