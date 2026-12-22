// `IntakeActions` (core/ports/IntakeActions.port.ts) over the intake service: what the
// change request agent interface's intake tools call (_plans/change-request-agent-interface.md,
// 4.8). Each operation first checks, as its route does, that the intake is the customer's, then
// calls the service the route calls with the same arguments. Intake's refusals leave as
// `IntakeActionError`, with the code and status the route answers them with (`toHttpError`).

import type { IntakeAnswerItem, QuestionLevelName } from '@rogo/api-schemas';

import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import {
  IntakeActionError,
  type IntakeActions,
  type IntakeCommentFacts,
  type IntakeDecisionFacts,
  type IntakeExplained,
  type IntakeFacts,
  type IntakeProposalVersion,
  type IntakeQuestionFacts,
  type IntakeRunAnchor,
} from '../ports/IntakeActions.port.js';
import { ApproveIncompleteError, IntakeRefusedError } from './errors.js';
import { lastSubmittedAt, writesSince } from './follow-up.js';
import { getIntakeService } from './IntakeService.js';
import {
  getIntakeStore,
  IntakeNotFoundError,
  IntakeOpenError,
  IntakeQuestionNotFoundError,
} from './ports/IntakeStore.port.js';
import { CR_INTAKE_FEATURE, intakeOwner } from './run.js';
import { intakeRunOf } from './run-state.js';
import { ownerShapeOf } from './shape.js';
import type { Intake, IntakeQuestion, ProposalVersion, QuestionAnswer } from './types.js';

const ROGO = Viewer.rogo('intake reads the work item it shapes and the change requests around it');

// Intake's refusal as the port publishes it; anything else unchanged.
function published(error: unknown): unknown {
  if (error instanceof IntakeRefusedError) {
    return new IntakeActionError(error.code, error.status, error.message, error.details);
  }
  if (error instanceof IntakeOpenError) {
    return new IntakeActionError('INTAKE_OPEN', 409, error.message, {
      intakeId: error.open?.id ?? null,
    });
  }
  if (error instanceof IntakeNotFoundError) {
    return new IntakeActionError('INTAKE_NOT_FOUND', 404, error.message);
  }
  if (error instanceof IntakeQuestionNotFoundError) {
    return new IntakeActionError('QUESTION_NOT_FOUND', 422, error.message, {
      questionId: error.questionId,
    });
  }
  if (error instanceof ApproveIncompleteError) {
    return new IntakeActionError('APPROVE_INCOMPLETE', 502, error.message, {
      created: error.created,
    });
  }
  return error;
}

async function refusing<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    throw published(error);
  }
}

// The intake, when it is the customer's: the routes' check.
export async function intakeOfCustomer(id: string, customerId: string): Promise<Intake> {
  const intake = await getIntakeStore().get(id);
  if (intake?.customerId !== customerId) {
    throw new IntakeRefusedError('INTAKE_NOT_FOUND', `intake ${id} not found`);
  }
  return intake;
}

// An answer item as the route reads it: an option, a text, or the recommendation.
export function answerOf(item: IntakeAnswerItem): QuestionAnswer {
  if (item.optionId !== undefined) return { optionId: item.optionId };
  if (item.text !== undefined) return { text: item.text };
  return { useRecommendation: true };
}

async function factsOf(intake: Intake): Promise<IntakeFacts> {
  const store = getIntakeStore();
  const [latest, batch] = await Promise.all([
    store.latestProposal(intake.id),
    intake.status === 'asking' ? store.waitingBatch(intake.id) : Promise.resolve(null),
  ]);
  return {
    id: intake.id,
    customerId: intake.customerId,
    workItemId: intake.workItemId,
    workItemRef: intake.workItemRef,
    number: intake.number,
    purpose: intake.purpose,
    status: intake.status,
    mode: intake.mode,
    verdict: intake.verdict,
    submittedVersion: intake.submittedVersion,
    latestVersion: latest?.version ?? null,
    waiting: (batch ?? []).map((q) => q.id),
    createdAt: intake.createdAt.toISOString(),
    updatedAt: intake.updatedAt.toISOString(),
  };
}

// `writesSince`'s lines, each without its "- ".
function writeLines(text: string | null): string[] {
  if (text === null) return [];
  return text.split(/\n(?=- )/).map((line) => line.replace(/^- /, ''));
}

function versionOf(version: ProposalVersion): IntakeProposalVersion {
  return {
    version: version.version,
    submitted: version.submitted,
    createdAt: version.createdAt.toISOString(),
    changed: [...version.changed],
    proposal: version.proposal,
  };
}

