import { hostMergeObserved } from './apply-host-merge.js';
import { mergeOrderRecorded } from './apply-merge-order.js';
// One pure rule per CR change (_plans/one-cr-store.md, 3.2): `(document, change) → document`. The
// Postgres adapter and the fake both run this file, so they cannot drift. A rule refuses a change
// its document cannot take with `CrChangeRefusedError` — nothing is written then.

import type { CrView, CrViewAsk, CrViewInput } from '@rogo/api-schemas';
import { branchHeadOwnerOf } from '../branch-head.js';
import { FILES_RULES } from './apply-files.js';
import { INTERVENTION_RULES } from './apply-interventions.js';
import { PLAN_AMENDMENT_RULES } from './apply-plan-amendments.js';
import { PROGRESS_RULES } from './apply-progress.js';
import { RECORD_RULES } from './apply-records.js';
import { SKIP_RULES } from './apply-skips.js';
import { SUBMISSION_RULES } from './apply-submission.js';
import type { CrChange } from './changes.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';
import {
  phaseChangesRecorded,
  phaseCommitRecorded,
  phaseCreated,
  phaseStatusSet,
  phasesRedone,
  phasesSuperseded,
  runEnded,
  runOpened,
  runPlaced,
  runsRestored,
} from './runs-phases.js';
import { parseCrView } from './view.js';

// The document a rule takes, and its refusal (`document.ts`).
export { CrChangeRefusedError, type CrDocument } from './document.js';

function recoveryStarted(
  doc: CrDocument,
  change: Extract<CrChange, { kind: 'recoveryStarted' }>,
): CrDocument {
  // A new generation is always past the current one — a restart's next, a reset's draft one past
  // every generation its kept facts used (the projection checked which); never the current one or
  // an earlier one.
  if (change.generation <= doc.generation) {
    throw new CrChangeRefusedError(
      change.kind,
      `generation ${String(change.generation)} does not follow ${String(doc.generation)} for a ${change.reason}`,
    );
  }
  const view = { ...doc.view };
  delete view.hostMerge;
  return { view, generation: change.generation };
}

type Change<K extends CrChange['kind']> = Extract<CrChange, { kind: K }>;

// The view with one ask replaced, after its guard: refused when the ask is missing or its guard
// does not hold.
function withAsk(
  doc: CrDocument,
  change: Change<'askAsked' | 'askClaimed' | 'askReleased' | 'askAnswered' | 'askDelivered'>,
  guard: (ask: CrViewAsk) => string | null,
  next: (ask: CrViewAsk) => CrViewAsk,
): CrDocument {
  const asks = doc.view.asks ?? [];
  const ask = asks.find((candidate) => candidate.id === change.askId);
  if (ask === undefined) throw new CrChangeRefusedError(change.kind, `no ask ${change.askId}`);
  const why = guard(ask);
  if (why !== null) throw new CrChangeRefusedError(change.kind, `ask ${ask.id} ${why}`);
  return {
    view: { ...doc.view, asks: asks.map((one) => (one.id === ask.id ? next(one) : one)) },
    generation: doc.generation,
  };
}

function askDrafted(doc: CrDocument, change: Change<'askDrafted'>): CrDocument {
  const asks = doc.view.asks ?? [];
  if (asks.some((ask) => ask.id === change.ask.id)) {
    throw new CrChangeRefusedError(change.kind, `ask ${change.ask.id} exists`);
  }
  return { view: { ...doc.view, asks: [...asks, change.ask] }, generation: doc.generation };
}

function askAsked(doc: CrDocument, change: Change<'askAsked'>): CrDocument {
  return withAsk(
    doc,
    change,
    (ask) => (ask.state === 'drafted' ? null : `is ${ask.state}, not drafted`),
    (ask) => ({ ...ask, state: 'asked', ticketId: change.ticketId, sessionId: change.sessionId }),
  );
}

function askClaimed(doc: CrDocument, change: Change<'askClaimed'>): CrDocument {
  return withAsk(
    doc,
    change,
    (ask) => (ask.claimedAt === null && ask.answers === null ? null : 'is claimed or answered'),
    (ask) => ({ ...ask, claimedAt: change.at }),
  );
}

