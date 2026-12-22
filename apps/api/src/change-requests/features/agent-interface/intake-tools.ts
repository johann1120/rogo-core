// The intake gated tools (_plans/change-request-agent-interface.md, 4.8), on the shared mechanism
// (`act-tools.ts`), each through the operation its route calls — intake's published port
// `IntakeActions` (intake itself stays fenced, `cr-intake-not-imported`), which checks the intake is
// the customer's first — and drafting from an attachment (`features/intake/draft-from-attachment.ts`):
//
//   intake_create            `start`                        POST /api/cr-intake/intakes
//   intake_answer            `answer` | `changeAnswer`      POST …/answers | PUT …/answers/:questionId
//   intake_comment           `comment`                      POST …/comments
//   intake_message           `message`                      POST …/messages
//   intake_skip              `skip`                         POST …/skip
//   intake_approve           `approve`                      POST …/approve
//   intake_continue_as_epic  `continueAsEpic`               POST …/continue-as-epic
//   intake_close             `close`                        POST …/close
//   intake_cancel            `cancel`                       POST …/cancel
//   intake_resume            `resume`                       POST …/resume
//   intake_rerun             `rerun`                        POST …/rerun
//   intake_decide_shape      `decideShape`                  POST …/shape
//   intake_restart           `restart`: cancel, then start  (no route: the page's two acts in one)
//   draft_from_attachment    `draftFromAttachment`          POST /api/intake/draft-from-attachment
//
// Always a person's approval (`GATED_TOOL_NAMES`). The approval's subject is the work item the
// intake shapes. The fingerprint of an act on an intake is the intake's id, its status, its latest
// and submitted versions and the question ids waiting (`IntakeActions.read`); of a create, the work
// item as it stands (its status and when it last changed) and the purpose; of a draft, the work
// item and the file's content hash. Drafting stores nothing — its text is the approved request's
// output — but it spends a model call, so it is gated as the plan lists it.
//
// Intake's refusals (`IntakeActionError`) are the route's: met on the call they answer an error
// with the route's code and status; met on an approve, the request fails with that message and
// nothing is done. The port takes no audit context, so the mechanism writes the act's one line,
// `agent.action_taken`.
//
// Reads beside them, which change nothing and need no approval: `intake_read` (the facts the
// acts are fingerprinted with — what an agent reads before `intake_approve` takes a version),
// `intake_behind` (how far each pinned repository's default branch moved since), and
// (_plans/intake-reruns-and-ask-about-intake.md, 5.1) `explain_intake` (the intake put together,
// with a next action naming a tool), `intake_proposal` (a version whole), `intake_logs` (its log
// lines, as `cr_logs` pages them), `intake_transcript` (the analyst's turns) and `intake_list` (a
// work item's intakes).

import {
  draftFromAttachmentInputSchema,
  type ExplainIntakeResult,
  type explainIntakeInputSchema,
  type IntakeBehindResult,
  type IntakeListResult,
  type IntakeLogsResult,
  type IntakeProposalResult,
  type IntakeReadResult,
  type IntakeTranscriptResult,
  intakeAnswerInputSchema,
  intakeApproveInputSchema,
  type intakeBehindInputSchema,
  intakeCommentInputSchema,
  intakeCreateInputSchema,
  intakeDecideShapeInputSchema,
  type intakeListInputSchema,
  type intakeLogsInputSchema,
  intakeMessageInputSchema,
  intakeOnlyInputSchema,
  type intakeProposalInputSchema,
  type intakeReadInputSchema,
  intakeRestartInputSchema,
  intakeSkipInputSchema,
  type intakeTranscriptInputSchema,
} from '@rogo/api-schemas';
import type { z } from 'zod';
import { getAgentTraceRepository } from '../../../agent-execution/core/ports/AgentTraceRepository.port.js';
import { readHostedSessionTranscript } from '../../../agent-execution/core/transcripts/attempt-transcript.js';
import { getLogger } from '../../../logger.js';
import type { ApprovalEffect } from '../../../platform/core/agent-approvals/executors.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { crLogCursorText, parseCrLogCursor } from '../../core/agent-interface/CrLogSource.port.js';
import { intakeDiagnostics } from '../../core/agent-interface/diagnostics.js';
import { intakePolicy } from '../../core/next-actions/intake.js';
import {
  getIntakeActions,
  IntakeActionError,
  type IntakeExplained,
  type IntakeFacts,
  type IntakeRunAnchor,
} from '../../core/ports/IntakeActions.port.js';
import { draftFromAttachment } from '../intake/draft-from-attachment.js';
import { type ActOutcome, type ActTool, actTool, type Gathered } from './act-tools.js';

