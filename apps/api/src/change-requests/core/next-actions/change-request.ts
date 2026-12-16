// A change request as a next-actions subject (_plans/next-actions.md 8.1): what can be done about
// an attention no other subject answers — a draft whose turn has come or that comes after ended
// work, a quiet step, a run nothing picks up, a workflow that cannot replay, a merge conflict with
// the target branch, a person's step-in. A park, a ticket, an ask and a pause are their own
// subjects (`park.ts`, `ticket.ts`, the Dispatcher's pause); this one answers the rest, so the
// Dashboard and the facts read every attention's actions as offers. The reader and executors are
// `features/next-actions/change-request-subject.ts`.

import type { ActionConsequence } from '@rogo/api-schemas';

import type { ActionCatalog, CatalogEntry } from '../../../shared/core/next-actions/ports.js';
import { crActHref, crHref } from '../domain/cr-href.js';

export const CHANGE_REQUEST_SUBJECT = 'change_request';

// The attentions this subject answers, by the in-flight attention kind they come from.
export type CrAttentionKind =
  | 'quiet'
  | 'not_picked_up'
  | 'cannot_replay'
  | 'base_conflict'
  | 'stepped_in'
  | 'stepped_in_long';

export type CrSubjectState =
  // A draft: its turn has come (`ready`), or what it comes after failed or was cancelled
  // (`ended`).
  | { kind: 'draft'; changeRequestId: string; readiness: 'ready' | 'ended' }
  | { kind: CrAttentionKind; changeRequestId: string; activityType: string | null };

export const CHANGE_REQUEST_KINDS = [
  'start',
  'start_anyway',
  'cancel',
  'resolve_conflict',
  'redo',
  'open_session',
  'open',
] as const;

export function changeRequestPolicy(state: CrSubjectState): string[] {
  switch (state.kind) {
    case 'draft': {
      // Start anyway on a ready draft too: past an overlap warning (with the Dispatcher off) a
      // refused Start leaves a person nothing else to send.
      return state.readiness === 'ready' ? ['start', 'start_anyway'] : ['start_anyway', 'cancel'];
    }
    case 'base_conflict': {
      return ['resolve_conflict', 'open'];
    }
    // Redo from the step it is at: it stops the stranded run and starts the next on the current
    // code (the one redo).
    case 'cannot_replay': {
      return ['redo', 'open'];
    }
    case 'stepped_in':
    case 'stepped_in_long': {
      return ['open_session'];
    }
    case 'quiet':
    case 'not_picked_up': {
      return ['open'];
    }
  }
}

const command = <S>(entry: Omit<CatalogEntry<S> & { mode: 'command' }, 'mode'>) =>
  ({ mode: 'command', ...entry }) as CatalogEntry<S>;
const navigate = <S>(entry: Omit<CatalogEntry<S> & { mode: 'navigate' }, 'mode'>) =>
  ({ mode: 'navigate', ...entry }) as CatalogEntry<S>;

const stepOf = (s: CrSubjectState): string | null => (s.kind === 'draft' ? null : s.activityType);

export const CHANGE_REQUEST_CATALOG: ActionCatalog<CrSubjectState> = {
  start: command<CrSubjectState>({
    label: () => 'Start',
    meaning: () => 'Starts the draft.',
  }),
  // Past an ended predecessor and an overlap warning: a person's call, never the Dispatcher's.
  start_anyway: command<CrSubjectState>({
    label: () => 'Start anyway',
    meaning: (s) =>
      s.kind === 'draft' && s.readiness === 'ended'
        ? 'Starts the draft although what it comes after failed or was cancelled.'
        : 'Starts the draft past a warning that it overlaps started work.',
    personOnly: true,
    confirm: (s) =>
      s.kind === 'draft' && s.readiness === 'ended'
        ? 'What it comes after failed or was cancelled. Start it anyway?'
        : 'It may overlap started work. Start it anyway?',
  }),
  cancel: navigate<CrSubjectState>({
    label: () => 'Cancel',
    meaning: () => "Opens the draft's page, where it is deleted.",
    href: (s) => crHref(s.changeRequestId),
  }),
  resolve_conflict: navigate<CrSubjectState>({
    label: () => 'Resolve the conflicts',
    meaning: () => 'Opens the merge conflict tool, where every conflict is decided.',
    href: (s) => `${crHref(s.changeRequestId)}/merge-conflict`,
  }),
  redo: navigate<CrSubjectState>({
    label: () => 'Redo',
    meaning: () => 'Opens the redo of the step it is at, on the current code.',
    href: (s) => crActHref(s.changeRequestId, 'redo', stepOf(s)),
  }),
  open_session: navigate<CrSubjectState>({
    label: () => 'Open session',
    meaning: () => "Opens the run's thread on the step, where you chat and carry on.",
    href: (s) => crHref(s.changeRequestId, stepOf(s)),
  }),
  open: navigate<CrSubjectState>({
    label: () => 'Open',
    meaning: () => "Opens the change request's page on its step.",
    href: (s) => crHref(s.changeRequestId, stepOf(s)),
  }),
};

const KEEPS: ActionConsequence = { keeps: 'Keeps the work so far.', drops: null };

export function changeRequestConsequence(_state: CrSubjectState, kind: string): ActionConsequence {
  return kind === 'redo'
    ? {
        keeps: 'Keeps the work before the step.',
        drops: 'Drops the stranded run from the step on.',
      }
    : KEEPS;
}

// A subject's version: what it is now, so an offer shown on an older one is refused.
export function changeRequestVersionOf(state: CrSubjectState, since: string | null): string {
  const at = state.kind === 'draft' ? state.readiness : state.kind;
  return `${state.changeRequestId}:${at}:${since ?? '-'}`;
}
