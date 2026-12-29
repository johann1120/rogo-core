import type { IntakeStatusName, IntakeVerdictName } from '@rogo/api-schemas';
import type { SiteControl, SiteControlName } from '@rogo/site-api';
import type { IntakeFacts } from '../../../change-requests/core/ports/IntakeActions.port.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { RequestHold } from '../ports/RequestHolds.port.js';
import type { MemberChange } from '../ports/RequestWork.port.js';

export interface MemberFacts {
  readonly workItemId: string;
  readonly state: 'todo' | 'in_progress' | 'done' | 'canceled';
  readonly intake: Pick<IntakeFacts, 'id' | 'status' | 'verdict' | 'submittedVersion'> | null;
  readonly changes: readonly MemberChange[];
}

export interface RequestFacts {
  readonly requestId: string;
  readonly members: readonly MemberFacts[];
  readonly hold: Pick<RequestHold, 'heldBy' | 'heldAt' | 'paused'> | null;
}

export type MemberStage =
  | { readonly kind: 'ended' }
  | { readonly kind: 'no_intake' }
  | { readonly kind: 'intake_running' }
  | { readonly kind: 'starting' }
  | {
      readonly kind: 'intake_submitted';
      readonly intakeId: string;
      readonly verdict: IntakeVerdictName | null;
      readonly version: number;
    }
  | { readonly kind: 'drafts'; readonly drafts: readonly string[] }
  | { readonly kind: 'running'; readonly built: boolean; readonly changes: readonly MemberChange[] }
  | { readonly kind: 'review'; readonly change: MemberChange; readonly ticketId: string };

export const REASONS = {
  analysisRunning: 'The analysis is still running.',
  starting: 'It is starting.',
  started: 'It has started already.',
  finished: 'It is finished.',
  built: 'The work is built; ask the delivery team.',
  nothingToRelease: 'Nothing is waiting to be released.',
  nothingToClose: 'Nothing is waiting to be marked done.',
  held: 'It is on hold. Resume it first.',
  heldAlready: 'It is on hold already.',
  notHeld: 'It is not on hold.',
} as const;

const VERDICT_REASONS: ReadonlyMap<IntakeVerdictName, string> = new Map([
  ['needs_epic', 'The analysis found it too big for one change; the delivery team will split it.'],
  ['duplicate_of', 'The analysis found it is asked for already in another request.'],
  ['reject', 'The analysis advises against it; ask the delivery team.'],
  ['defer', 'The analysis advises waiting; ask the delivery team.'],
]);

const OPEN_CHANGE = new Set<MemberChange['lifecycle']>(['draft', 'running', 'paused', 'waiting']);
const RUNNING_INTAKE = new Set<IntakeStatusName>(['reading', 'drafting', 'asking', 'approving']);

export function stageOf(member: MemberFacts): MemberStage {
  if (member.state === 'done' || member.state === 'canceled') return { kind: 'ended' };
  const open = member.changes.filter((change) => OPEN_CHANGE.has(change.lifecycle));
  const review = open.find((change) => change.reviewTicketId !== null);
  if (review?.reviewTicketId != null)
    return { kind: 'review', change: review, ticketId: review.reviewTicketId };
  const started = open.filter((change) => change.lifecycle !== 'draft');
  if (started.length > 0)
    return { kind: 'running', built: open.some((change) => change.built), changes: started };
  if (open.length > 0) return { kind: 'drafts', drafts: open.map((change) => change.id) };
  if (member.changes.length > 0) return { kind: 'ended' };
  const intake = member.intake;
  if (intake === null || ['failed', 'cancelled', 'closed'].includes(intake.status))
    return { kind: 'no_intake' };
  if (RUNNING_INTAKE.has(intake.status)) return { kind: 'intake_running' };
  if (intake.status === 'submitted' && intake.submittedVersion !== null)
    return {
      kind: 'intake_submitted',
      intakeId: intake.id,
      verdict: intake.verdict,
      version: intake.submittedVersion,
    };
  return { kind: 'starting' };
}

const offered: SiteControl = { offered: true };
const refused = (reason: string): SiteControl => ({ offered: false, reason });

