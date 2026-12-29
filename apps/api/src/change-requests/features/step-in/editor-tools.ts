import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import type { StepInRow } from '../../core/ports/StepIns.port.js';
import { getStepInService } from '../../core/step-in/StepInService.js';
import { httpErrorOf, stepInWire } from './step-in.routes.js';

async function orStepInHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw httpErrorOf(error);
  }
}

const changed = async (run: () => Promise<StepInRow>) => stepInWire(await orStepInHttp(run));

export const STEP_IN_TOOLS = {
  step_in_open: {
    effect: 'act',
    description:
      'Step into a running headless step (`activityRecordId`). `mode: steer` stops it at its next tool call so you can talk with its own session; `copy` asks a copy while it keeps running. Talk with it on the change request’s page; step_in_carry_on hands the step back with a message. step_in_offer says which modes the run takes.',
    run: (by, { changeRequestId, ...body }) =>
      orStepInHttp(() => getStepInService().request(changeRequestId, body, by.sub)),
  },
  step_ins_list: {
    effect: 'read',
    description:
      'The step-ins of a change request, oldest first; without `changeRequestId`, your own that are still open.',
    run: async (by, { changeRequestId }, viewer) => {
      const rows = await orStepInHttp(() =>
        changeRequestId === undefined
          ? getStepInService().listOpenBy(by.sub, viewer)
          : getStepInService().listForChangeRequest(changeRequestId),
      );
      return { stepIns: rows.map((row) => stepInWire(row)) };
    },
  },
  step_in_offer: {
    effect: 'read',
    description:
      'What you may do with a run (`activityRecordId`): step in, ask a copy, talk with it once stopped — or why not.',
    run: (_by, { changeRequestId, activityRecordId }) =>
      orStepInHttp(() => getStepInService().offerFor(changeRequestId, activityRecordId)),
  },
  step_in_note: {
    effect: 'act',
    description: 'Give the running step a note (`text`) from the copy of it you are asking.',
    run: (by, { stepInId, text }) => changed(() => getStepInService().note(stepInId, text, by.sub)),
  },
  step_in_carry_on: {
    effect: 'act',
    description:
      'Hand a step you stopped back to its run, which carries on from there, with an optional `message` it reads first.',
    run: (by, { stepInId, message }) =>
      changed(() =>
        getStepInService().carryOn(stepInId, message === undefined ? {} : { message }, by.sub),
      ),
  },
  step_in_close: {
    effect: 'act',
    description: 'Close a copy of a run you asked questions of. The run itself is not touched.',
    run: (by, { stepInId }) => changed(() => getStepInService().closeCopy(stepInId, by.sub)),
  },
  step_in_delete: {
    effect: 'act',
    description: 'Withdraw a step-in that has not stopped the run yet.',
    run: (by, { stepInId }) => changed(() => getStepInService().withdraw(stepInId, by.sub)),
  },
} as const satisfies Partial<EditorTools>;