// ── what every intake tool reads ────────────────────────────────────────────

// Intake's refusal as the route answers it; anything else unchanged.
function httpOf(error: unknown): unknown {
  if (error instanceof IntakeActionError) {
    return new HttpError(error.status, error.code, error.message, error.details, { cause: error });
  }
  return error;
}

async function readIntake(intakeId: string, customerId: string): Promise<IntakeFacts> {
  try {
    return await getIntakeActions().read(intakeId, customerId);
  } catch (error) {
    throw httpOf(error);
  }
}

// The fingerprint of an act on an intake.
function intakeFingerprint(intake: IntakeFacts) {
  return {
    intakeId: intake.id,
    status: intake.status,
    latestVersion: intake.latestVersion,
    submittedVersion: intake.submittedVersion,
    waiting: [...intake.waiting],
  };
}

async function gatherIntake({
  intakeId,
  customerId,
}: {
  intakeId: string;
  customerId: string;
}): Promise<Gathered> {
  const intake = await readIntake(intakeId, customerId);
  return {
    subject: { kind: 'work_item', id: intake.workItemId },
    facts: { customerId, ...intakeFingerprint(intake) },
    policyFacts: { cr: null },
  };
}

// The work item, when it is the customer's; 404 otherwise.
async function workItemOf(customerId: string, workItemId: string, viewer: Viewer) {
  const item = await getWorkItemReader().get(customerId, workItemId, viewer);
  if (item === null) {
    throw new HttpError(404, 'NOT_FOUND', `No work item ${workItemId} in customer ${customerId}`);
  }
  return item;
}

// Runs an intake operation; its refusal is the act's `refused`, nothing done.
async function intakeAct(says: string, run: () => Promise<unknown>): Promise<ActOutcome> {
  try {
    const output = (await run()) ?? null;
    return { status: 'done', says, output };
  } catch (error) {
    if (error instanceof IntakeActionError) {
      return {
        status: 'refused',
        says: `Refused (${error.code}): ${error.message}. Nothing was done.`,
        output: { code: error.code, status: error.status, details: error.details ?? null },
      };
    }
    throw error;
  }
}

const intakeTool = <S extends z.ZodObject>(definition: {
  name: Parameters<typeof actTool>[0]['name'];
  description: string;
  input: S;
  act(args: z.infer<S> & { intakeId: string; customerId: string }, by: string): Promise<ActOutcome>;
  describe(args: z.infer<S> & { intakeId: string; customerId: string }): string;
}): ActTool =>
  actTool({
    name: definition.name,
    description: definition.description,
    input: definition.input,
    gather: (_system, args) => gatherIntake(args as { intakeId: string; customerId: string }),
    act: (args, { by }) =>
      definition.act(args as z.infer<S> & { intakeId: string; customerId: string }, actorId(by)),
    describe: (args) =>
      definition.describe(args as z.infer<S> & { intakeId: string; customerId: string }),
  });

const GATED = 'Always needs a person’s approval; answered `needs_approval` with the link.';

// ── intake_create ───────────────────────────────────────────────────────────

const intakeCreate = actTool({
  name: 'intake_create',
  description: `Ask the operator to start change request intake on a work item: the analyst reads it and proposes the change requests (\`purpose: rework\` reworks an Epic's plan, with \`reworkReason\`). ${GATED}`,
  input: intakeCreateInputSchema,
  async gather(_system, { customerId, workItemId, purpose }, viewer: Viewer): Promise<Gathered> {
    const item = await workItemOf(customerId, workItemId, viewer);
    return {
      subject: { kind: 'work_item', id: workItemId },
      facts: {
        customerId,
        workItemId,
        purpose,
        workItemStatus: item.status,
        workItemUpdatedAt: item.updatedAt,
      },
      policyFacts: { cr: null },
    };
  },
  act: ({ customerId, workItemId, purpose, reworkReason }, { by }) =>
    intakeAct('The intake is started.', () =>
      getIntakeActions().start(customerId, workItemId, actorId(by), {
        purpose,
        ...(reworkReason !== undefined && { reason: reworkReason }),
      }),
    ),
  // Done when the customer's newest intake of the work item was started at or after the request
  // was made: the start went through before its outcome was recorded.
  async effectOf({ customerId, workItemId }, execution): Promise<ApprovalEffect> {
    const latest = await getIntakeActions().latestFor(customerId, workItemId);
    if (latest === null || new Date(latest.createdAt) < execution.request.createdAt) {
      return { status: 'not_done' };
    }
    return {
      status: 'done',
      output: { status: 'done', says: 'The intake is started.', output: latest },
    };
  },
  describe: ({ workItemId, purpose }) => `Start a ${purpose} intake on work item ${workItemId}.`,
});

