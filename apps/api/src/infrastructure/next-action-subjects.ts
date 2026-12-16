// Every next-actions subject the composition root registers (_docs/features/next-actions.md): one
// list, read by `wiring.ts` at boot and by the integration harness, so the specs run the subjects
// the api runs. Each phase of `_plans/next-actions.md` adds one.

import { changeRequestSubject } from '../change-requests/features/next-actions/change-request-subject.js';
import { intakeSubject } from '../change-requests/features/next-actions/intake-subject.js';
import {
  crParkReader,
  routeParkControl,
} from '../change-requests/features/next-actions/park-adapters.js';
import { parkSubject } from '../change-requests/features/next-actions/park-subject.js';
import { submissionCheckSubject } from '../change-requests/features/next-actions/submission-check-subject.js';
import {
  askSubject,
  ticketSubject,
} from '../change-requests/features/next-actions/ticket-subject.js';
import {
  findingSubject,
  nextToRunSubject,
  pauseSubject,
} from '../dispatch/features/next-actions/finding-subject.js';
import { approvalSubject } from '../platform/features/next-actions/approval-subject.js';
import { nextActionAudit } from '../platform/features/next-actions/audit.js';
import {
  type AnySubjectRegistration,
  defineSubject,
  NextActionsRegistry,
  NextActionsService,
} from '../shared/core/next-actions/index.js';
import { workItemSubject } from '../work-tracking/features/next-actions/work-item-subject.js';

export function nextActionSubjects(): AnySubjectRegistration[] {
  return [
    defineSubject(parkSubject(crParkReader, routeParkControl)),
    defineSubject(submissionCheckSubject()),
    defineSubject(ticketSubject()),
    defineSubject(askSubject()),
    defineSubject(changeRequestSubject()),
    defineSubject(findingSubject()),
    defineSubject(nextToRunSubject()),
    defineSubject(pauseSubject()),
    defineSubject(intakeSubject()),
    defineSubject(workItemSubject()),
    defineSubject(approvalSubject()),
  ];
}

// The service over every subject, its audit the platform's.
export function nextActionsService(): NextActionsService {
  return new NextActionsService(new NextActionsRegistry(nextActionSubjects()), nextActionAudit);
}
