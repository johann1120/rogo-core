// What `unblock_cr` does about one classified block (_plans/dispatcher-keeps-work-moving.md 3.3,
// 3.5, 3.8, 3.9): the row, the act of its ladder not yet tried on this block, the budget, and
// whether it may act with no person. Pure — the read and the act both call it, so they always name
// the same action (3.7).
//
// In order; the first that answers wins:
//   1. Escalate rows (cannot_replay, gate_exhausted, an unknown no model classed) → a person's.
//   2. The ladder: the first act of the row not yet tried on this block (same step, same
//      fingerprint). None left → escalate: the same act on an unchanged block is not taken again.
//      A repeatable row's act already sent in this stuck spell → wait for what comes of it.
//   3. The budget: the row's allowance per step (an interrupted step's resumes, a transient step's
//      retries with a repeat on the same fingerprint counted twice, a provider's retries once it is
//      back). Spent → escalate.
//   4. Safety, for every act, approved or not: never while its provider cools down or its route is
//      degraded → wait.
//   5. Backoff (transient): the next retry waits twice as long as the one before → wait.
//   6. Alone (no person): a safe row (interrupted, transient, provider_down; park_resume under its
//      Decide gate), switched on, the caller not holding new work, under the acts per stuck spell,
//      no person touched it since it got stuck, not a review gate's park, no other owner acted on
//      the park — and past the grace period (else: wait, then that act). Otherwise the act is a
//      suggestion a person approves. A model's class is always a suggestion.

import { countOf } from '@rogo/api-schemas/primitives';
import type {
  UnblockAction,
  UnblockClass,
  UnblockFacts,
  UnblockHistoryEntry,
  UnblockRowId,
} from '../ports/Unblock.port.js';

import type { Classification } from './classify.js';
import { switchedOn, type UnblockConfig } from './config.js';
import {
  actsInSpell,
  actsOn,
  allowanceUsed,
  lastActOn,
  sentInSpell,
  triedOnBlock,
} from './history.js';
import { NO_ACT, rowOf } from './table.js';

export interface ChooseInput {
  readonly facts: UnblockFacts;
  readonly c: Classification;
  // Newest first.
  readonly entries: readonly UnblockHistoryEntry[];
  readonly config: UnblockConfig;
  // The per-change-request bounds, read for this change request.
  readonly retryAllowance: number;
  readonly maxInterruptResumes: number;
  readonly now: Date;
  readonly held: string | null;
  // Park triage's answer, for an error of no known class: the class a model named, and whether its
  // `park_resume` row would act (its Decide gate). Null when not read.
  readonly model: { readonly class: UnblockClass | null; readonly parkResumes: boolean } | null;
}

export interface Choice {
  readonly row: UnblockRowId;
  readonly action: UnblockAction;
  readonly why: string;
  readonly alone: boolean;
  readonly needsApproval: boolean;
  readonly switchedOn: boolean;
  // A model named the class: never alone.
  readonly byModel: boolean;
  readonly waitUntil: Date | null;
  // The act a person's approval sends now: the action itself, the act a grace period, a backoff or
  // a spent budget holds back; null when nothing may be sent (a provider not back, a row that only
  // escalates, a ladder tried out on an unchanged block). An approval stands for the policy, never
  // for safety.
  readonly approvable: UnblockAction | null;
  readonly budget: {
    readonly allowance: number | null;
    readonly used: number;
    readonly actsThisSpell: number;
    readonly maxActsPerSpell: number;
  };
}

interface Budget {
  readonly allowance: number | null;
  readonly used: number;
}

// The row the class leads to: a model's class for an unknown error, park triage's Resume when its
// Decide gate passes.
function rowFor(input: ChooseInput): { row: UnblockRowId; byModel: boolean } {
  const { c, model } = input;
  if (c.class !== 'unknown') return { row: c.class, byModel: false };
  if (model?.parkResumes === true) return { row: 'park_resume', byModel: false };
  if (model?.class !== null && model?.class !== undefined && model.class !== 'unknown') {
    return { row: model.class, byModel: true };
  }
  return { row: 'unknown', byModel: false };
}

function budgetOf(input: ChooseInput, row: UnblockRowId): Budget {
  const { entries, c, facts, config } = input;
  switch (row) {
    case 'interrupted': {
      return { allowance: input.maxInterruptResumes, used: facts.park?.interruptResumes ?? 0 };
    }
    case 'transient': {
      return {
        allowance: input.retryAllowance,
        used: allowanceUsed(entries, row, c.stepKey, c.fingerprint),
      };
    }
    case 'provider_down': {
      return { allowance: config.maxWaitRetries, used: actsOn(entries, row, c.stepKey).length };
    }
    default: {
      return { allowance: rowOf(row).allowance, used: actsOn(entries, row, c.stepKey).length };
    }
  }
}

function backoffUntil(input: ChooseInput, row: UnblockRowId, used: number): Date | null {
  if (row !== 'transient' || used === 0) return null;
  const last = lastActOn(input.entries, row, input.c.stepKey);
  if (last === null) return null;
  const wait = input.config.backoffMs * 2 ** Math.max(0, used - 1);
  return new Date(last.at.getTime() + wait);
}