// ── the acts on one intake ──────────────────────────────────────────────────

const intakeAnswer = intakeTool({
  name: 'intake_answer',
  description: `Ask the operator to answer the intake's waiting batch of questions (\`answers\`: each an option, words, or the recommendation), or to change one earlier answer (\`change\`). ${GATED}`,
  input: intakeAnswerInputSchema,
  act: ({ intakeId, customerId, answers, change }, by) =>
    intakeAct(
      change === undefined ? 'The batch is answered.' : `Answer ${change.questionId} is changed.`,
      () =>
        change === undefined
          ? getIntakeActions().answer(intakeId, customerId, answers ?? [], by)
          : getIntakeActions().changeAnswer(
              intakeId,
              customerId,
              change.questionId,
              change.answer,
              by,
            ),
    ),
  describe: ({ intakeId, answers, change }) =>
    change === undefined
      ? `Answer ${(answers ?? []).map((a) => a.questionId).join(', ')} of intake ${intakeId}.`
      : `Change the answer to ${change.questionId} of intake ${intakeId}.`,
});

const intakeComment = intakeTool({
  name: 'intake_comment',
  description: `Ask the operator to comment on a part of the intake's proposal (\`anchor\`: 'C1.scope', 'decisions.D5', 'understood'). ${GATED}`,
  input: intakeCommentInputSchema,
  act: ({ intakeId, customerId, anchor, text }, by) =>
    intakeAct('The comment is added.', () =>
      getIntakeActions().comment(intakeId, customerId, anchor, text, by),
    ),
  describe: ({ intakeId, anchor }) => `Comment on ${anchor} of intake ${intakeId}.`,
});

const intakeMessage = intakeTool({
  name: 'intake_message',
  description: `Ask the operator to send a message to the intake's hosted session. ${GATED}`,
  input: intakeMessageInputSchema,
  act: ({ intakeId, customerId, text }, by) =>
    intakeAct('The message is sent.', () =>
      getIntakeActions().message(intakeId, customerId, text, by),
    ),
  describe: ({ intakeId }) => `Send a message to intake ${intakeId}.`,
});

const intakeSkip = intakeTool({
  name: 'intake_skip',
  description: `Ask the operator to skip the intake's waiting batch of questions, with a word to the analyst. ${GATED}`,
  input: intakeSkipInputSchema,
  act: ({ intakeId, customerId, text }, by) =>
    intakeAct('The batch is skipped.', () =>
      getIntakeActions().skip(intakeId, customerId, text, by),
    ),
  describe: ({ intakeId }) => `Skip the waiting questions of intake ${intakeId}.`,
});

const intakeApprove = intakeTool({
  name: 'intake_approve',
  description: `Ask the operator to approve the intake's submitted proposal (\`version\`: its submittedVersion, from \`intake_read\`): it creates the change requests it proposes. ${GATED}`,
  input: intakeApproveInputSchema,
  act: ({ intakeId, customerId, version, titles }, by) =>
    intakeAct(`Version ${String(version)} is approved; its change requests are created.`, () =>
      getIntakeActions().approve(
        intakeId,
        customerId,
        { version, ...(titles !== undefined && { titles }) },
        by,
      ),
    ),
  describe: ({ intakeId, version }) =>
    `Approve version ${String(version)} of intake ${intakeId}, creating its change requests.`,
});

const intakeContinueAsEpic = intakeTool({
  name: 'intake_continue_as_epic',
  description: `Ask the operator to let an intake whose verdict is \`needs_epic\` go on as an Epic. ${GATED}`,
  input: intakeOnlyInputSchema,
  act: ({ intakeId, customerId }, by) =>
    intakeAct('It goes on as an Epic.', () =>
      getIntakeActions().continueAsEpic(intakeId, customerId, by),
    ),
  describe: ({ intakeId }) => `Continue intake ${intakeId} as an Epic.`,
});

const intakeClose = intakeTool({
  name: 'intake_close',
  description: `Ask the operator to close a submitted intake that will not proceed. ${GATED}`,
  input: intakeOnlyInputSchema,
  act: ({ intakeId, customerId }, by) =>
    intakeAct('The intake is closed.', () => getIntakeActions().close(intakeId, customerId, by)),
  describe: ({ intakeId }) => `Close intake ${intakeId}.`,
});

