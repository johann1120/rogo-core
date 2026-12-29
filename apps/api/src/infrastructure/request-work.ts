import type { CrStatus } from '@rogo/api-schemas';
import { getInteractiveTicketService } from '../agent-execution/core/ports/InteractiveTicketService.port.js';
import { decideTicket } from '../change-requests/core/human-loop/ticket-decision.js';
import { getActivityRecordRepository } from '../change-requests/core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestGateway } from '../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getPhaseService } from '../change-requests/core/ports/PhaseService.port.js';
import { sendControlSignal } from '../change-requests/features/control.js';
import { getLogger } from '../logger.js';
import type {
  ChangeActOutcome,
  ChangeControls,
  ChangeLifecycle,
  MemberChange,
  MemberChanges,
  MemberCompletion,
} from '../product/core/ports/RequestWork.port.js';
import type { Viewer } from '../shared/core/domain/access-scope.js';
import { actorFromId } from '../shared/core/domain/actor.js';
import {
  AlreadyStartedError,
  CrNotControllableError,
  DomainError,
  TicketAlreadyResolvedError,
} from '../shared/core/domain/errors.js';
import {
  getWorkItemChangeRequests,
  StartRefusedError,
} from '../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemCompletion } from '../work-tracking/core/ports/WorkItemCompletion.port.js';

const REVIEW_STEP = 'integration_review';
const PREVIEW_STEP = 'preview_deploy';

const LIFECYCLE: ReadonlyMap<CrStatus, ChangeLifecycle> = new Map<CrStatus, ChangeLifecycle>([
  ['draft', 'draft'],
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['cancelled', 'cancelled'],
  ['paused', 'paused'],
  ['blocked', 'waiting'],
  ['stepped_in', 'waiting'],
]);

export function lifecycleOf(status: CrStatus, startedBy: string | null = null): ChangeLifecycle {
  if (status === 'draft' && startedBy !== null) return 'running';
  return LIFECYCLE.get(status) ?? 'running';
}

const NOT_NOW = 'Delivery cannot do that right now; try again shortly.';

async function outcomeOf(
  act: string,
  changeRequestId: string,
  run: () => Promise<unknown>,
  refusal: (error: unknown) => string | null,
): Promise<ChangeActOutcome> {
  try {
    await run();
    return { done: true };
  } catch (error) {
    const reason = refusal(error);
    if (reason === null) throw error;
    getLogger().info({ changeRequestId, act, err: error }, 'product.request_control.refused');
    return { done: false, reason };
  }
}

function startRefusal(error: StartRefusedError): string {
  return error.refusal === 'OWNER_HOLD'
    ? 'It is on hold. Resume it first.'
    : 'It waits for earlier work to finish first.';
}

function controlRefusal(error: unknown): string | null {
  if (error instanceof CrNotControllableError) return 'It cannot be changed at this point.';
  if (error instanceof DomainError) return NOT_NOW;
  return null;
}

async function previewOf(changeRequestId: string): Promise<string | null> {
  const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
  const deployed = records
    .filter((record) => record.activityType === PREVIEW_STEP)
    .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((record) => record.outputData?.['previewUrl'])
    .find((url): url is string => typeof url === 'string' && /^https?:\/\//.test(url));
  return deployed ?? null;
}

export class ComposedRequestWork implements MemberChanges, MemberCompletion, ChangeControls {
  async ofWorkItem(
    _customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<MemberChange[]> {
    const links = await getWorkItemChangeRequests().ofWorkItem(workItemId, viewer);
    if (links.length === 0) return [];
    const summaries = await getChangeRequestGateway().summaries(
      links.map((link) => link.changeRequestId),
      viewer,
    );
    return Promise.all(
      summaries.map(async (summary) => {
        const [phases, tickets] = await Promise.all([
          getPhaseService().findByCrId(summary.id),
          getInteractiveTicketService().listPendingForCr(summary.id),
        ]);
        const review = tickets.find((ticket) => ticket.activityType === REVIEW_STEP) ?? null;
        return {
          id: summary.id,
          lifecycle: lifecycleOf(summary.status, summary.startedBy),
          built: phases.some((phase) => phase.commitSha !== null),
          reviewTicketId: review?.id ?? null,
          reviewOpenedAt: review?.createdAt ?? null,
          preview: review === null ? null : await previewOf(summary.id),
        };
      }),
    );
  }

  async complete(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<ChangeActOutcome> {
    const completed = await getWorkItemCompletion().complete(customerId, workItemId, viewer);
    return completed
      ? { done: true }
      : { done: false, reason: 'It changed just now. Read it again.' };
  }

  start(changeRequestId: string, by: string, viewer: Viewer): Promise<ChangeActOutcome> {
    return outcomeOf(
      'start',
      changeRequestId,
      async () => {
        try {
          await getWorkItemChangeRequests().startLinked(
            changeRequestId,
            { by: actorFromId(by) },
            viewer,
          );
        } catch (error) {
          if (!(error instanceof AlreadyStartedError)) throw error;
        }
      },
      (error) => (error instanceof StartRefusedError ? startRefusal(error) : controlRefusal(error)),
    );
  }

  pause(changeRequestId: string, by: string): Promise<ChangeActOutcome> {
    return outcomeOf(
      'pause',
      changeRequestId,
      () => sendControlSignal(changeRequestId, 'pause', by),
      controlRefusal,
    );
  }

  resume(changeRequestId: string, by: string): Promise<ChangeActOutcome> {
    return outcomeOf(
      'resume',
      changeRequestId,
      () => sendControlSignal(changeRequestId, 'resume', by),
      controlRefusal,
    );
  }

  cancel(changeRequestId: string, by: string): Promise<ChangeActOutcome> {
    return outcomeOf(
      'cancel',
      changeRequestId,
      () => sendControlSignal(changeRequestId, 'cancel', by),
      controlRefusal,
    );
  }

  cancelDraft(changeRequestId: string, by: string): Promise<ChangeActOutcome> {
    return outcomeOf(
      'cancel_draft',
      changeRequestId,
      () =>
        getChangeRequestGateway().cancelDraft(changeRequestId, `Cancelled on the site by ${by}`),
      (error) =>
        error instanceof AlreadyStartedError ? 'It has started already.' : controlRefusal(error),
    );
  }

  release(changeRequestId: string, ticketId: string, by: string): Promise<ChangeActOutcome> {
    return outcomeOf(
      'release',
      changeRequestId,
      () =>
        decideTicket({
          changeRequestId,
          ticketId,
          outcome: 'approved',
          by: actorFromId(by),
          executionId: `site-release:${ticketId}`,
        }),
      (error) =>
        error instanceof TicketAlreadyResolvedError
          ? 'It was decided already.'
          : controlRefusal(error),
    );
  }
}