// Why it may not act alone, or null when it may.
function notAlone(input: ChooseInput, row: UnblockRowId, actsThisSpell: number): string | null {
  const { facts, c, config, held } = input;
  const safe = rowOf(row).safe;
  if (!safe) return 'this row never acts alone: a person approves it';
  if (row === 'park_resume') {
    // Its switch is its Decide gate, read already.
  } else if (!switchedOn(config, row)) {
    return 'act is switched off for this row: it records what it would do';
  }
  if (held !== null) return `new work is held (${held})`;
  if (actsThisSpell >= config.maxActsPerSpell) {
    return `it acted ${countOf(actsThisSpell, 'time')} while stuck this way: the next is a person's`;
  }
  const touch = facts.personTouch;
  if (touch !== null && touch.at.getTime() >= c.since.getTime()) {
    return `${touch.by} touched it since it got stuck (${touch.what})`;
  }
  if (row !== 'interrupted' && facts.park?.gate === true) {
    return "a review gate's park is a person's";
  }
  if (row !== 'park_resume' && row !== 'interrupted' && facts.parkActedBy !== null) {
    return `${facts.parkActedBy} acted on this park already`;
  }
  return null;
}

// 2. The ladder's next act, or why there is none: a repeatable row's act sent in this spell
// already (once per park: what came of it is waited for), or every act tried on this block.
function nextAct(
  input: ChooseInput,
  row: UnblockRowId,
):
  | { readonly action: UnblockAction }
  | { readonly stop: 'wait' | 'escalate'; readonly why: string } {
  const { entries, c } = input;
  const spec = rowOf(row);
  const tried = triedOnBlock(entries, row, c.stepKey, c.fingerprint);
  const action = spec.repeatable ? spec.ladder[0] : spec.ladder.find((a) => !tried.has(a));
  if (action === undefined) {
    const done = spec.ladder.filter((a) => tried.has(a)).join(', ');
    return {
      stop: 'escalate',
      why: `${done} already tried on this block, and it came back unchanged: a person's.`,
    };
  }
  if (spec.repeatable && sentInSpell(entries, c.spell, action)) {
    return {
      stop: 'wait',
      why: `${action} was sent for this block already; waiting for what comes of it.`,
    };
  }
  return { action };
}

// 3. A spent budget, in words.
function spentWords(row: UnblockRowId, budget: Budget): string {
  const used = String(budget.used);
  const allowance = String(budget.allowance);
  return row === 'interrupted'
    ? `resumed ${used} of ${allowance} times`
    : `${used} of its allowance of ${allowance} used on this step`;
}

// The act an approval sends when nothing holds it back: the action, unless it sends nothing.
function defaultApprovable(action: UnblockAction): UnblockAction | null {
  return NO_ACT.has(action) ? null : action;
}

export function choose(input: ChooseInput): Choice {
  const { c, facts, config, now, entries } = input;
  const { row, byModel } = rowFor(input);
  const spec = rowOf(row);
  const actsThisSpell = actsInSpell(entries, c.spell);
  const on = row === 'park_resume' || switchedOn(config, row);
  const make = (
    action: UnblockAction,
    why: string,
    budget: Budget,
    o: { alone?: boolean; waitUntil?: Date; approvable?: UnblockAction | null } = {},
  ): Choice => {
    const alone = o.alone ?? false;
    return {
      row,
      action,
      why,
      alone,
      needsApproval: action === 'escalate' || (!alone && !NO_ACT.has(action)),
      switchedOn: on,
      byModel,
      waitUntil: o.waitUntil ?? null,
      approvable: o.approvable === undefined ? defaultApprovable(action) : o.approvable,
      budget: { ...budget, actsThisSpell, maxActsPerSpell: config.maxActsPerSpell },
    };
  };
  const none: Budget = { allowance: null, used: 0 };

  // 1.
  if (spec.ladder[0] === 'escalate') return make('escalate', `${spec.says}.`, none);

  // 2.
  const next = nextAct(input, row);
  if ('stop' in next) return make(next.stop, next.why, none);
  const { action } = next;

  // 3.
  const budget = budgetOf(input, row);
  if (budget.allowance !== null && budget.used >= budget.allowance) {
    return make('escalate', `${spec.says}, but ${spentWords(row, budget)}: a person's.`, budget, {
      approvable: action,
    });
  }

  // 4.
  const down = facts.provider.cooling ?? facts.provider.degraded;
  if (down !== null) {
    return make('wait', `its provider is not back (${down}); then ${action}.`, budget);
  }

  // 5.
  const backoff = backoffUntil(input, row, budget.used);
  if (backoff !== null && backoff.getTime() > now.getTime()) {
    return make('wait', `backing off before the next ${action}.`, budget, {
      waitUntil: backoff,
      approvable: action,
    });
  }

  // 6.
  const modelWords = byModel ? `A model classed it ${row} — ` : '';
  const refused = byModel
    ? 'a model classification never acts alone'
    : notAlone(input, row, actsThisSpell);
  if (refused !== null) {
    return make(action, `${modelWords}${spec.says}; ${refused}.`, budget);
  }
  const graceEnds = new Date(c.since.getTime() + config.graceMs);
  if (graceEnds.getTime() > now.getTime()) {
    return make('wait', `in the grace period after it got stuck; then ${action}.`, budget, {
      waitUntil: graceEnds,
      approvable: action,
    });
  }
  return make(action, `${spec.says}.`, budget, { alone: true });
}