const intakeCancel = intakeTool({
  name: 'intake_cancel',
  description: `Ask the operator to cancel an open intake. ${GATED}`,
  input: intakeOnlyInputSchema,
  act: ({ intakeId, customerId }, by) =>
    intakeAct('The intake is cancelled.', () =>
      getIntakeActions().cancel(intakeId, customerId, by),
    ),
  describe: ({ intakeId }) => `Cancel intake ${intakeId}.`,
});

const intakeResume = intakeTool({
  name: 'intake_resume',
  description: `Ask the operator to open the intake's parked hosted session again. ${GATED}`,
  input: intakeOnlyInputSchema,
  act: ({ intakeId, customerId }, by) =>
    intakeAct('The session is open again.', () =>
      getIntakeActions().resume(intakeId, customerId, by),
    ),
  describe: ({ intakeId }) => `Resume the parked session of intake ${intakeId}.`,
});

// ── _plans/intake-reruns-and-ask-about-intake.md, 5.2 ───────────────────────

const intakeRerun = intakeTool({
  name: 'intake_rerun',
  description: `Ask the operator to run the analyst again on an intake left drafting, reading or failed with nothing running (\`explain_intake\` says when): it goes again, told what the owner wrote since its last submission. Refused RUN_LIVE while a run is working, NOT_RERUNNABLE in any other status. ${GATED}`,
  input: intakeOnlyInputSchema,
  act: ({ intakeId, customerId }, by) =>
    intakeAct('The analyst runs again.', () => getIntakeActions().rerun(intakeId, customerId, by)),
  describe: ({ intakeId }) => `Run the analyst again on intake ${intakeId}.`,
});

const intakeDecideShape = intakeTool({
  name: 'intake_decide_shape',
  description: `Ask the operator to decide the intake's shape, as the person's call — \`one\` change request, or an \`epic\` — whatever the analyst's verdict suggested: it is recorded as the owner's decision (D-shape), binding on the analyst, and the analyst runs again told so. \`epic\` does not make the work item an Epic: that is \`intake_continue_as_epic\`. ${GATED}`,
  input: intakeDecideShapeInputSchema,
  act: ({ intakeId, customerId, shape }, by) =>
    intakeAct(
      shape === 'one'
        ? 'The owner decided one change request; the analyst runs again.'
        : 'The owner decided an Epic; the analyst runs again.',
      () => getIntakeActions().decideShape(intakeId, customerId, shape, by),
    ),
  describe: ({ intakeId, shape }) =>
    `Decide the shape of intake ${intakeId}: ${shape === 'one' ? 'one change request' : 'an Epic'}, and run the analyst again.`,
});

// The restart's work item, read from the intake it names.
async function restartedWorkItem(intakeId: string, customerId: string): Promise<string> {
  const intake = await readIntake(intakeId, customerId);
  return intake.workItemId;
}

const intakeRestart = actTool({
  name: 'intake_restart',
  description: `Ask the operator to start over: cancel this intake (a headless run still going is stopped; anything it submits later is kept as a version and moves nothing) and start a new one on the same work item, its carried decisions and the owner's shape kept, with \`message\` as the owner's first word to the new analyst. One act for \`intake_cancel\` and \`intake_create\`. On an intake already cancelled, closed or failed it only starts the new one — what an interrupted restart is recovered with. Refused SUPERSEDED when a newer intake of the work item exists. ${GATED}`,
  input: intakeRestartInputSchema,
  gather: (_system, args) => gatherIntake(args),
  act: ({ intakeId, customerId, message }, { by }) =>
    intakeAct('The intake is cancelled and a new one is started.', () =>
      getIntakeActions().restart(intakeId, customerId, actorId(by), {
        ...(message !== undefined && { message }),
      }),
    ),
  // Done when the work item's newest intake was started at or after the request and is not this
  // one: the restart went through before its outcome was recorded.
  async effectOf({ intakeId, customerId }, execution): Promise<ApprovalEffect> {
    const workItemId = await restartedWorkItem(intakeId, customerId);
    const latest = await getIntakeActions().latestFor(customerId, workItemId);
    if (
      latest === null ||
      latest.id === intakeId ||
      new Date(latest.createdAt) < execution.request.createdAt
    ) {
      return { status: 'not_done' };
    }
    return {
      status: 'done',
      output: {
        status: 'done',
        says: 'The intake is cancelled and a new one is started.',
        output: { started: latest },
      },
    };
  },
  describe: ({ intakeId, message }) =>
    `Cancel intake ${intakeId} and start a new one on its work item${message === undefined ? '' : ', with a first message'}.`,
});

