// Change request intake as the work items screens show it
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f
// "Starting"), pure: an intake's state in words, whether it waits for the
// person, what the pane offers to start or continue one, and what is left of
// a verdict half done. The pane and the list render these.

import type {
  CrStatus,
  IntakeStatusName,
  IntakeView,
  WorkItem,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';

import { crNumber, spansRepositories } from '@/change-requests/components/ChangeRequestRef';
import { runWords } from '@/change-requests/features/cr-intake/intake-words';

const SETTLED: ReadonlySet<IntakeStatusName> = new Set([
  'approved',
  'closed',
  'cancelled',
  'failed',
]);

// A CR that ended without completing: a Request, a Bug or Tech debt may have
// another intake once its CR is one of these.
const ENDED: ReadonlySet<CrStatus> = new Set(['cancelled', 'failed']);

export function isOpenIntake(intake: Pick<IntakeView, 'status'>): boolean {
  return !SETTLED.has(intake.status);
}

// It waits for the person: questions to answer, or a proposal or a verdict
// (`needs_epic`, `duplicate_of`, `reject`, `defer`) submitted for them to act on.
export function waitsForPerson(intake: Pick<IntakeView, 'status'>): boolean {
  return intake.status === 'asking' || intake.status === 'submitted';
}

// The intake's page: `/work-items/RQ-22/intake/1`.
export function intakeHref(displayNumber: string, number: number): string {
  return `/work-items/${encodeURIComponent(displayNumber)}/intake/${String(number)}`;
}

// " Sep 27", in the viewer's own words for a date; nothing without one.
function on(iso: string | null | undefined): string {
  const date = new Date(iso ?? '');
  if (Number.isNaN(date.getTime())) return '';
  return ` ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

export interface IntakeWordsContext {
  // The waiting batch's unanswered questions; null when they were not read.
  readonly questionsWaiting?: number | null | undefined;
  // What approving it created, by number: "CR-51".
  readonly created?: readonly string[] | undefined;
}

// Its state in words: "Reading the code", "3 questions waiting for you",
// "Ready for your review", "Approved Sep 27, created CR-51".
// A settled one says when; the list's open intakes carry no dates. A rework
// of an Epic's plan (stage 4, 9b) says so: "Rework: reading the code",
// "Rework, approved Sep 29".
export function intakeWords(
  intake: Pick<IntakeView, 'status' | 'verdict'> &
    Partial<Pick<IntakeView, 'approvedAt' | 'updatedAt' | 'purpose' | 'run'>>,
  context: IntakeWordsContext = {},
): string {
  const words = stateWords(intake, context);
  if (intake.purpose !== 'rework') return words;
  const lower = `${words.charAt(0).toLowerCase()}${words.slice(1)}`;
  return intake.status === 'approved' ? `Rework, ${lower}` : `Rework: ${lower}`;
}

function stateWords(
  intake: Pick<IntakeView, 'status' | 'verdict'> &
    Partial<Pick<IntakeView, 'approvedAt' | 'updatedAt' | 'run'>>,
  context: IntakeWordsContext,
): string {
  switch (intake.status) {
    // Whether the analyst works on it is the intake page's one rule (`runWords`, 2.3).
    case 'reading':
    case 'drafting': {
      return runWords(intake).words;
    }
    case 'asking': {
      const n = context.questionsWaiting ?? 0;
      return n > 0
        ? `${countOf(n, 'question', 'questions')} waiting for you`
        : 'Questions waiting for you';
    }
    case 'submitted': {
      return submittedWords(intake.verdict);
    }
    case 'approving': {
      return 'Creating the change requests';
    }
    case 'approved': {
      const approved = `Approved${on(intake.approvedAt ?? intake.updatedAt)}`;
      const created = context.created ?? [];
      return created.length === 0 ? approved : `${approved}, created ${created.join(', ')}`;
    }
    case 'closed': {
      return `Closed${on(intake.updatedAt)}`;
    }
    case 'cancelled': {
      return `Cancelled${on(intake.updatedAt)}`;
    }
    case 'failed': {
      return `Failed${on(intake.updatedAt)}`;
    }
  }
}

function submittedWords(verdict: IntakeView['verdict']): string {
  switch (verdict) {
    case 'needs_epic': {
      return 'Proposes making it an Epic';
    }
    case 'duplicate_of': {
      return 'Thinks it is a duplicate';
    }
    case 'reject':
    case 'defer': {
      return 'Recommends not doing this now';
    }
    default: {
      return 'Ready for your review';
    }
  }
}

// The CRs an intake created, by number, in the work item's order: the links
// its approve made carry it as their source.
export function createdBy(intakeId: string, view: WorkItemChangeRequestsView | null): string[] {
  const entries = view?.changeRequests ?? [];
  const multi = spansRepositories(entries.map((entry) => entry.summary));
  return entries
    .filter((entry) => entry.source.feature === 'cr-intake' && entry.source.id === intakeId)
    .map((entry) => crNumber(entry.summary, multi));
}

// What is left of a verdict half done. The verdict's action on the work item
// and the intake's close are two calls from the browser, so one can land
// without the other:
// - an intake still open on a Canceled or Done work item: Close intake — or,
//   for a proceed verdict, which is approved or cancelled but never closed,
//   Cancel intake
// - a `needs_epic` verdict on a work item that is already an Epic: Go on as
//   an Epic
export type HalfDone =
  | { readonly kind: 'close'; readonly via: 'close' | 'cancel' }
  | { readonly kind: 'epic' }
  | null;

export function halfDoneOf(
  intake: Pick<IntakeView, 'status' | 'verdict'>,
  workItem: Pick<WorkItem, 'kind' | 'status'>,
): HalfDone {
  if (!isOpenIntake(intake) || intake.status === 'approving') return null;
  if (workItem.status === 'canceled' || workItem.status === 'done') {
    return { kind: 'close', via: intake.verdict === 'proceed' ? 'cancel' : 'close' };
  }
  if (
    intake.status === 'submitted' &&
    intake.verdict === 'needs_epic' &&
    workItem.kind === 'epic'
  ) {
    return { kind: 'epic' };
  }
  return null;
}

// Start intake, Start another intake, or Continue intake — or nothing:
// - one is open: Continue intake
// - an Initiative (its change requests are its Epics'), or a closed work
//   item: nothing
// - an Epic with change requests: Start another intake, told of them
// - a Request, a Bug or Tech debt with a CR not cancelled or failed: nothing,
//   it has one change request
// - otherwise: Start intake
export type IntakeEntryKind =
  | { readonly kind: 'continue'; readonly intake: IntakeView }
  | { readonly kind: 'start'; readonly another: boolean }
  | null;

export function intakeEntryOf(
  workItem: Pick<WorkItem, 'kind' | 'status'>,
  intakes: readonly IntakeView[] | null,
  view: WorkItemChangeRequestsView | null,
): IntakeEntryKind {
  const open = intakes?.find((intake) => isOpenIntake(intake));
  if (open !== undefined) return { kind: 'continue', intake: open };
  if (workItem.kind === 'initiative') return null;
  if (workItem.status === 'canceled' || workItem.status === 'done') return null;
  const crs = view?.changeRequests ?? [];
  if (workItem.kind === 'epic') return { kind: 'start', another: crs.length > 0 };
  const live = crs.some((entry) => !ENDED.has(entry.summary.status));
  return live ? null : { kind: 'start', another: false };
}

// Why Start intake waits, or null when it does not: the work items it comes after that are not
// intaken yet (stage 4, 7a), named with what each still needs: "Waiting for RQ-15: it has no
// change request yet. Start its intake first." The screen's rule only.
export function heldBy(waitsOn: readonly string[]): string | null {
  if (waitsOn.length === 0) return null;
  const one = waitsOn.length === 1;
  return one
    ? `Waiting for ${listOf(waitsOn)}: it has no change request yet. Start its intake first.`
    : `Waiting for ${listOf(waitsOn)}: they have no change request yet. Start their intakes first.`;
}

// The repositories a work item's projects hold, by name: "rogo-mvp and
// rogo-admin".
export function repositoryNames(names: readonly string[]): string {
  return names.length === 0 ? 'its repositories' : listOf(names);
}