function askReleased(doc: CrDocument, change: Change<'askReleased'>): CrDocument {
  return withAsk(
    doc,
    change,
    (ask) => (ask.answers === null ? null : 'is answered'),
    (ask) => ({ ...ask, claimedAt: null }),
  );
}

function askAnswered(doc: CrDocument, change: Change<'askAnswered'>): CrDocument {
  return withAsk(
    doc,
    change,
    (ask) => (ask.answers === null ? null : 'is answered'),
    (ask) => ({
      ...ask,
      answers: change.answers,
      answeredBy: change.by,
      answeredAt: change.at,
    }),
  );
}

function askDelivered(doc: CrDocument, change: Change<'askDelivered'>): CrDocument {
  return withAsk(
    doc,
    change,
    (ask) => (ask.deliveredAt === null ? null : 'is delivered'),
    (ask) => ({ ...ask, deliveredAt: change.at }),
  );
}

// Whether an ask can be withdrawn `from` its state: never shown, or open when its run closed.
export function askWithdrawable(ask: CrViewAsk, from: 'drafted' | 'open'): boolean {
  if (ask.state === 'drafted') return true;
  return from === 'open' && ask.state === 'asked' && ask.answers === null;
}

function askWithdrawn(doc: CrDocument, change: Change<'askWithdrawn'>): CrDocument {
  const asks = doc.view.asks ?? [];
  const ids = new Set(change.askIds);
  for (const id of ids) {
    const ask = asks.find((candidate) => candidate.id === id);
    if (ask === undefined || !askWithdrawable(ask, change.from)) {
      throw new CrChangeRefusedError(change.kind, `ask ${id} cannot be withdrawn`);
    }
  }
  return {
    view: {
      ...doc.view,
      asks: asks.map((ask) => (ids.has(ask.id) ? { ...ask, state: 'withdrawn' } : ask)),
    },
    generation: doc.generation,
  };
}

// The stop a document holds, or the one before anything set it.
function stopOfView(view: CrView): NonNullable<CrView['control']>['stop'] {
  return (
    view.control?.stop ?? {
      after: null,
      state: 'before',
      stepIndex: null,
      epoch: 0,
      arrivedAt: null,
      leftAt: null,
      passedAt: null,
    }
  );
}

function withStop(doc: CrDocument, stop: NonNullable<CrView['control']>['stop']): CrDocument {
  return {
    view: { ...doc.view, control: { ...doc.view.control, stop } },
    generation: doc.generation,
  };
}

// The parameter, once per start: a start writes it, a stranded reset's next start writes it again;
// the run's place against it is left as it was.
function stopSet(doc: CrDocument, change: Change<'stopSet'>): CrDocument {
  return withStop(doc, {
    ...stopOfView(doc.view),
    after: change.after,
    source: change.source ?? { kind: 'unknown' },
    ...(change.predecessorsOverridden === true && { predecessorsOverridden: true }),
  });
}

// Where the run is against its stop, as it says: an arrival is a new epoch (a redo through the stop
// arrives again) and clears the last leave; a leave answers the current arrival; a pass is a run
// with no wait. An arrival older than the current one is refused.
function stopReached(doc: CrDocument, change: Change<'stopReached'>): CrDocument {
  const stop = stopOfView(doc.view);
  if (change.epoch < stop.epoch) {
    throw new CrChangeRefusedError(
      change.kind,
      `arrival ${String(change.epoch)} is older than ${String(stop.epoch)}`,
    );
  }
  const base = { ...stop, after: stop.after ?? change.stopAfter, stepIndex: change.stepIndex };
  switch (change.at) {
    case 'arrived': {
      return withStop(doc, {
        ...base,
        state: 'arrived',
        epoch: change.epoch,
        arrivedAt: change.when,
        leftAt: null,
      });
    }
    case 'left': {
      if (stop.state !== 'arrived' || change.epoch !== stop.epoch) {
        throw new CrChangeRefusedError(change.kind, `no arrival ${String(change.epoch)} to leave`);
      }
      return withStop(doc, { ...base, state: 'left', leftAt: change.when });
    }
    case 'passed': {
      return withStop(doc, {
        ...base,
        state: 'passed',
        epoch: change.epoch,
        passedAt: change.when,
      });
    }
  }
}