// ── draft_from_attachment ───────────────────────────────────────────────────

const draftFromAttachmentTool = actTool({
  name: 'draft_from_attachment',
  description: `Ask the operator to draft a request's text from a file attached for a work item (\`draft: true\` spends a model call; \`false\` answers the planned note). It stores nothing: the draft is the approved request's output. ${GATED}`,
  input: draftFromAttachmentInputSchema,
  async gather(
    _system,
    { customerId, workItemId, attachmentId },
    viewer: Viewer,
  ): Promise<Gathered> {
    await workItemOf(customerId, workItemId, viewer);
    const file = await getAttachments().get(attachmentId);
    if (file?.customerId !== customerId) {
      throw new HttpError(
        404,
        'NOT_FOUND',
        `No attachment ${attachmentId} in customer ${customerId}`,
      );
    }
    return {
      subject: { kind: 'work_item', id: workItemId },
      facts: { customerId, workItemId, attachmentId, sha256: file.sha256 },
      policyFacts: { cr: null },
    };
  },
  async act({ customerId, attachmentId, draft }): Promise<ActOutcome> {
    const drafted = await draftFromAttachment({ customerId, attachmentId, draft });
    if (drafted === null) {
      return {
        status: 'refused',
        says: `No attachment ${attachmentId} in customer ${customerId}; nothing was drafted.`,
        output: null,
      };
    }
    return { status: 'done', says: 'The request is drafted from the file.', output: drafted };
  },
  describe: ({ attachmentId, workItemId, draft }) =>
    `Draft a request from attachment ${attachmentId} for work item ${workItemId}${draft ? ' (a model call)' : ''}.`,
});

// By name, as `tools.ts` lists them.
export const INTAKE_TOOLS = {
  intake_create: intakeCreate,
  intake_answer: intakeAnswer,
  intake_comment: intakeComment,
  intake_message: intakeMessage,
  intake_skip: intakeSkip,
  intake_approve: intakeApprove,
  intake_continue_as_epic: intakeContinueAsEpic,
  intake_close: intakeClose,
  intake_cancel: intakeCancel,
  intake_resume: intakeResume,
  intake_rerun: intakeRerun,
  intake_decide_shape: intakeDecideShape,
  intake_restart: intakeRestart,
  draft_from_attachment: draftFromAttachmentTool,
} as const satisfies Record<string, ActTool>;

// ── the reads ───────────────────────────────────────────────────────────────

export async function intakeRead(
  _caller: ToolCaller,
  { intakeId, customerId }: z.infer<typeof intakeReadInputSchema>,
): Promise<IntakeReadResult> {
  const intake = await readIntake(intakeId, customerId);
  const waiting = intake.waiting.length === 0 ? '' : `; waiting on ${intake.waiting.join(', ')}`;
  const submitted =
    intake.submittedVersion === null
      ? 'nothing submitted'
      : `version ${String(intake.submittedVersion)} submitted`;
  const verdict = intake.verdict === null ? '' : `, verdict ${intake.verdict}`;
  return {
    says: `Intake ${String(intake.number)} of ${intake.workItemRef} is ${intake.status} (${submitted}${verdict})${waiting}.`,
    intake: { ...intake, waiting: [...intake.waiting] },
  };
}

export async function intakeBehind(
  _caller: ToolCaller,
  { intakeId, customerId }: z.infer<typeof intakeBehindInputSchema>,
): Promise<IntakeBehindResult> {
  let repositories: { repositoryId: string; commits: number }[];
  try {
    repositories = await getIntakeActions().behind(intakeId, customerId);
  } catch (error) {
    throw httpOf(error);
  }
  const moved = repositories.filter((r) => r.commits > 0);
  return {
    says:
      moved.length === 0
        ? 'No pinned repository has moved since the intake read it.'
        : moved.map((r) => `${r.repositoryId} is ${String(r.commits)} commits ahead`).join('; '),
    repositories,
  };
}

// ── explain_intake ──────────────────────────────────────────────────────────

const RUN_WORDS: Record<IntakeExplained['run']['state'], string> = {
  queued: 'a run is waiting for a worker',
  running: 'the analyst is working',
  unresponsive: 'its run stopped making progress',
  closed: 'nothing is running',
  unavailable: 'whether a run is live could not be read',
};

