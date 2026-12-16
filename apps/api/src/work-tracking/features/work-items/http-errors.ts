import { WorkItemOperationMismatch } from '../../core/work-items/create-receipts.js';
// The work items feature's refusals as HTTP, for every route of it
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1; stage 2,
// chunk 4d for change requests). A route runs its core call through `orHttp`
// and the error middleware writes what comes out.

import type { WorkItemProblem } from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';

import { AlreadyStartedError } from '../../../shared/core/domain/errors.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  StartRefusedError,
  WorkItemLinkRefusedError,
} from '../../core/ports/WorkItemChangeRequests.port.js';
import { SystemCreateRefusedError } from '../../core/ports/WorkItemCreator.port.js';
import {
  CannotConvertError,
  ChainRefusedError,
  ChangeRequestNotFoundError,
  ComesBeforeOthersError,
  HandLinkRefusedError,
  HasChangeRequestsError,
  HasDuplicatesError,
  StaleWorkItemError,
  WorkItemHasLinksError,
  WorkItemNotFoundError,
  WorkItemProblemsError,
} from '../../core/work-items/errors.js';
import { displayNumber } from '../../core/work-items/kinds.js';

import {
  type SystemNames,
  serialiseWorkItem,
  serialiseWorkItemRef,
  systemNamesOf,
} from './serialise.js';

export function problemsError(problems: WorkItemProblem[], cause?: unknown): HttpError {
  return new HttpError(
    422,
    'VALIDATION_FAILED',
    problems.map((p) => p.message).join(' '),
    { problems },
    { cause },
  );
}

function linkRefused(error: WorkItemLinkRefusedError): HttpError {
  if (error.refusal === 'NO_WORK_ITEM')
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  const details =
    error.refusal === 'ALREADY_LINKED'
      ? { workItem: error.detail.workItem ?? null }
      : { changeRequestIds: error.detail.changeRequestIds ?? [] };
  return new HttpError(409, error.refusal, error.message, details, {
    retriable: false,
    cause: error,
  });
}

// "It has a change request: CR-51."
function hasChangeRequestsMessage(names: readonly string[]): string {
  if (names.length === 0) return 'It has change requests.';
  const what = names.length === 1 ? 'a change request' : 'change requests';
  return `It has ${what}: ${listOf(names)}.`;
}

// A work item's own refusals: not found, the rules, the version, duplicates.
// `systems` names the creator of a STALE one's current version.
function workItemErrorOf(error: unknown, systems: SystemNames): HttpError | null {
  if (error instanceof WorkItemOperationMismatch)
    return new HttpError(409, error.code, error.message, undefined, { cause: error });
  if (error instanceof WorkItemNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', `Work item ${error.id} not found`, undefined, {
      cause: error,
    });
  }
  if (error instanceof WorkItemProblemsError) return problemsError(error.problems, error);
  if (error instanceof StaleWorkItemError) {
    return new HttpError(
      409,
      'STALE',
      'The work item was changed since you opened it.',
      { current: serialiseWorkItem(error.current, null, systems) },
      {
        retriable: false,
        remediation: 'reload the work item, or save again over the current version',
        cause: error,
      },
    );
  }
  if (error instanceof HasDuplicatesError) {
    const numbers = error.duplicates.map((d) => displayNumber(d.kind, d.number));
    return new HttpError(
      409,
      'HAS_DUPLICATES',
      `${numbers.join(', ')} ${numbers.length === 1 ? 'is' : 'are'} marked a duplicate of it, so it cannot be deleted.`,
      { duplicates: error.duplicates.map((ref) => serialiseWorkItemRef(ref)) },
      { cause: error },
    );
  }
  return null;
}

// Its change requests' refusals (stage 2, chunk 4d).
function changeRequestErrorOf(error: unknown): HttpError | null {
  if (error instanceof HasChangeRequestsError) {
    return new HttpError(
      409,
      'HAS_CHANGE_REQUESTS',
      hasChangeRequestsMessage(error.changeRequests.map((cr) => cr.displayNumber)),
      { changeRequests: error.changeRequests },
      {
        retriable: false,
        remediation: 'cancel the work item instead; its record is kept',
        cause: error,
      },
    );
  }
  if (error instanceof WorkItemHasLinksError) {
    return new HttpError(
      409,
      'HAS_CHANGE_REQUESTS',
      error.message,
      {
        changeRequests: [],
        changeRequestIds: error.changeRequestIds,
      },
      { cause: error },
    );
  }
  if (error instanceof WorkItemLinkRefusedError) return linkRefused(error);
  if (error instanceof HandLinkRefusedError) {
    return new HttpError(
      409,
      error.refusal,
      error.message,
      { changeRequests: error.changeRequests },
      { retriable: false, cause: error },
    );
  }
  if (error instanceof ChangeRequestNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', `Change request ${error.id} not found`, undefined, {
      cause: error,
    });
  }
  if (error instanceof CannotConvertError) {
    return new HttpError(409, 'CANNOT_CONVERT', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  return null;
}

// The chain's refusals (stage 4, 7a).
function chainErrorOf(error: unknown): HttpError | null {
  if (error instanceof ChainRefusedError) {
    if (error.refusal === 'NO_SUCH_ORDER')
      return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
    return new HttpError(409, error.refusal, error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof ComesBeforeOthersError) {
    const numbers = error.after.map((ref) => displayNumber(ref.kind, ref.number));
    return new HttpError(
      409,
      'OTHERS_COME_AFTER',
      `${listOf(numbers)} ${numbers.length === 1 ? 'comes' : 'come'} after it, so it cannot be deleted.`,
      { after: error.after.map((ref) => serialiseWorkItemRef(ref)) },
      {
        retriable: false,
        remediation: 'remove what comes after it first, or cancel it instead',
        cause: error,
      },
    );
  }
  if (error instanceof StartRefusedError) {
    if (error.refusal === 'OVERLAP_HELD' || error.refusal === 'OVERLAP_WARNING') {
      // The start admission held it (_plans/functional-areas/functional-area-hierarchy.md, 5.3).
      return new HttpError(
        409,
        error.refusal,
        error.message,
        { waitsFor: error.waitsFor, reason: error.reason },
        {
          retriable: false,
          remediation:
            error.refusal === 'OVERLAP_WARNING'
              ? 'start it anyway (?anyway=true), or wait for what it waits for'
              : 'let them run together (POST /api/dispatch/permissions), or wait for what it waits for',
          cause: error,
        },
      );
    }
    return new HttpError(
      409,
      error.refusal,
      error.message,
      { readiness: error.readiness },
      { retriable: false, cause: error },
    );
  }
  if (error instanceof AlreadyStartedError) {
    return new HttpError(409, 'ALREADY_STARTED', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  return null;
}

// A system may not create this one (stage 4, 11).
function systemErrorOf(error: unknown): HttpError | null {
  if (error instanceof SystemCreateRefusedError) {
    return new HttpError(403, error.refusal, error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  return null;
}

// The domain's refusals as HTTP; anything else goes on as it is.
export function httpErrorOf(error: unknown, systems: SystemNames = new Map()): unknown {
  return (
    workItemErrorOf(error, systems) ??
    changeRequestErrorOf(error) ??
    chainErrorOf(error) ??
    systemErrorOf(error) ??
    error
  );
}

export async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const systems =
      error instanceof StaleWorkItemError
        ? await systemNamesOf([error.current.createdBy])
        : new Map<string, string>();
    throw httpErrorOf(error, systems);
  }
}
