// A change request's park as a next-actions subject (_docs/features/next-actions.md, "How a subject
// plugs in — the park"; _plans/next-actions.md 4.1–4.2): its state as the reader reads it, and the
// pure parts — the policy, the wording, what each kind keeps or drops, and the version an act must
// match. The reader and the executors are the presentation ring's
// (`features/next-actions/park-subject.ts`).
//
// The workflow already answers what a park allows: `park.allowedInputs`. The policy narrows it to
// what a person or an agent sends from outside — never `preview_available` (a system input), and
// not `verdict` / `ask_answer`, which are the ticket's and the ask's subjects — and drops Override
// and Resume while the park is its own merge conflict (the merge tool is the way out).

import {
  type ActionConsequence,
  type CrStatePark,
  crFindingDecisionSchema,
  type StopPointExplanation,
} from '@rogo/api-schemas';
import { z } from 'zod';

import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { ActionCatalog, CatalogEntry } from '../../../shared/core/next-actions/ports.js';
import { canonicalJson } from '../state/projection.js';

export const PARK_SUBJECT = 'park';

// Every kind a park can ever offer.
export const PARK_KINDS = [
  'resume',
  'override',
  'grant_rounds',
  'decide_finding',
  'carry_on',
  'redo',
  'stop_release',
] as const;
export type ParkKind = (typeof PARK_KINDS)[number];

// What a redo of this park would do: the step it goes back to and what it drops, from the redo
// preview (`whatARetryDrops`); null when no redo can be aimed (no definition, no such step).
export interface ParkRedo {
  activityType: string;
  phaseId: string | null;
  label: string;
  drops: string | null;
}

export interface ParkState {
  stopExplanation?: StopPointExplanation | undefined;
  changeRequestId: string;
  generation: number;
  park: CrStatePark;
  // The review gate it parked, when it parked one; `closer`: a readable closer record.
  gate: { producer: string; phaseId: string | null; stepIndex: number; closer: boolean } | null;
  redo: ParkRedo | null;
  // The base check stopped it (`base_red`): the way on is the target branch fixed and the CR
  // started over on its new head — its redo is a Restart, from the first step, with `updateBase`.
  restart?: boolean;
  // The step-in a `stepped_in` park waits on.
  stepInId: string | null;
  // A person's (or the Dispatcher's) pause over the park: its Resume is the pause's to undo
  // (`resume_cr`), so the park offers none while it lasts.
  paused?: boolean;
}

// The fence an act must match: what `sendControlSignal`'s captured identity holds (generation,
// lifecycle, position, park, paused), as a digest, so `act` refuses everything the routes refuse.
export function parkVersionOf(fence: {
  crId: string;
  generation: number;
  lifecycle: unknown;
  position: unknown;
  park: unknown;
  paused: boolean;
}): string {
  return sha256(canonicalJson(fence)).slice(0, 32);
}

const isKind = (input: string): input is ParkKind =>
  (PARK_KINDS as readonly string[]).includes(input);

// The park's own merge conflict: its cause is the base check's refusal.
export function parksOnItsConflict(park: CrStatePark): boolean {
  return park.cause.code === 'base_conflict';
}

export function parkPolicy(state: ParkState): ParkKind[] {
  const { park } = state;
  return park.allowedInputs.filter(isKind).filter((kind) => {
    if (kind === 'decide_finding')
      return park.kind === 'gate_blocked' && park.finding !== undefined;
    if (parksOnItsConflict(park) && (kind === 'override' || kind === 'resume')) return false;
    // A closer's acceptance needs its readable record (`assertCloserSnapshot`).
    if (kind === 'override' && park.kind === 'closer' && state.gate?.closer !== true) return false;
    if (kind === 'redo' && state.redo === null) return false;
    if (kind === 'carry_on' && state.stepInId === null) return false;
    if (kind === 'resume' && state.paused === true) return false;
    return true;
  });
}

const notConverging = (state: ParkState): boolean => state.park.cause.code === 'not_converging';
const gateDefect = (state: ParkState): boolean => state.park.cause.code === 'gate_defect';
const lane = (state: ParkState): string =>
  state.park.exhaustedBudget === 'checks' ? 'local check failures' : 'review rounds';
const command = <S>(entry: Omit<CatalogEntry<S> & { mode: 'command' }, 'mode'>) =>
  ({ mode: 'command', ...entry }) as CatalogEntry<S>;