// What to do next, naming a tool; null while it is working or once it is over. The intake
// subject's first offer that moves it (`intakePolicy`, _plans/next-actions.md 7.4) — Cancel is never
// what is next — worded for the tool that sends it.
const TOOL_OF_KIND: Record<string, string> = {
  answer: 'intake_answer',
  skip: 'intake_skip',
  approve: 'intake_approve',
  decide_shape: 'intake_decide_shape',
  continue_as_epic: 'intake_continue_as_epic',
  close: 'intake_close',
  rerun: 'intake_rerun',
  restart: 'intake_restart',
};

export function nextOfIntake(explained: IntakeExplained): ExplainIntakeResult['next'] {
  const { facts, run } = explained;
  const kind = intakePolicy({ customerId: facts.customerId, explained }).find(
    (k) => k !== 'cancel',
  );
  const tool = kind === undefined ? undefined : new Map(Object.entries(TOOL_OF_KIND)).get(kind);
  if (kind === undefined || tool === undefined) return null;
  return { tool, why: whyOf(kind, explained, facts.status, run.state) };
}

function whyOf(
  kind: string,
  explained: IntakeExplained,
  status: IntakeExplained['facts']['status'],
  runState: IntakeExplained['run']['state'],
): string {
  const { facts } = explained;
  switch (kind) {
    case 'answer': {
      return `The analyst asks ${facts.waiting.join(', ')}: answer them (or intake_skip).`;
    }
    case 'restart': {
      return 'It is cancelled: start a new one on its work item.';
    }
    case 'rerun': {
      if (status === 'failed')
        return `Its last run failed (${explained.failureReason ?? 'no reason kept'}): run the analyst again, or intake_restart to start over.`;
      // eslint-disable-next-line security/detect-object-injection -- run-state union key into a literal map
      return `It is ${status} and ${RUN_WORDS[runState]}: run the analyst again.`;
    }
    case 'approve': {
      return `Version ${String(facts.submittedVersion)} proposes ${String(explained.proposedChangeRequests ?? 0)} change request(s): approve it with that version.`;
    }
    case 'continue_as_epic': {
      return 'The owner decided an Epic: make the work item an Epic (convert_to_epic) and go on as one.';
    }
    case 'decide_shape': {
      return 'The analyst suggests an Epic; the shape is the person’s call: `shape: one` keeps it as one change request and runs the analyst again, or intake_continue_as_epic goes on as an Epic.';
    }
    default: {
      return `The verdict is ${facts.verdict ?? 'none'}: close it, or intake_comment to ask the analyst again.`;
    }
  }
}

const shapeName = (shape: 'one' | 'epic'): string =>
  shape === 'one' ? 'one change request' : 'an Epic';

export async function explainIntake(
  _caller: ToolCaller,
  { intakeId, customerId }: z.infer<typeof explainIntakeInputSchema>,
): Promise<ExplainIntakeResult> {
  let explained: IntakeExplained;
  try {
    explained = await getIntakeActions().explain(intakeId, customerId);
  } catch (error) {
    throw httpOf(error);
  }
  const { facts, run } = explained;
  const next = nextOfIntake(explained);
  const verdict = facts.verdict === null ? '' : `, verdict ${facts.verdict}`;
  const shape =
    explained.ownerShape === null ? '' : ` The owner decided ${shapeName(explained.ownerShape)}.`;
  const writes =
    explained.writesSinceSubmission.length === 0
      ? ''
      : ` The owner wrote ${String(explained.writesSinceSubmission.length)} time(s) since the last submission.`;
  const then = next === null ? '' : ` Next: ${next.tool} — ${next.why}`;
  return {
    says: `Intake ${String(facts.number)} of ${facts.workItemRef} (${facts.mode}) is ${facts.status}${verdict}; ${RUN_WORDS[run.state]}.${shape}${writes}${then}`,
    intake: { ...facts, waiting: [...facts.waiting] },
    run,
    verdictReason: explained.verdictReason,
    proposedChangeRequests: explained.proposedChangeRequests,
    ownerShape: explained.ownerShape,
    submittedAt: explained.submittedAt,
    writesSinceSubmission: explained.writesSinceSubmission,
    questionsWaiting: explained.questionsWaiting,
    failureReason: explained.failureReason,
    next,
  };
}

// ── intake_proposal ─────────────────────────────────────────────────────────

const changedClause = (changed: readonly string[]): string =>
  changed.length === 0 ? '' : `, changed: ${changed.join(', ')}`;

