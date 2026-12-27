import {
  type AssessmentRequirement,
  needsAreDue,
  type Proposal,
  plainAttachmentRefs,
  type RecordDecisionInput,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { readJsonReply } from '../../../shared/core/domain/model-reply.js';
import { withoutTriageCode } from '../../../shared/core/domain/triage-sections.js';
import {
  getWorkItemReader,
  type WorkItemForIntake,
} from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { acceptanceCriterionId } from '../intake/acceptance-criteria.js';
import {
  getNeedsWriter,
  type NeedsWriterScope,
  NeedsWriterUnavailableError,
} from '../ports/NeedsWriter.port.js';
import { needsFindings } from './gate/per-cr.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';
import { SHAPE_DECISION_ID } from './shape.js';
import type { IntakeComment, IntakeDecision, IntakeQuestion, QuestionOption } from './types.js';

const ROGO = Viewer.rogo('intake writes what the owner needs from the work item');
const NEEDS_TRIES = 3;

const needsReplySchema = z.object({
  needs: z
    .array(
      z.object({
        title: z.string().min(1).max(120),
        statement: z.array(z.string().min(1).max(600)).min(1).max(7),
        acceptanceCriteria: z
          .array(
            z.object({
              criterion: z.string().min(1).max(300),
              shape: z.enum(['example', 'invariant']),
            }),
          )
          .min(1),
        doneWhen: z.string().max(20).optional(),
      }),
    )
    .min(1),
});

function bulletList(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join('\n');
}

export class NeedsNotWrittenError extends Error {
  constructor(why: string, next = 'Call submit_proposal again.') {
    super(`What the owner needs could not be written: ${why} ${next}`);
    this.name = 'NeedsNotWrittenError';
  }
}

const SUBMIT_AGAIN_AFTER =
  'Nothing was submitted. Tell the person, and submit again once it is done.';

function notWrittenFor(error: NeedsWriterUnavailableError): NeedsNotWrittenError {
  const { reason, detail } = error;
  if (reason === 'no_agent') {
    return new NeedsNotWrittenError(
      `${detail}. An operator assigns a headless model agent to "Intake Needs Writer" on the Activities page.`,
      SUBMIT_AGAIN_AFTER,
    );
  }
  if (reason === 'not_logged_in') {
    return new NeedsNotWrittenError(
      `the subscription of ${detail} is not logged in. An operator logs it in on the Subscriptions page.`,
      SUBMIT_AGAIN_AFTER,
    );
  }
  if (reason === 'busy') {
    return new NeedsNotWrittenError(
      `no subscription slot came free for ${detail}. An operator raises the subscription's max concurrent on the Subscriptions page, or a running step finishes.`,
      SUBMIT_AGAIN_AFTER,
    );
  }
  return new NeedsNotWrittenError(detail, SUBMIT_AGAIN_AFTER);
}

export interface OwnerWords {
  readonly workItem: WorkItemForIntake;
  readonly questions: readonly IntakeQuestion[];
  readonly comments: readonly Pick<IntakeComment, 'anchor' | 'text'>[];
  readonly decisions: readonly IntakeDecision[];
}

type Chosen = Pick<QuestionOption, 'label' | 'detail'>;

function chosenOf(question: IntakeQuestion): Chosen | undefined {
  const { answer } = question;
  if (answer === null) return undefined;
  if ('text' in answer) return { label: answer.text, detail: '' };
  return 'optionId' in answer
    ? question.options.find((option) => option.id === answer.optionId)
    : question.options.find((option) => option.recommended === true);
}

function answersOf(
  questions: readonly IntakeQuestion[],
): { id: string; question: string; chosen: string; detail: string }[] {
  return questions.flatMap((question) => {
    const chosen = chosenOf(question);
    return chosen === undefined
      ? []
      : [
          {
            id: question.id,
            question: question.question,
            chosen: chosen.label,
            detail: chosen.detail,
          },
        ];
  });
}

function carriedOf(decisions: readonly IntakeDecision[]): IntakeDecision[] {
  return decisions.filter(
    (decision) => decision.source === 'carried' && decision.id !== SHAPE_DECISION_ID,
  );
}

export function ownerDecisions(
  words: Pick<OwnerWords, 'questions' | 'decisions'>,
): RecordDecisionInput[] {
  const answered = answersOf(words.questions).map(({ id, question, chosen, detail }) => ({
    id: `D-${id}`,
    decision: truncate(question, 200),
    chosen: truncate(chosen, 200),
    reason: truncate(`The owner answered. ${detail}`.trim(), 400),
    source: 'owner' as const,
    questionId: id,
  }));
  const carried = carriedOf(words.decisions).map(({ id, decision, chosen, reason }) => ({
    id,
    decision,
    chosen,
    reason,
    source: 'carried' as const,
  }));
  return [...answered, ...carried];
}

export function needsPrompt({ workItem, questions, comments, decisions }: OwnerWords): string {
  const said = comments.filter((comment) => comment.anchor !== 'shape');
  const lines = [
    "Write down what the owner needs, from only the owner's request, answers and comments below. A software architect who will design the change reads your text.",
    '',
    'Write each need in plain words, as something a customer or the owner can see or rely on. Leave nothing out and add nothing, not even a reason the owner did not give.',
    '',
    '# Request',
    '',
    workItem.title,
    ...workItem.sections.flatMap((section) => [
      '',
      `## ${section.label}`,
      '',
      plainAttachmentRefs(withoutTriageCode(section.text)),
    ]),
    ...(workItem.settled.length === 0
      ? []
      : [
          '',
          '## Chosen on the form',
          '',
          bulletList(workItem.settled.map((f) => `${f.name}: ${f.value}`)),
        ]),
    ...(workItem.doneWhen.length === 0
      ? []
      : ['', '## Done when', '', bulletList(workItem.doneWhen.map((l) => `${l.id}: ${l.text}`))]),
    '',
    '# Answers',
    ...answersOf(questions).flatMap(({ question, chosen, detail }) => [
      '',
      `Q: ${question}`,
      `A: ${[chosen, detail].filter((part) => part !== '').join('. ')}`,
    ]),
    ...carriedOf(decisions).flatMap(({ decision, chosen }) => [
      '',
      `Q: ${decision}`,
      `A: ${chosen}`,
    ]),
    ...(said.length === 0
      ? []
      : ['', '# Comments', '', bulletList(said.map((comment) => comment.text))]),
    '',
    '# Reply',
    '',
    'Reply with one JSON object and nothing else:',
    '{"needs":[{"title":"a short label","statement":["one obligation per entry"],"acceptanceCriteria":[{"criterion":"how one sees it is met","shape":"example"}]}]}',
    '`shape` is `example` for one concrete case, `invariant` for a rule that always holds, worded with always, never, only or every.',
    ...(workItem.doneWhen.length === 0
      ? []
      : [
          'Add `"doneWhen":"DW1"` to a need that serves that "Done when" line. Every line is served.',
        ]),
  ];
  return lines.join('\n');
}

function numbered(reply: z.infer<typeof needsReplySchema>): AssessmentRequirement[] {
  return reply.needs.map((need, index) => {
    const id = `R${String(index + 1)}`;
    return {
      id,
      title: need.title,
      type: 'functional',
      statement: need.statement,
      acceptanceCriteria: need.acceptanceCriteria.map((criterion, at) => ({
        ...criterion,
        id: acceptanceCriterionId(id, at),
      })),
      ...(need.doneWhen !== undefined && { derivedFrom: need.doneWhen }),
    };
  });
}

function problemsOf(
  proposal: Proposal,
  words: OwnerWords,
  needs: AssessmentRequirement[],
): string[] {
  const [cr] = proposal.changeRequests;
  if (cr === undefined) return [];
  const served = new Set(needs.map((need) => need.derivedFrom));
  const known = new Set(words.workItem.doneWhen.map((line) => line.id));
  return [
    ...needsFindings(proposal, cr, needs),
    ...cr.covers
      .filter((id) => known.has(id) && !served.has(id))
      .map((id) => `No need serves ${id}.`),
  ];
}

async function askWriter(prompt: string, scope: NeedsWriterScope): Promise<string> {
  try {
    return await getNeedsWriter().write(prompt, scope);
  } catch (error) {
    if (error instanceof NeedsWriterUnavailableError) {
      getLogger().warn(
        { intakeId: scope.intakeId, reason: error.reason, detail: error.detail },
        'cr_intake.needs.unavailable',
      );
      throw notWrittenFor(error);
    }
    throw error;
  }
}

export async function writeNeeds(
  intakeId: string,
  proposal: Proposal,
  words: OwnerWords,
): Promise<AssessmentRequirement[]> {
  const prompt = needsPrompt(words);
  const repositoryId = proposal.changeRequests[0]?.repositoryId;
  const scope = { intakeId, ...(repositoryId !== undefined && { repositoryId }) };
  let problems: string[] = [];
  for (let tries = 1; tries <= NEEDS_TRIES; tries += 1) {
    const text = await askWriter(
      problems.length === 0
        ? prompt
        : `${prompt}\n\nYour last reply was refused. Fix this and send the whole object again:\n${bulletList(problems)}`,
      scope,
    );
    const read = readJsonReply(text, needsReplySchema, { mode: 'first_object' });
    if (read.ok) {
      const needs = numbered(read.value);
      problems = problemsOf(proposal, words, needs);
      if (problems.length === 0) return needs;
    } else {
      problems = [read.detail];
    }
    getLogger().warn({ intakeId, tries, problems }, 'cr_intake.needs.refused');
  }
  throw new NeedsNotWrittenError(problems.join(' '));
}

function cannedNeeds(proposal: Proposal): AssessmentRequirement[] {
  return (proposal.changeRequests[0]?.requirements ?? []).map(
    ({ id, title, type, nfrCategory, statement, acceptanceCriteria, derivedFrom }) => ({
      id,
      title,
      type,
      statement,
      acceptanceCriteria,
      ...(nfrCategory !== undefined && { nfrCategory }),
      ...(derivedFrom !== undefined && { derivedFrom }),
    }),
  );
}

export async function withNeeds(
  intakeId: string,
  proposal: Proposal,
  options: { canned: boolean },
): Promise<Proposal> {
  const store = getIntakeStore();
  const intake = await store.get(intakeId);
  if (intake === null) throw new Error(`intake ${intakeId} not found`);
  if (!needsAreDue(intake, proposal)) return proposal;
  if (options.canned) return { ...proposal, needs: cannedNeeds(proposal) };
  const workItem = await getWorkItemReader().get(intake.customerId, intake.workItemId, ROGO);
  if (workItem === null) throw new Error(`work item ${intake.workItemId} not found`);
  const [questions, comments, decisions] = await Promise.all([
    store.questions(intakeId),
    store.comments(intakeId),
    store.decisions(intakeId),
  ]);
  return {
    ...proposal,
    needs: await writeNeeds(intakeId, proposal, { workItem, questions, comments, decisions }),
  };
}