function resumeLabel(state: ParkState): string {
  if (gateDefect(state)) return 'Retry after fixing the check';
  return notConverging(state) ? 'Revise again' : 'Resume';
}
function resumeMeaning(state: ParkState): string {
  if (gateDefect(state))
    return 'Runs the step again after the repeated refusal in its submit check has been fixed.';
  if (notConverging(state))
    return 'Runs another revise on the same branch, with the reviews’ findings.';
  return 'Runs the step again on the same branch.';
}

export const PARK_CATALOG: ActionCatalog<ParkState> = {
  decide_finding: command<ParkState>({
    label: () => 'Decide this finding',
    personOnly: true,
    meaning: ({ park }) => {
      const issue = park.finding;
      return issue === undefined
        ? 'Resolve only this finding.'
        : `${issue.obligationId ?? 'Defect in this change'}: ${issue.problem} Required: ${issue.toHold} Doer (${issue.status}): ${issue.response} Reviewer: ${issue.reviewerReason}`;
    },
    args: {
      form: 'decide_finding',
      schema: crFindingDecisionSchema
        .omit({ findingId: true })
        .extend({ origin: crFindingDecisionSchema.shape.findingId }),
      initial: ({ park }) => ({
        origin: park.finding?.findingId,
        deliveryRecordId: park.finding?.deliveryRecordId,
        decision: 'require_fix',
        reason: '',
      }),
    },
  }),
  resume: command<ParkState>({
    label: resumeLabel,
    meaning: resumeMeaning,
  }),
  override: command<ParkState>({
    label: () => 'Accept as it stands',
    meaning: (s) =>
      s.park.kind === 'closer'
        ? 'Accepts the phase with its blocked steps and goes on.'
        : 'Accepts the work as it stands, over the review, and goes on.',
    args: {
      form: 'override_reason',
      schema: z.strictObject({ reason: z.string().trim().min(1).max(4000) }),
      initial: () => ({ reason: '' }),
    },
  }),
  grant_rounds: command<ParkState>({
    label: (s) => `Grant ${lane(s)} and continue`,
    meaning: (s) => `Gives the gate more ${lane(s)} and goes on with its existing findings.`,
    args: {
      form: 'grant_rounds',
      schema: z.strictObject({ rounds: z.number().int().positive().max(100) }),
      initial: () => ({ rounds: 1 }),
    },
  }),
  carry_on: command<ParkState>({
    label: () => 'Carry on',
    meaning: () => 'Hands the step back to its run, from where the person stepped in.',
    personOnly: true,
  }),
  redo: command<ParkState>({
    label: (s) => (s.restart === true ? 'Restart' : `Redo from ${s.redo?.label ?? 'the step'}`),
    meaning: (s) =>
      s.restart === true
        ? 'Starts the change request again from its first step, on the target branch as it is now — once the base is fixed there.'
        : `Starts the work again from ${s.redo?.label ?? 'the step'}.`,
    args: {
      form: 'redo',
      schema: z.strictObject({
        activityType: z.string().min(1).max(100),
        phaseId: z.string().min(1).optional(),
        instructions: z.string().max(8000).optional(),
        updateBase: z.boolean().optional(),
      }),
      initial: (s) => ({
        activityType: s.redo?.activityType ?? '',
        ...(s.redo?.phaseId == null ? {} : { phaseId: s.redo.phaseId }),
        ...(s.restart === true && { updateBase: true }),
      }),
    },
    confirm: (s) => (s.redo?.drops == null ? null : `${s.redo.drops} Redo anyway?`),
  }),
  // A person's release is a command: overlapping work never refuses it (the api releases it and
  // pauses it as the Dispatcher's pause, `releaseChangeRequest`).
  stop_release: command<ParkState>({
    label: () => 'Release into implementation',
    meaning: (state) =>
      state.stopExplanation?.next ?? 'Releases it from its stop point into implementation.',
  }),
};

const KEEPS: ActionConsequence = { keeps: 'Keeps the branch and its work.', drops: null };

export function parkConsequence(state: ParkState, kind: string): ActionConsequence {
  if (kind !== 'redo' || state.redo === null) return KEEPS;
  const { redo } = state;
  const preview = {
    href: `/change-requests/${state.changeRequestId}?step=${encodeURIComponent(redo.activityType)}&act=redo`,
    label: 'preview',
  };
  return {
    keeps: `Keeps everything before ${redo.label}.`,
    drops: redo.drops,
    preview,
  };
}