export async function intakeProposal(
  _caller: ToolCaller,
  { intakeId, customerId, version }: z.infer<typeof intakeProposalInputSchema>,
): Promise<IntakeProposalResult> {
  let found: Awaited<ReturnType<ReturnType<typeof getIntakeActions>['proposal']>>;
  try {
    found = await getIntakeActions().proposal(intakeId, customerId, version);
  } catch (error) {
    throw httpOf(error);
  }
  if (found === null) {
    return {
      says:
        version === undefined
          ? 'The intake has no proposal yet.'
          : `The intake has no version ${String(version)}.`,
      intakeId,
      version: null,
    };
  }
  return {
    says: `Version ${String(found.version)} (${found.submitted ? 'submitted' : 'a draft'}, ${found.createdAt})${changedClause(found.changed)}.`,
    intakeId,
    version: found,
  };
}

// ── intake_logs ─────────────────────────────────────────────────────────────

type IntakeLogsInput = Omit<z.infer<typeof intakeLogsInputSchema>, 'level' | 'narrative'> &
  Partial<Pick<z.infer<typeof intakeLogsInputSchema>, 'level' | 'narrative'>>;

export async function intakeLogs(
  _caller: ToolCaller,
  {
    intakeId,
    customerId,
    sinceMinutes,
    limit,
    level = 'warn',
    narrative = false,
    after,
  }: IntakeLogsInput,
): Promise<IntakeLogsResult> {
  const intake = await readIntake(intakeId, customerId);
  const cursor = after === undefined ? undefined : parseCrLogCursor(after);
  if (cursor === null) {
    throw new HttpError(
      400,
      'INVALID_CURSOR',
      '`after` is the `next` an intake_logs read returned.',
    );
  }
  const read = await intakeDiagnostics(
    { id: intake.id, createdAt: new Date(intake.createdAt) },
    {
      ...(sinceMinutes !== undefined && { sinceMinutes }),
      limit,
      level,
      narrative,
      ...(cursor !== undefined && { after: cursor }),
    },
  );
  if (!read.available) {
    return {
      says: `Its logs could not be read: ${read.reason}.`,
      intakeId,
      status: 'unavailable',
      reason: read.reason,
      from: null,
      to: null,
      windowCappedBy: null,
      lines: [],
      shortenedLines: 0,
      groups: [],
      groupsFolded: 0,
      groupsOmitted: 0,
      next: null,
    };
  }
  const next = read.next === null ? null : crLogCursorText(read.next);
  const more =
    next === null ? '' : ` More follow: pass \`after: "${next}"\` with the same arguments.`;
  return {
    says: `${String(read.lines.length)} lines at ${level}${narrative ? ' with its audit lines' : ''} and worse, ${String(read.groups.length)} groups, from ${read.from.toISOString()} to ${read.to.toISOString()}.${more}`,
    intakeId,
    status: next === null ? 'ok' : 'truncated',
    reason: null,
    from: read.from.toISOString(),
    to: read.to.toISOString(),
    windowCappedBy: read.windowCappedBy,
    lines: read.lines,
    shortenedLines: read.shortenedLines,
    groups: read.groups,
    groupsFolded: read.groupsFolded,
    groupsOmitted: read.groupsOmitted,
    next,
  };
}

// ── intake_transcript ───────────────────────────────────────────────────────

// The analyst's turns: a hosted intake's live session transcript while one is open, else the turns
// its runs recorded under its owner — a headless pass records its turns when it ends, so a live
// headless run shows the passes before it. Reading it is audited as `cr_transcript` is.
export async function intakeTranscript(
  caller: ToolCaller,
  { intakeId, customerId, limit }: z.infer<typeof intakeTranscriptInputSchema>,
): Promise<IntakeTranscriptResult> {
  let anchor: IntakeRunAnchor;
  try {
    anchor = await getIntakeActions().runAnchor(intakeId, customerId);
  } catch (error) {
    throw httpOf(error);
  }
  getLogger().info(
    {
      intakeId,
      customerId,
      action: 'read_intake_transcript',
      caller: actorId(caller),
      allowed: true,
    },
    'agent_trace.access',
  );
  const { entries, source } = await transcriptEntriesOf(anchor);
  const shown = entries.length > limit ? `, the newest ${String(limit)} returned` : '';
  return {
    // eslint-disable-next-line security/detect-object-injection -- `source` is a TranscriptSource, the table's own keys
    says: `${String(entries.length)} entries (${SOURCE_WORDS[source]})${shown}.${liveNote(anchor.live, source)}`,
    intakeId,
    mode: anchor.mode,
    live: anchor.live,
    source,
    total: entries.length,
    entries: entries.slice(-limit),
  };
}

