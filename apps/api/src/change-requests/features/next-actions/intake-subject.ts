// An intake as a registered next-actions subject (_plans/next-actions.md 7.1): its reader
// (`IntakeActions.explain`) and one executor per kind through the `intake_*` services the
// intake tools and pages call, injected (`IntakeActions`) so the contract spec fakes them. Each
// executor is fenced on the intake's version. The pure parts are `core/next-actions/intake.ts`.

import { errorMessage } from '@rogo/api-schemas/primitives';

import { DomainError } from '../../../shared/core/domain/errors.js';
import {
  type ExecuteInput,
  type ExecuteOutcome,
  fencedExecutor,
  type Sent,
  type SubjectRegistration,
} from '../../../shared/core/next-actions/index.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  INTAKE_CATALOG,
  INTAKE_KINDS,
  INTAKE_SUBJECT,
  type IntakeKind,
  type IntakeState,
  intakeConsequence,
  intakePolicy,
  intakeRefOf,
  intakeVersionOf,
} from '../../core/next-actions/intake.js';
import { getIntakeActions, type IntakeActions } from '../../core/ports/IntakeActions.port.js';

async function readIntake(actions: IntakeActions, id: string): Promise<IntakeState | null> {
  const ref = intakeRefOf(id);
  if (ref === null) return null;
  try {
    return {
      customerId: ref.customerId,
      explained: await actions.explain(ref.intakeId, ref.customerId),
    };
  } catch (error) {
    if (error instanceof DomainError || error instanceof HttpError) return null;
    throw error;
  }
}

// An intake action's own refusal is a refusal; anything else is a failure.
async function refusedOn(send: () => Promise<string>): Promise<Sent> {
  try {
    return { status: 'done', says: await send() };
  } catch (error) {
    if (error instanceof DomainError || error instanceof HttpError)
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

const personOf = (by: string): string | null => (by.startsWith('system:') ? null : by);

type Send = (
  actions: IntakeActions,
  input: ExecuteInput<IntakeState>,
  intakeId: string,
  by: string | null,
) => Promise<string>;

const SENDS: Record<IntakeKind, Send> = {
  async answer(actions, { args, snapshot }, intakeId, by) {
    await actions.answer(intakeId, snapshot.state.customerId, args['answers'] as never, by);
    return 'Answered; the analyst goes on.';
  },
  async skip(actions, { args, snapshot }, intakeId, by) {
    await actions.skip(intakeId, snapshot.state.customerId, String(args['text']), by);
    return 'Skipped; the analyst goes on without the answers.';
  },
  async approve(actions, { snapshot }, intakeId, by) {
    const version = snapshot.state.explained.facts.submittedVersion;
    if (version === null) throw new HttpError(409, 'NOTHING_SUBMITTED', 'Nothing is submitted.');
    const created = await actions.approve(intakeId, snapshot.state.customerId, { version }, by);
    return `Approved: ${String(created.length)} change request(s) filed.`;
  },
  async decide_shape(actions, { args, snapshot }, intakeId, by) {
    const shape = args['shape'] === 'epic' ? 'epic' : 'one';
    await actions.decideShape(intakeId, snapshot.state.customerId, shape, by);
    return shape === 'one' ? 'One change request: the analyst runs again.' : 'An Epic, decided.';
  },
  async continue_as_epic(actions, { snapshot }, intakeId, by) {
    await actions.continueAsEpic(intakeId, snapshot.state.customerId, by);
    return 'Going on as an Epic.';
  },
  async close(actions, { snapshot }, intakeId, by) {
    await actions.close(intakeId, snapshot.state.customerId, by);
    return 'Closed.';
  },
  async rerun(actions, { snapshot }, intakeId, by) {
    await actions.rerun(intakeId, snapshot.state.customerId, by);
    return 'The analyst runs again.';
  },
  async restart(actions, { snapshot }, intakeId, by) {
    await actions.restart(intakeId, snapshot.state.customerId, by);
    return 'Cancelled; a new intake started.';
  },
  async cancel(actions, { snapshot }, intakeId, by) {
    await actions.cancel(intakeId, snapshot.state.customerId, by);
    return 'Cancelled.';
  },
};

export function intakeSubject(
  actions: IntakeActions = getIntakeActionsLazy(),
): SubjectRegistration<IntakeState> {
  const done = new Map<string, ExecuteOutcome>();
  const currentVersion = async (id: string) => {
    const state = await readIntake(actions, id);
    return state === null ? null : intakeVersionOf(state);
  };
  return {
    type: INTAKE_SUBJECT,
    kinds: INTAKE_KINDS,
    reader: {
      async read(id) {
        const state = await readIntake(actions, id);
        return state === null ? null : { state, version: intakeVersionOf(state) };
      },
    },
    policy: intakePolicy,
    catalog: INTAKE_CATALOG,
    auditSubject: async (id) => {
      const state = await readIntake(actions, id);
      return state === null ? {} : { workItemId: state.explained.facts.workItemId };
    },
    consequence: intakeConsequence,
    executors: Object.fromEntries(
      INTAKE_KINDS.map((kind) => [
        kind,
        fencedExecutor<IntakeState>({
          done,
          currentVersion,
          send: (input) =>
            refusedOn(() =>
              // eslint-disable-next-line security/detect-object-injection -- `kind` is one of INTAKE_KINDS, a closed literal map
              SENDS[kind](
                actions,
                input,
                input.snapshot.state.explained.facts.id,
                personOf(input.caller.by),
              ),
            ),
        }),
      ]),
    ),
  };
}

// The api's intake actions, read when first used (the port is wired after the registry is built).
function getIntakeActionsLazy(): IntakeActions {
  return new Proxy({} as IntakeActions, {
    get: (_target, prop) => {
      const impl = getIntakeActions();
      const value = Reflect.get(impl, prop) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(impl) : value;
    },
  });
}
