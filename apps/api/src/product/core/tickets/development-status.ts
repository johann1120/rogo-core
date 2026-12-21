import type { CrStatus, DevelopmentStatus } from '@rogo/api-schemas';

import type { TicketChangeRequest, TicketWorkStatus } from '../ports/TicketWork.port.js';

type Phase = 'done' | 'gone' | 'waiting' | 'review' | 'building' | 'queued' | 'designing';

const HELD: ReadonlySet<CrStatus> = new Set(['blocked', 'stepped_in', 'paused']);
const GONE: ReadonlySet<CrStatus> = new Set(['failed', 'cancelled']);

const PHASE_RULES: readonly {
  readonly phase: Phase;
  readonly when: (changeRequest: TicketChangeRequest) => boolean;
}[] = [
  { phase: 'done', when: (cr) => cr.status === 'completed' },
  { phase: 'gone', when: (cr) => GONE.has(cr.status) },
  { phase: 'waiting', when: (cr) => cr.waitingForYou || HELD.has(cr.status) },
  { phase: 'review', when: (cr) => cr.status === 'final_review' || cr.prUrl !== null },
  { phase: 'building', when: (cr) => cr.stage === 'code' || cr.status === 'implementation' },
  { phase: 'queued', when: (cr) => cr.status === 'draft' },
];

const IN_FLIGHT: readonly { readonly phase: Phase; readonly status: DevelopmentStatus }[] = [
  { phase: 'waiting', status: 'Waiting on someone' },
  { phase: 'designing', status: 'Designing' },
  { phase: 'building', status: 'Building' },
  { phase: 'review', status: 'In review' },
  { phase: 'queued', status: 'Queued' },
  { phase: 'done', status: 'In review' },
];

function phaseOf(changeRequest: TicketChangeRequest): Phase {
  return PHASE_RULES.find((rule) => rule.when(changeRequest))?.phase ?? 'designing';
}

export function developmentStatusOf(work: TicketWorkStatus): DevelopmentStatus {
  if (work.workItem.status === 'done') return 'Done';
  if (work.workItem.status === 'canceled') return 'Canceled';
  const phases = new Set(work.changeRequests.map((changeRequest) => phaseOf(changeRequest)));
  const inFlight = IN_FLIGHT.find((entry) => phases.has(entry.phase));
  if (inFlight !== undefined) return inFlight.status;
  return work.workItem.status === 'in_progress' ? 'Designing' : 'Queued';
}
