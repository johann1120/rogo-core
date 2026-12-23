// A change request's park as a registered next-actions subject (_plans/next-actions.md 4.1): the
// reader (the CR projection, the view's parked gate, the redo preview) and one executor per kind,
// each sending through the injected `ParkControl` — the operations its routes call. The pure parts
// are `core/next-actions/park.ts`.
//
// Every executor is fenced on the park's version (`fencedExecutor`): read again right before
// sending, `stale` when it moved; a repeat of an execution already done answers `done` again.

import { crFindingDecisionSchema } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { actorFromId, actorFromId as recordedActorOf } from '../../../shared/core/domain/actor.js';
import { fencedExecutor } from '../../../shared/core/next-actions/fenced.js';
import type {
  ActionExecutor,
  ExecuteInput,
  ExecuteOutcome,
  SubjectReader,
  SubjectRegistration,
} from '../../../shared/core/next-actions/ports.js';
import { getNextActions } from '../../../shared/core/next-actions/service.js';
import type { IParkResumer, ResumeSent } from '../../core/decide/act/ports/ParkResumer.port.js';
import {
  PARK_CATALOG,
  PARK_KINDS,
  PARK_SUBJECT,
  type ParkKind,
  type ParkState,
  parkConsequence,
  parkPolicy,
} from '../../core/next-actions/park.js';
import type {
  ParkActContext,
  ParkControl,
  ParkControlOutcome,
} from '../../core/next-actions/park-control.js';
import { readCrStateView } from '../../core/pipeline/read-cr-state-view.js';

export function parkSubject(
  reader: SubjectReader<ParkState>,
  control: ParkControl,
): SubjectRegistration<ParkState> {
  const done = new Map<string, ExecuteOutcome>();
  const executor = (
    send: (input: ExecuteInput<ParkState>, context: ParkActContext) => Promise<ParkControlOutcome>,
  ): ActionExecutor<ParkState> =>
    fencedExecutor<ParkState>({
      done,
      currentVersion: (id) => control.currentVersion(id),
      send: (input) =>
        send(input, {
          by: byOf(input.caller.by),
          ...(input.audit === undefined ? {} : { audit: input.audit }),
        }),
    });

  const executors: Record<ParkKind, ActionExecutor<ParkState>> = {
    decide_finding: {
      ...executor(({ id, args, snapshot, executionId }, context) => {
        const { park, generation } = snapshot.state;
        const { origin, ...rest } = args;
        const answer = crFindingDecisionSchema.parse({ ...rest, findingId: origin });
        if (
          context.by.kind !== 'person' ||
          park.finding?.findingId !== answer.findingId ||
          park.finding.deliveryRecordId !== answer.deliveryRecordId ||
          (park.finding.status === 'blocked' && answer.decision === 'accept_dispute')
        )
          return Promise.resolve({
            status: 'refused',
            reason: 'This answer does not match the current finding.',
          });
        return control.decideFinding(
          id,
          answer,
          { generation, parkId: park.id, executionId },
          context,
        );
      }),
      effectOf: ({ id, executionId }) => control.findingEffect(id, executionId),
    },
    resume: {
      ...executor(({ id, executionId }, context) => control.resume(id, executionId, context)),
      effectOf: ({ id, executionId }) => control.resumeEffect(id, executionId),
    },
    override: executor(({ id, args, snapshot }, context) => {
      const gate = snapshot.state.gate;
      return control.override(
        id,
        String(args['reason']),
        gate === null ? null : { stepIndex: gate.stepIndex, phaseId: gate.phaseId },
        context,
      );
    }),
    grant_rounds: executor(({ id, args, snapshot }, context) => {
      const { park, generation } = snapshot.state;
      return control.grantRounds(
        id,
        {
          budget: park.exhaustedBudget ?? 'review',
          rounds: Number(args['rounds']),
          expected: { generation, parkId: park.id, stepKey: park.stepKey, cycle: park.cycle },
        },
        context,
      );
    }),
    carry_on: executor(({ snapshot }, context) =>
      control.carryOn(snapshot.state.stepInId ?? '', context),
    ),
    redo: executor(({ id, args }, context) =>
      control.redo(
        id,
        {
          activityType: String(args['activityType']),
          ...(typeof args['phaseId'] === 'string' ? { phaseId: args['phaseId'] } : {}),
          ...(typeof args['instructions'] === 'string'
            ? { instructions: args['instructions'] }
            : {}),
          ...(typeof args['updateBase'] === 'boolean' ? { updateBase: args['updateBase'] } : {}),
        },
        context,
      ),
    ),
    stop_release: executor(({ id }, context) => control.release(id, false, context)),
  };

  return {
    type: PARK_SUBJECT,
    kinds: PARK_KINDS,
    reader,
    policy: parkPolicy,
    catalog: PARK_CATALOG,
    consequence: parkConsequence,
    executors,
    auditSubject: (id) => ({ changeRequestId: id }),
  };
}

function byOf(by: string): RecordedActor {
  return actorFromId(by);
}

// ── the automatic Resume (_plans/jev/jev-pilots-implementation.md 7.2; _plans/next-actions.md 8.1) ──
//
// Park triage's and `unblock_cr`'s Resume of a park is the park's `resume` offer, sent through
// `NextActionsService.act` as the actor it is given (`system:decisions`, `system:dispatcher`): it
// acts only on a park that offers Resume, on the version it read, through the operation the page's
// Revise again / Resume sends. In front of it, the running workflow's own word that its park still
// waits: not paused by a person, no Resume pending it has not acted on. A refusal by either, or by
// `act`, is `{ sent: false }`; only a failure to send rejects.

async function liveRefusal(changeRequestId: string): Promise<string | null> {
  const live = await readCrStateView(changeRequestId);
  if (live === null) return 'no such change request';
  if (live.isPaused) return 'the workflow is paused';
  if (live.resumeRequested) return 'a Resume is pending in the workflow already';
  if (live.state.park === null) return `the workflow is ${live.status}, no longer parked`;
  return null;
}

export class ActParkResumer implements IParkResumer {
  async resume(changeRequestId: string, by: string, viewer: Viewer): Promise<ResumeSent> {
    const refused = await liveRefusal(changeRequestId);
    if (refused !== null) return { sent: false, refused };
    const service = getNextActions();
    const view = await service.offers({ type: PARK_SUBJECT, id: changeRequestId });
    const resume = view.offers.find((offer) => offer.kind === 'resume');
    if (view.subject === null || resume === undefined)
      return { sent: false, refused: 'the park does not offer Resume' };
    const actor = recordedActorOf(by);
    const result = await service.act(
      { subject: view.subject, kind: 'resume' },
      { kind: actor.kind === 'system' ? 'system' : 'person', by },
      { viewer },
    );
    return result.status === 'done' ? { sent: true } : { sent: false, refused: result.reason };
  }
}
