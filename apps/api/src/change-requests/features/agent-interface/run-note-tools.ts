// `note_to_run` (_plans/agent-cr-wait-note-and-step-handoff.md 2.5): a note from whoever manages
// the change request to the step running now, read at its next tool call — a correction instead
// of letting the step fail and redoing it. Built with `checked(...)` like `redo_from_step`, and
// gated (`GATED_TOOL_NAMES`): a note steers the run, so a person approves it first.
//
// `gather` names the running attempt in the approval's facts; `act` sends the note to that
// attempt only (`StepInService.noteToRun`, bound), so a note approved after the run moved on is
// refused STALE rather than sent to another step. The push is the copy's note's own
// (`StepInService`), audited `cr.stepped_in` `note_sent` with the caller.

import { noteToRunInputSchema } from '@rogo/api-schemas';

import { ApprovalStaleError } from '../../../platform/core/agent-approvals/executors.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getStepInService,
  type RunningAttempt,
  StepInRefusedError,
} from '../../core/step-in/StepInService.js';
import type { ActOutcome, ActTool } from './act-tools.js';
import { changeRequestOf, checked, factsOfCr, refusalOf, subjectOf } from './ticket-tools.js';

// The words the run is told the note is from: a System's name when the caller carries it. An
// approved request's System is rebuilt from its id (its name is that id), so it says none.
function nameOf(caller: ToolCaller): string | undefined {
  return caller.kind === 'system' && caller.name !== caller.systemId ? caller.name : undefined;
}

function noRun(changeRequestId: string): HttpError {
  return new HttpError(
    409,
    'NOT_RUNNING',
    `No headless step of change request ${changeRequestId} is running: the note has nowhere to go.`,
    undefined,
    { retriable: false, remediation: 'cr_wait for the next step, then note it' },
  );
}

function sent(target: RunningAttempt): ActOutcome {
  return {
    status: 'done',
    says: `The note went to ${target.activityType} (attempt ${target.activityRecordId}); it reads it at its next tool call.`,
    output: {
      activityRecordId: target.activityRecordId,
      activityType: target.activityType,
      stepKey: target.stepKey,
    },
  };
}

// A step-in refusal at act time: a run that moved on is STALE (nothing sent); every other is
// `refused` with its code.
function refusedNote(error: StepInRefusedError, activityRecordId: string): ActOutcome {
  if (error.code === 'STALE') {
    throw new ApprovalStaleError(
      { activityRecordId },
      { activityRecordId: null },
      `${error.message}.`,
    );
  }
  return { status: 'refused', says: `${error.message}.`, output: null, refusal: error.code };
}

const noteToRun = checked(
  {
    name: 'note_to_run',
    description:
      'Send a note to the step running now on a change request — a correction it reads at its next tool call, instead of letting it fail and redoing it. Goes to the running headless attempt (a panel’s consolidator, never a member); refused when nothing runs, a person has stepped into it, or its harness takes no note. Always asks a person first (your editor asks you before it runs); approved after that step moved on, it is STALE and nothing is sent.',
    input: noteToRunInputSchema,
    async gather(_system, args, viewer: Viewer) {
      const cr = await changeRequestOf(args.changeRequestId);
      const target = await getStepInService().runningAttempt(cr.id);
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          activityRecordId: target?.activityRecordId ?? null,
          activityType: target?.activityType ?? null,
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act(args, context) {
      const recordId = context.gathered.facts['activityRecordId'];
      if (typeof recordId !== 'string') {
        return { status: 'refused', says: noRun(args.changeRequestId).message, output: null };
      }
      const byName = nameOf(context.by);
      try {
        const target = await getStepInService().noteToRun(args.changeRequestId, {
          activityRecordId: recordId,
          text: args.text,
          by: actorId(context.by),
          ...(byName !== undefined && { byName }),
          bound: true,
        });
        return sent(target);
      } catch (error) {
        if (error instanceof StepInRefusedError) return refusedNote(error, recordId);
        return refusalOf(error);
      }
    },
    describe: (args, facts) => {
      const step = facts['activityType'];
      return `Send a note to ${typeof step === 'string' ? step : 'the running step'} of change request ${args.changeRequestId}: “${args.text}”`;
    },
  },
  async (_system, { changeRequestId }) => {
    const target = await getStepInService().runningAttempt(changeRequestId);
    if (target === null) throw noRun(changeRequestId);
  },
);

export const RUN_NOTE_TOOLS = {
  note_to_run: noteToRun,
} as const satisfies Record<string, ActTool>;