// Once per ask: a second record of the same ask is refused.
function disputeRecorded(doc: CrDocument, change: Change<'disputeRecorded'>): CrDocument {
  const disputes = doc.view.disputes ?? [];
  if (disputes.some((dispute) => dispute.askId === change.dispute.askId)) {
    throw new CrChangeRefusedError(change.kind, `ask ${change.dispute.askId} is recorded`);
  }
  return {
    view: { ...doc.view, disputes: [...disputes, change.dispute] },
    generation: doc.generation,
  };
}

// ── Control inputs (Phase 6.5) ─────────────────────────────────────────────────────────────────
//
// The foreign key `cr_control_inputs.change_request_id → change_requests` is the input's place in
// its change request's document; its primary key (`id`) and its unique key (change request,
// source kind, source id) are `inputCreated`'s refusals below — one input per id and per source in
// a document (contract: "a control input’s id and its source are each one input of the
// document"). An id is no longer unique across change requests: every reader names its change
// request.

// The dispositions a receipt never moves (a delayed acknowledgement never regresses them).
const FINAL_INPUTS: ReadonlySet<CrViewInput['disposition']> = new Set([
  'applied',
  'refused',
  'superseded_by_restart',
]);

export function inputIsFinal(input: CrViewInput): boolean {
  return FINAL_INPUTS.has(input.disposition);
}

// The inputs the workflow has not finished with: the cross-CR sweep delivers them again, and a
// restart supersedes them.
export function inputIsOpen(input: CrViewInput): boolean {
  return input.disposition === 'pending' || input.disposition === 'accepted';
}

// The index column the store keeps beside the document (`cr.pending_inputs`): its open inputs,
// oldest first, for the cross-CR sweep (`index.pendingInputs`).
export interface CrPendingInputEntry {
  readonly id: string;
  readonly at: string;
}