type TranscriptEntry = IntakeTranscriptResult['entries'][number];
type TranscriptSource = IntakeTranscriptResult['source'];

const SOURCE_WORDS: Record<TranscriptSource, string> = {
  session: 'its live session',
  recorded: 'recorded by its runs',
  none: 'none recorded yet',
};

function liveNote(live: boolean, source: TranscriptSource): string {
  if (!live) return '';
  if (source === 'session') return ' A run is live.';
  return ' A run is live: a headless pass records its turns when it ends, so these are the passes before it (intake_logs at info has the live run).';
}

async function transcriptEntriesOf(anchor: IntakeRunAnchor): Promise<{
  entries: TranscriptEntry[];
  source: TranscriptSource;
}> {
  if (anchor.sessionKey !== null && anchor.live) {
    const read = await readHostedSessionTranscript(anchor.sessionKey);
    if (read.unreadable === null) {
      return {
        source: 'session',
        entries: read.entries.map((e) => ({
          at: e.at,
          role: e.role,
          text: e.text,
          tools: e.toolCalls.map((c) => c.name),
        })),
      };
    }
  }
  const turns = await getAgentTraceRepository().listTurnsByOwner(
    anchor.owner.feature,
    anchor.owner.id,
  );
  return {
    source: turns.length > 0 ? 'recorded' : 'none',
    entries: turns.map((t) => ({
      at: t.startedAt,
      role: t.role,
      text: t.text,
      tools: t.toolCalls.map((c) => c.name),
    })),
  };
}

// ── intake_list ─────────────────────────────────────────────────────────────

const verdictClause = (verdict: string | null): string => (verdict === null ? '' : ` (${verdict})`);

export async function intakeList(
  _caller: ToolCaller,
  { customerId, workItemId }: z.infer<typeof intakeListInputSchema>,
): Promise<IntakeListResult> {
  let intakes: IntakeFacts[];
  try {
    intakes = await getIntakeActions().list(customerId, workItemId);
  } catch (error) {
    throw httpOf(error);
  }
  const words = intakes.map(
    (i) => `intake ${String(i.number)} ${i.status}${verdictClause(i.verdict)}`,
  );
  return {
    says: intakes.length === 0 ? 'The work item has no intake.' : `${words.join('; ')}.`,
    workItemId,
    intakes: intakes.map((i) => ({ ...i, waiting: [...i.waiting] })),
  };
}

// The reads, as `tools.ts` lists them beside the read tools.
export const INTAKE_READ_TOOLS = {
  intake_read: {
    description:
      'One intake of a customer as the intake tools act on it: its status, its verdict, the version submitted and the newest, and the question ids of the batch waiting for an answer. Changes nothing.',
    run: intakeRead,
  },
  intake_behind: {
    description:
      'How far each repository the intake pinned has moved on its default branch since the intake read it. Changes nothing.',
    run: intakeBehind,
  },
  explain_intake: {
    description:
      'One intake put together — the first read for an intake that is stuck: its status and mode, whether a run is live (and an unresponsive one), the verdict and its reasons, the owner’s shape decision, the submitted version and the owner’s writes since it, the questions waiting, why it failed — and a next action naming a tool (`intake_rerun` for one left with nothing running). Changes nothing.',
    run: explainIntake,
  },
  intake_proposal: {
    description:
      'One proposal version of an intake whole (`version` left out: the newest, a draft or submitted): its change requests, decisions, verdict, and what changed from the version before. Changes nothing.',
    run: intakeProposal,
  },
  intake_logs: {
    description:
      'An intake’s log lines across the api and the worker — every line of its runs carries its id — in time order from its start (at least the last hour), grouped, as `cr_logs` reads a change request’s. Default warn and error lines; `level: "info"` reads the run’s story, `narrative: true` merges its audit lines in. A result stops at a size budget: pass `next` as `after` (same arguments) to read on. Changes nothing.',
    run: intakeLogs,
  },
  intake_transcript: {
    description:
      'What the analyst did: a hosted intake’s live session transcript while it is open, else the turns its runs recorded (a headless pass records its turns when it ends) — each with when, the role, its words and the tools it called. The newest `limit`, oldest first. Reading it is audited. Changes nothing.',
    run: intakeTranscript,
  },
  intake_list: {
    description:
      'A work item’s intakes, newest first, each with its id, number, status, verdict and versions: the ids the other intake tools take. Changes nothing.',
    run: intakeList,
  },
};
