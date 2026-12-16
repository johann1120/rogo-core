import { impactJudgementMatchesSource } from '../facts/impact-identity.js';
// Is a waiting design up to date, and if not, which design step to redo
// (_plans/mvp-rework/10-cr-orchestration.md, "currencyOf"): the design currency's answer for a change
// request waiting at its stop point, which the Dispatcher reads before it releases it into
// implementation — or redoes its design itself (`act.ts`, act 5). Pure.
//
// In order:
// - a functional area of its design (declared or designed) gone from the code map — checked first:
//   a removed area's paths resolve unclaimed, so its removal lands no commit in the change
//   request's areas — the high-level design (07: "a missing area is a redo of the high-level
//   design");
// - nothing landed since its basis in its areas: current;
// - its basis cannot be read: a person (never guessed);
// - judged for this arrival `unaffected`: current; `affects`, naming a design step: that step;
//   naming the plan or the implementation: its detailed design, the last step before the stop,
//   which takes main in; naming the brief: a person (the brief is a person's);
// - not judged yet, within the day's budget: pending (the next pass);
// - `unsure`, failed twice, over the budget, no model: taking main in is the safe default — its
//   detailed design (the area fallback above already sent a gone area to the high-level design).

import type { DispatchJudgement } from '@rogo/api-schemas';

import {
  type DispatchChangeRequest,
  type DispatchFacts,
  highLevelDesignOnly,
} from '../facts/facts.js';
import { inCodeMap } from '../facts/meet.js';
import { judgementKeyOf, landedFor } from './landed.js';

export type DesignStep = 'high_level_design' | 'detailed_design';

export type Currency =
  | { kind: 'current' }
  | { kind: 'pending' }
  | { kind: 'person'; why: string }
  | {
      kind: 'redo';
      step: DesignStep;
      // Why, in words; the judgement's note to the redone step, when it has one.
      why: string;
      note: string | null;
      // The landed head it answers (the once-per-head key), or null for a gone area alone.
      head: string | null;
      judgement: DispatchJudgement['status'] | null;
    };

// A design area gone from a code map that can be trusted: declared or designed, a former id
// resolved first.
function goneAreas(cr: DispatchChangeRequest, facts: DispatchFacts): string[] {
  const tree = facts.trees.get(cr.ref.repositoryId);
  if (tree?.hasCodeMap !== true || tree.invalid) return [];
  return [...new Set([...cr.declared, ...cr.designed])].filter((id) => !inCodeMap(tree, id));
}

// A redo of its own design steps: one frozen before the design split has no detailed design, nor
// has one whose triage's depth skips it (design-levels-adoption 9.4).
function stepFor(cr: DispatchChangeRequest, step: DesignStep): DesignStep {
  return step === 'detailed_design' && highLevelDesignOnly(cr) ? 'high_level_design' : step;
}

export function currencyOf(cr: DispatchChangeRequest, facts: DispatchFacts): Currency {
  const gone = goneAreas(cr, facts);
  if (gone.length > 0) {
    return {
      kind: 'redo',
      step: 'high_level_design',
      why: `a functional area of its design is gone from the code map: ${gone.join(', ')}`,
      note: `These functional areas are no longer in the code map: ${gone.join(', ')}.`,
      head: null,
      judgement: null,
    };
  }
  const landed = facts.landed.get(cr.ref.id);
  if (landed !== undefined && 'unknown' in landed.result) {
    return { kind: 'person', why: `its basis cannot be read: ${landed.result.unknown}` };
  }
  const head = landedFor(cr, facts)?.at(-1)?.sha;
  if (head === undefined) return { kind: 'current' };
  const key = judgementKeyOf(cr);
  const stored = (facts.judgements.get(cr.ref.id) ?? []).find(
    (j) => j.sinceKey === key && j.headSha === head && impactJudgementMatchesSource(cr, j),
  );
  const fallback = (why: string, status: DispatchJudgement['status']): Currency => ({
    kind: 'redo',
    step: stepFor(cr, 'detailed_design'),
    why,
    note: stored?.note ?? null,
    head,
    judgement: status,
  });
  if (stored === undefined) {
    return facts.judged.today >= facts.judged.max
      ? fallback('what landed was not judged: over the day’s budget', 'over_budget')
      : { kind: 'pending' };
  }
  switch (stored.verdict) {
    case 'unaffected': {
      return { kind: 'current' };
    }
    case 'affects': {
      if (stored.redo === 'brief') return { kind: 'person', why: 'its brief is out of date' };
      const step: DesignStep =
        stored.redo === 'high_level_design' ? stored.redo : 'detailed_design';
      return {
        kind: 'redo',
        step: stepFor(cr, step),
        why: stored.reason ?? 'what landed affects it',
        note: stored.note,
        head,
        judgement: 'affects',
      };
    }
    case 'unsure': {
      return fallback(stored.reason ?? 'the judgement is unsure', 'unsure');
    }
    case 'no_model': {
      return fallback('no model is set to judge what landed', 'no_model');
    }
    case 'failed': {
      return stored.attempts > 1
        ? fallback('the judgement failed twice', 'failed')
        : { kind: 'pending' };
    }
  }
}