export function memberStart(stage: MemberStage): SiteControl {
  switch (stage.kind) {
    case 'no_intake':
    case 'drafts': {
      return offered;
    }
    case 'intake_submitted': {
      if (stage.verdict === 'proceed') return offered;
      const reason = stage.verdict === null ? undefined : VERDICT_REASONS.get(stage.verdict);
      return refused(reason ?? REASONS.analysisRunning);
    }
    case 'intake_running': {
      return refused(REASONS.analysisRunning);
    }
    case 'starting': {
      return refused(REASONS.starting);
    }
    case 'running':
    case 'review': {
      return refused(REASONS.started);
    }
    case 'ended': {
      return refused(REASONS.finished);
    }
  }
}

export function memberCancel(stage: MemberStage): SiteControl {
  switch (stage.kind) {
    case 'ended': {
      return refused(REASONS.finished);
    }
    case 'review': {
      return refused(REASONS.built);
    }
    case 'running': {
      return stage.built ? refused(REASONS.built) : offered;
    }
    case 'starting': {
      return refused(REASONS.starting);
    }
    default: {
      return offered;
    }
  }
}

export function memberRelease(stage: MemberStage): SiteControl {
  return stage.kind === 'review' ? offered : refused(REASONS.nothingToRelease);
}

export function memberClose(member: MemberFacts): SiteControl {
  const closable =
    member.state !== 'done' &&
    member.state !== 'canceled' &&
    member.changes.every((change) => !OPEN_CHANGE.has(change.lifecycle)) &&
    member.changes.some((change) => change.lifecycle === 'completed');
  return closable ? offered : refused(REASONS.nothingToClose);
}

function closeOffer(members: readonly MemberFacts[], held: boolean): SiteControl {
  if (held) return refused(REASONS.held);
  const open = members.filter((member) => member.state !== 'done' && member.state !== 'canceled');
  return open.length > 0 && open.every((member) => memberClose(member).offered)
    ? offered
    : refused(REASONS.nothingToClose);
}

function anyOffered(controls: readonly SiteControl[], fallback: string): SiteControl {
  if (controls.some((control) => control.offered)) return offered;
  const first = controls.find((control) => !control.offered);
  return first ?? refused(fallback);
}

export type RequestOffers = Record<SiteControlName, SiteControl>;

function startOffer(live: readonly MemberStage[], held: boolean): SiteControl {
  if (held) return refused(REASONS.held);
  if (live.length === 0) return refused(REASONS.finished);
  return anyOffered(
    live.map((stage) => memberStart(stage)),
    REASONS.finished,
  );
}

function holdOffer(live: readonly MemberStage[], held: boolean): SiteControl {
  if (held) return refused(REASONS.heldAlready);
  return live.length === 0 ? refused(REASONS.finished) : offered;
}

export function offersOf(facts: RequestFacts): RequestOffers {
  const live = facts.members
    .map((member) => stageOf(member))
    .filter((stage) => stage.kind !== 'ended');
  const held = facts.hold !== null;
  const blocking = live.map((stage) => memberCancel(stage)).find((control) => !control.offered);
  return {
    start: startOffer(live, held),
    hold: holdOffer(live, held),
    resume: held ? offered : refused(REASONS.notHeld),
    cancel: live.length === 0 ? refused(REASONS.finished) : (blocking ?? offered),
    release: held
      ? refused(REASONS.held)
      : anyOffered(
          live.map((stage) => memberRelease(stage)),
          REASONS.nothingToRelease,
        ),
    close: closeOffer(facts.members, held),
  };
}

export function controlsVersion(facts: RequestFacts): string {
  return sha256(
    canonicalJson({
      request: facts.requestId,
      hold:
        facts.hold === null
          ? null
          : {
              by: facts.hold.heldBy,
              at: facts.hold.heldAt.toISOString(),
              paused: facts.hold.paused,
            },
      members: facts.members
        .map((member) => ({
          id: member.workItemId,
          state: member.state,
          intake: member.intake,
          changes: member.changes
            .map((change) => ({
              id: change.id,
              lifecycle: change.lifecycle,
              built: change.built,
              ticket: change.reviewTicketId,
            }))
            .toSorted((a, b) => a.id.localeCompare(b.id)),
        }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
    }),
  );
}

export function previewOf(facts: RequestFacts): string | null {
  for (const member of facts.members) {
    const stage = stageOf(member);
    if (stage.kind === 'review' && stage.change.preview !== null) return stage.change.preview;
  }
  return null;
}