// The verdict's reasons and the change requests a submitted proposal names.
function submittedParts(version: ProposalVersion | null): {
  verdictReason: string[] | null;
  proposedChangeRequests: number | null;
} {
  const proposal = version?.proposal as
    | { verdict?: { reason?: unknown }; changeRequests?: unknown }
    | undefined;
  const reason = proposal?.verdict?.reason;
  return {
    verdictReason: Array.isArray(reason) ? reason.map(String) : null,
    proposedChangeRequests: Array.isArray(proposal?.changeRequests)
      ? proposal.changeRequests.length
      : null,
  };
}

async function explainOf(intake: Intake): Promise<IntakeExplained> {
  const store = getIntakeStore();
  const [facts, run, decisions, batch, submitted] = await Promise.all([
    factsOf(intake),
    intakeRunOf(intake),
    store.decisions(intake.id),
    intake.status === 'asking' ? store.waitingBatch(intake.id) : Promise.resolve(null),
    intake.submittedVersion === null
      ? Promise.resolve(null)
      : store.proposalAt(intake.id, intake.submittedVersion),
  ]);
  const since = await lastSubmittedAt(intake);
  return {
    facts,
    kind: intake.kind,
    run,
    ...submittedParts(submitted),
    ownerShape: ownerShapeOf(decisions) ?? null,
    submittedAt: submitted?.createdAt.toISOString() ?? null,
    writesSinceSubmission: writeLines(await writesSince(intake.id, since)),
    questionsWaiting: (batch ?? []).map((q) => ({ id: q.id, question: q.question })),
    failureReason: intake.failureReason,
  };
}

function questionFacts(
  intake: Intake,
  question: IntakeQuestion,
  waiting: ReadonlySet<string>,
): IntakeQuestionFacts {
  return {
    intakeId: intake.id,
    workItemId: intake.workItemId,
    id: question.id,
    level: question.level,
    levelSetBy: question.levelSetBy,
    batch: question.batch,
    question: question.question,
    why: question.why,
    affects: [...question.affects],
    choices: question.options.map(({ id, label, detail }) => ({ id, label, detail })),
    answer: question.answer,
    waiting: waiting.has(question.id),
    askedAt: question.askedAt.toISOString(),
  };
}

async function waitingIds(intake: Intake): Promise<Set<string>> {
  const batch = intake.status === 'asking' ? await getIntakeStore().waitingBatch(intake.id) : null;
  return new Set((batch ?? []).map((question) => question.id));
}

async function questionsOf(intake: Intake): Promise<IntakeQuestionFacts[]> {
  const [questions, waiting] = await Promise.all([
    getIntakeStore().questions(intake.id),
    waitingIds(intake),
  ]);
  return questions.map((question) => questionFacts(intake, question, waiting));
}

export class ServiceIntakeActions implements IntakeActions {
  questions(id: string, customerId: string): Promise<IntakeQuestionFacts[]> {
    return refusing(async () => questionsOf(await intakeOfCustomer(id, customerId)));
  }

