// An intake as a next-actions subject (_plans/next-actions.md 7.1): its state as the reader reads it
// (`IntakeActions.explain`), and the pure parts. What an intake offers follows its status, its
// verdict and its run — the same reading `nextOfIntake` made — and every offer sends one of the
// `intake_*` services. The reader and executors are `features/next-actions/intake-subject.ts`.

import type { ActionConsequence } from '@rogo/api-schemas';
import { intakeAnswerItemSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import type { ActionCatalog, CatalogEntry } from '../../../shared/core/next-actions/ports.js';
import type { IntakeExplained } from '../ports/IntakeActions.port.js';

export const INTAKE_SUBJECT = 'intake';

export const INTAKE_KINDS = [
  'answer',
  'skip',
  'approve',
  'decide_shape',
  'continue_as_epic',
  'close',
  'rerun',
  'restart',
  'cancel',
] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];

export interface IntakeState {
  customerId: string;
  explained: IntakeExplained;
}

// An intake's id: `<customerId>:<intakeId>` (its actions take both).
export const intakeIdOf = (customerId: string, intakeId: string): string =>
  `${customerId}:${intakeId}`;

export function intakeRefOf(id: string): { customerId: string; intakeId: string } | null {
  const at = id.indexOf(':');
  return at <= 0 ? null : { customerId: id.slice(0, at), intakeId: id.slice(at + 1) };
}

// What it offers, the one that moves it first; Cancel last while it is open.
export function intakePolicy(state: IntakeState): IntakeKind[] {
  const { facts, run, ownerShape } = state.explained;
  switch (facts.status) {
    case 'asking': {
      return ['answer', 'skip', 'cancel'];
    }
    case 'approved':
    case 'closed':
    case 'approving': {
      return [];
    }
    case 'cancelled': {
      return ['restart'];
    }
    case 'failed': {
      return ['rerun', 'restart', 'cancel'];
    }
    case 'reading':
    case 'drafting': {
      return run.live ? ['cancel'] : ['rerun', 'cancel'];
    }
    default: {
      if (facts.verdict === 'proceed') return ['approve', 'cancel'];
      if (facts.verdict === 'needs_epic')
        return ownerShape === 'epic' ? ['continue_as_epic', 'cancel'] : ['decide_shape', 'cancel'];
      return ['close', 'cancel'];
    }
  }
}

const command = (entry: Omit<CatalogEntry<IntakeState> & { mode: 'command' }, 'mode'>) =>
  ({ mode: 'command', ...entry }) as CatalogEntry<IntakeState>;

export const INTAKE_CATALOG: ActionCatalog<IntakeState> = {
  answer: command({
    label: () => 'Answer',
    meaning: (s) => `Answers the analyst's questions (${s.explained.facts.waiting.join(', ')}).`,
    args: {
      form: 'intake_answers',
      schema: z.strictObject({ answers: z.array(intakeAnswerItemSchema).min(1) }),
      initial: () => ({ answers: [] }),
    },
  }),
  skip: command({
    label: () => 'Skip the questions',
    meaning: () => 'Lets the analyst go on without the answers, with your note.',
    args: {
      form: 'intake_note',
      schema: z.strictObject({ text: z.string().trim().min(1).max(8000) }),
      initial: () => ({ text: '' }),
    },
  }),
  approve: command({
    label: () => 'Approve',
    meaning: (s) =>
      `Approves version ${String(s.explained.facts.submittedVersion)}: it files ${String(s.explained.proposedChangeRequests ?? 0)} change request(s).`,
  }),
  decide_shape: command({
    label: () => 'Decide the shape',
    meaning: () => 'One change request (the analyst runs again), or an Epic.',
    args: {
      form: 'intake_shape',
      schema: z.strictObject({ shape: z.enum(['one', 'epic']) }),
      initial: () => ({ shape: 'one' }),
    },
  }),
  continue_as_epic: command({
    label: () => 'Continue as an Epic',
    meaning: () => 'Makes the work item an Epic and goes on as one.',
  }),
  close: command({
    label: () => 'Close',
    meaning: (s) => `Closes it on its verdict (${s.explained.facts.verdict ?? 'none'}).`,
  }),
  rerun: command({
    label: () => 'Run the analyst again',
    meaning: () => 'Runs the analyst again on the same intake.',
  }),
  restart: command({
    label: () => 'Start over',
    meaning: () => 'Cancels this intake and starts a new one on its work item.',
    confirm: () => 'Cancel this intake and start a new one?',
  }),
  cancel: command({
    label: () => 'Cancel',
    meaning: () => 'Cancels the intake.',
    confirm: () => 'Cancel this intake?',
  }),
};

export function intakeConsequence(_state: IntakeState, kind: string): ActionConsequence {
  if (kind === 'cancel')
    return { keeps: 'Keeps its work item.', drops: 'Drops this intake and its proposal.' };
  if (kind === 'restart')
    return { keeps: 'Keeps its work item.', drops: 'Drops this intake; a new one starts.' };
  return { keeps: 'Keeps the intake and its proposal.', drops: null };
}

export function intakeVersionOf(state: IntakeState): string {
  const { facts, run, ownerShape } = state.explained;
  return [
    facts.id,
    facts.status,
    facts.verdict ?? '-',
    String(facts.submittedVersion ?? '-'),
    String(facts.latestVersion ?? '-'),
    facts.waiting.join(','),
    String(run.live),
    ownerShape ?? '-',
  ].join(':');
}