export function pendingInputsOf(view: CrView): CrPendingInputEntry[] {
  return (view.inputs ?? [])
    .filter((input) => inputIsOpen(input))
    .map((input) => ({ id: input.id, at: input.createdAt }))
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function inputCreated(doc: CrDocument, change: Change<'inputCreated'>): CrDocument {
  const inputs = doc.view.inputs ?? [];
  const { id, source } = change.input;
  if (change.input.input.id !== id || change.input.input.source.kind !== source.kind) {
    throw new CrChangeRefusedError(change.kind, `input ${id} names another envelope`);
  }
  if (change.input.input.source.id !== source.id) {
    throw new CrChangeRefusedError(change.kind, `input ${id} names another source`);
  }
  if (inputs.some((input) => input.id === id)) {
    throw new CrChangeRefusedError(change.kind, `input ${id} exists`);
  }
  if (inputs.some((input) => input.source.kind === source.kind && input.source.id === source.id)) {
    throw new CrChangeRefusedError(
      change.kind,
      `source ${source.kind}:${source.id} already has an input`,
    );
  }
  return {
    view: { ...doc.view, inputs: [...inputs, change.input] },
    generation: doc.generation,
  };
}

function inputRecorded(doc: CrDocument, change: Change<'inputRecorded'>): CrDocument {
  const inputs = doc.view.inputs ?? [];
  const input = inputs.find((candidate) => candidate.id === change.inputId);
  if (input === undefined)
    throw new CrChangeRefusedError(change.kind, `no input ${change.inputId}`);
  if (change.receipt.inputId !== input.id) {
    throw new CrChangeRefusedError(
      change.kind,
      `the receipt names input ${change.receipt.inputId}`,
    );
  }
  if (inputIsFinal(input)) {
    throw new CrChangeRefusedError(change.kind, `input ${input.id} is ${input.disposition}`);
  }
  return {
    view: {
      ...doc.view,
      inputs: inputs.map((one) =>
        one.id === input.id
          ? {
              ...one,
              disposition: change.disposition,
              receipt: change.receipt,
              updatedAt: change.at,
            }
          : one,
      ),
    },
    generation: doc.generation,
  };
}

function inputsSuperseded(doc: CrDocument, change: Change<'inputsSuperseded'>): CrDocument {
  const inputs = doc.view.inputs ?? [];
  const ids = new Set(change.inputIds);
  for (const id of ids) {
    const input = inputs.find((candidate) => candidate.id === id);
    if (input === undefined || !inputIsOpen(input)) {
      throw new CrChangeRefusedError(change.kind, `input ${id} is not open`);
    }
  }
  return {
    view: {
      ...doc.view,
      inputs: inputs.map((input) =>
        ids.has(input.id)
          ? { ...input, disposition: 'superseded_by_restart', updatedAt: change.at }
          : input,
      ),
    },
    generation: doc.generation,
  };
}

// ── Evidence (Phase 6.6) ───────────────────────────────────────────────────────────────────────
//
// The foreign key `cr_evidence.change_request_id → change_requests` is the evidence's place in its
// change request's document; its primary key (`id`) and its unique key (change request,
// generation, key) are `evidenceSaved`'s refusals below (contract: "evidence is one entry per id
// and per generation and key"). The generation check `PrismaCrEvidence` made against the state
// projection is the store's fence and this rule's: evidence is written only at the generation the
// document is at (contract: "evidence of another generation is refused").
function evidenceSaved(doc: CrDocument, change: Change<'evidenceSaved'>): CrDocument {
  const evidence = doc.view.evidence ?? [];
  const entry = change.evidence;
  if (entry.generation !== doc.generation) {
    throw new CrChangeRefusedError(
      change.kind,
      `evidence of generation ${String(entry.generation)} at generation ${String(doc.generation)}`,
    );
  }
  if (evidence.some((one) => one.id === entry.id)) {
    throw new CrChangeRefusedError(change.kind, `evidence ${entry.id} exists`);
  }
  if (evidence.some((one) => one.generation === entry.generation && one.key === entry.key)) {
    throw new CrChangeRefusedError(
      change.kind,
      `generation ${String(entry.generation)} already has evidence ${entry.key}`,
    );
  }
  return { view: { ...doc.view, evidence: [...evidence, entry] }, generation: doc.generation };
}

function branchHeadRecorded(doc: CrDocument, change: Change<'branchHeadRecorded'>): CrDocument {
  const owner = branchHeadOwnerOf(doc.view, doc.generation);
  if (
    change.head.generation !== owner.generation ||
    change.head.runId !== owner.runId ||
    change.head.afterPhaseCommitSha !== owner.afterPhaseCommitSha
  ) {
    throw new CrChangeRefusedError(
      change.kind,
      'the code branch moved to another phase, run or generation',
    );
  }
  return { view: { ...doc.view, branchHead: change.head }, generation: doc.generation };
}

// The base's checks: the latest replaces what was there, fenced to the run that writes it
// (early-lint-and-lint-limits 4.11). A fact that names its run and generation is refused in another
// generation than the one it started in, and a result (anything but `running`) is refused unless
// its own run still holds the fact — so a run that lost the fact (a recovery, a newer run) never
// writes over it. A `running` fact takes the fact over: a newer run starts. A fact naming no run
// (one recorded before the fence) is applied as before.
function baseVerificationRecorded(
  doc: CrDocument,
  change: Change<'baseVerificationRecorded'>,
): CrDocument {
  const { result } = change;
  if (result.generation !== undefined && result.generation !== doc.generation)
    throw new CrChangeRefusedError(
      change.kind,
      `run ${result.runId ?? '?'} started in generation ${String(result.generation)}, the document is in ${String(doc.generation)}`,
    );
  if (result.runId !== undefined && result.outcome !== 'running') {
    const holder = doc.view.baseVerification?.runId;
    if (holder !== result.runId)
      throw new CrChangeRefusedError(
        change.kind,
        `run ${result.runId} does not hold the base fact (${holder ?? 'none'} does)`,
      );
  }
  return { view: { ...doc.view, baseVerification: result }, generation: doc.generation };
}

// One rule per change kind: adding a kind to `CrChange` without its rule does not compile.
type CrRules = {
  readonly [K in CrChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};
const RULES: CrRules = {
  hostMergeObserved,
  recoveryStarted,
  askDrafted,
  askAsked,
  askClaimed,
  askReleased,
  askAnswered,
  askDelivered,
  askWithdrawn,
  stopSet,
  stopReached,
  disputeRecorded,
  // ── Phase 6.3, 6.4: the CR's own records (`apply-records.ts`) ──
  ...RECORD_RULES,
  // Phase 6.5, 6.6
  inputCreated,
  inputRecorded,
  inputsSuperseded,
  evidenceSaved,
  branchHeadRecorded,
  baseVerificationRecorded,
  mergeOrderRecorded,
  // Run history (6.1).
  runOpened,
  runEnded,
  runPlaced,
  runsRestored,
  // Implementation phases (6.2).
  phaseCreated,
  phaseStatusSet,
  phaseCommitRecorded,
  phasesSuperseded,
  phasesRedone,
  phaseChangesRecorded,
  // A running step's interventions (7.1, `apply-interventions.ts`).
  ...INTERVENTION_RULES,
  // The workflow's progress (8.2, `apply-progress.ts`).
  ...PROGRESS_RULES,
  ...SUBMISSION_RULES,
  // The plan steps skipped (`apply-skips.ts`).
  ...SKIP_RULES,
  // The plan steps amended (`apply-plan-amendments.ts`).
  ...PLAN_AMENDMENT_RULES,
  ...FILES_RULES,
};

// The rule for a change, then the document checked against its schema.
export function applyCrChange(doc: CrDocument, change: CrChange): CrDocument {
  const rule = RULES[change.kind] as (doc: CrDocument, change: CrChange) => CrDocument;
  const next = rule(doc, change);
  return { view: parseCrView(next.view), generation: next.generation };
}

// The operation id of the n-th change (0-based) of one write (`ICrStore.applyChanges`): the first
// is the write's own, each later one `<opId>#<n>`.
export function changeOpId(opId: string, index: number): string {
  return index === 0 ? opId : `${opId}#${String(index + 1)}`;
}

const PROGRESS_STAMP: ReadonlySet<string> = new Set(['at', 'correlationId', 'reason']);

// Whether a stored receipt's change is the one applied again (the fence's `same`), compared
// canonically: a progress change by what it writes, never by its stamp — the time, correlation id
// and reason a retried write stamps afresh (8.2) — so a repeated progress write is its receipt.
export function sameCrChange(
  a: CrChange,
  b: CrChange,
  canonical: (value: unknown) => string,
): boolean {
  const unstamped = (change: CrChange): unknown =>
    change.kind === 'progressWritten' || change.kind === 'progressAdvanced'
      ? Object.fromEntries(Object.entries(change).filter(([key]) => !PROGRESS_STAMP.has(key)))
      : change;
  return canonical(unstamped(a)) === canonical(unstamped(b));
}

// The changes that start a generation.
const STARTS_GENERATION: ReadonlySet<CrChange['kind']> = new Set(['recoveryStarted']);

// What a write does, by the store's order of checks (one-cr-store 3.1, 3.4) — for the Postgres
// adapter and the fake alike: the generation (a mismatch is final), the receipt of its operation id
// (the same change returns it, another is refused), then the version. A retried `recoveryStarted`
// whose first try moved the generation is that write's own receipt, not an old generation's.
export type CrFenceDecision = 'apply' | 'repeated' | 'generation' | 'receipt' | 'stale';

export function crFenceDecision(input: {
  readonly row: { readonly generation: number; readonly version: number };
  readonly fence: { readonly generation: number; readonly version: number };
  readonly change: CrChange;
  // The change stored under the fence's operation id, when one is.
  readonly receipt: CrChange | null;
  readonly same: (a: CrChange, b: CrChange) => boolean;
}): CrFenceDecision {
  const { row, fence, change, receipt, same } = input;
  const repeat = receipt !== null && same(receipt, change);
  if (fence.generation !== row.generation) {
    const startedThis =
      repeat &&
      STARTS_GENERATION.has(change.kind) &&
      'generation' in change &&
      change.generation === row.generation;
    return startedThis ? 'repeated' : 'generation';
  }
  if (receipt !== null) return repeat ? 'repeated' : 'receipt';
  return fence.version === row.version ? 'apply' : 'stale';
}