  comments(id: string, customerId: string): Promise<IntakeCommentFacts[]> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const comments = await getIntakeStore().comments(intake.id);
      return comments.map((comment) => ({
        anchor: comment.anchor,
        createdAt: comment.createdAt.toISOString(),
      }));
    });
  }

  decisions(id: string, customerId: string): Promise<IntakeDecisionFacts[]> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const decisions = await getIntakeStore().decisions(intake.id);
      return decisions.map(({ id: decisionId, decision, chosen, reason, source }) => ({
        id: decisionId,
        decision,
        chosen,
        reason,
        source,
      }));
    });
  }

  async waitingQuestions(
    customerId: string,
    workItemIds: readonly string[],
  ): Promise<IntakeQuestionFacts[]> {
    if (workItemIds.length === 0) return [];
    const wanted = new Set(workItemIds);
    const open = await getIntakeStore().openForCustomer(customerId);
    const asking = open.filter(
      (intake) => intake.status === 'asking' && wanted.has(intake.workItemId),
    );
    const found = await Promise.all(asking.map((intake) => questionsOf(intake)));
    return found.flat().filter((question) => question.waiting);
  }

  setQuestionLevel(
    id: string,
    customerId: string,
    questionId: string,
    level: QuestionLevelName,
    by: string,
  ): Promise<IntakeQuestionFacts> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const set = await getIntakeStore().setQuestionLevel(intake.id, questionId, level, by);
      return questionFacts(intake, set, await waitingIds(intake));
    });
  }

  read(id: string, customerId: string): Promise<IntakeFacts> {
    return refusing(async () => factsOf(await intakeOfCustomer(id, customerId)));
  }

  latestFor(customerId: string, workItemId: string): Promise<IntakeFacts | null> {
    return refusing(async () => {
      const intakes = await getIntakeStore().forWorkItem(workItemId);
      const newest = intakes
        .filter((i) => i.customerId === customerId)
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      return newest === undefined ? null : factsOf(newest);
    });
  }

  start(
    customerId: string,
    workItemId: string,
    by: string | null,
    opts: { purpose?: Intake['purpose']; reason?: string } = {},
  ): Promise<IntakeFacts> {
    return refusing(async () =>
      factsOf(
        await getIntakeService().start(customerId, workItemId, by, {
          ...(opts.purpose !== undefined && { purpose: opts.purpose }),
          ...(opts.reason !== undefined && { reason: opts.reason }),
        }),
      ),
    );
  }

  answer(
    id: string,
    customerId: string,
    answers: IntakeAnswerItem[],
    by: string | null,
  ): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().answer(
        intake.id,
        answers.map((a) => ({ questionId: a.questionId, answer: answerOf(a) })),
        by,
      );
    });
  }

  changeAnswer(
    id: string,
    customerId: string,
    questionId: string,
    answer: QuestionAnswer,
    by: string | null,
  ): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().changeAnswer(intake.id, questionId, answer, by);
    });
  }

  comment(
    id: string,
    customerId: string,
    anchor: string,
    text: string,
    by: string | null,
  ): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().comment(intake.id, anchor, text, by);
    });
  }

  message(id: string, customerId: string, text: string, by: string | null): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().message(intake.id, text, by);
    });
  }

  skip(id: string, customerId: string, text: string, by: string | null): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().skip(intake.id, text, by);
    });
  }

  approve(
    id: string,
    customerId: string,
    input: { version: number; titles?: Record<string, string> },
    by: string | null,
  ): Promise<{ key: string; changeRequestId: string; started: boolean }[]> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await getIntakeService().approve(
        intake.id,
        { version: input.version, ...(input.titles !== undefined && { titles: input.titles }) },
        by,
      );
    });
  }

  continueAsEpic(id: string, customerId: string, by: string | null): Promise<IntakeFacts> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await factsOf(await getIntakeService().continueAsEpic(intake.id, by));
    });
  }

  close(id: string, customerId: string, by: string | null): Promise<IntakeFacts> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await factsOf(await getIntakeService().close(intake.id, by));
    });
  }

  cancel(id: string, customerId: string, by: string | null): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().cancel(intake.id, by);
    });
  }

  resume(id: string, customerId: string, by?: string | null): Promise<void> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      await getIntakeService().resume(intake.id, by);
    });
  }

  behind(id: string, customerId: string): Promise<{ repositoryId: string; commits: number }[]> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await getIntakeService().behind(intake.id);
    });
  }

  explain(id: string, customerId: string): Promise<IntakeExplained> {
    return refusing(async () => explainOf(await intakeOfCustomer(id, customerId)));
  }

  proposal(
    id: string,
    customerId: string,
    version?: number,
  ): Promise<IntakeProposalVersion | null> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const store = getIntakeStore();
      const found =
        version === undefined
          ? await store.latestProposal(intake.id)
          : await store.proposalAt(intake.id, version);
      return found === null ? null : versionOf(found);
    });
  }

  list(customerId: string, workItemId: string): Promise<IntakeFacts[]> {
    return refusing(async () => {
      if ((await getWorkItemReader().get(customerId, workItemId, ROGO)) === null) {
        throw new IntakeRefusedError('WORK_ITEM_NOT_FOUND', `work item ${workItemId} not found`);
      }
      const intakes = await getIntakeStore().forWorkItem(workItemId);
      return await Promise.all(
        intakes.filter((i) => i.customerId === customerId).map((i) => factsOf(i)),
      );
    });
  }

  runAnchor(id: string, customerId: string): Promise<IntakeRunAnchor> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const run = await intakeRunOf(intake);
      const owner = intakeOwner(intake);
      return {
        owner: { feature: owner.feature, id: owner.id, customerId: owner.customerId },
        mode: intake.mode,
        sessionKey:
          intake.mode === 'auto_session' ? featureSessionKey(CR_INTAKE_FEATURE, intake.id) : null,
        live: run.live,
      };
    });
  }

  rerun(id: string, customerId: string, by: string | null): Promise<IntakeFacts> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await factsOf(await getIntakeService().rerun(intake.id, by));
    });
  }

  decideShape(
    id: string,
    customerId: string,
    shape: 'one' | 'epic',
    by: string | null,
  ): Promise<IntakeFacts> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      return await factsOf(await getIntakeService().decideShape(intake.id, shape, by));
    });
  }

  restart(
    id: string,
    customerId: string,
    by: string | null,
    opts: { message?: string } = {},
  ): Promise<{ cancelled: IntakeFacts; started: IntakeFacts }> {
    return refusing(async () => {
      const intake = await intakeOfCustomer(id, customerId);
      const { cancelled, started } = await getIntakeService().restart(intake.id, by, opts);
      return { cancelled: await factsOf(cancelled), started: await factsOf(started) };
    });
  }
}
