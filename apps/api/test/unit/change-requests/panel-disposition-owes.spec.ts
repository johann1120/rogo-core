// What a consolidator's disposition owes (_plans/mvp-rework/09-design-panel.md, Implement 2):
// the contract's consolidate mode says which of a member's items need an entry
// (`ConsolidateMode.owes`). A review's rule (`blockers`) owes every blocker, and every item of a
// member that rejected; a doer's (`every`, a design consolidator) owes every item each member
// raised. The canned (Null) consolidator meets both rules by construction. A consolidator with
// no members — one revising alone — owes no disposition at all, and its user message has no
// members section.
//
// Held elsewhere: the 'every' rule on the real design contracts (design-consolidate-mode.spec.ts),
// the 'blockers' rule on a rejecting member and a consolidator on a contract with no mode through
// the engine (review-panels-consolidator.spec.ts).

import { describe, expect, it } from 'vitest';

import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  type ConsolidateMode,
  cannedDisposition,
  consolidationOf,
  type DispositionEntry,
  dispositionRefusal,
  type PanelItem,
  panelMembersSection,
} from '../../../src/change-requests/core/structured-contract/index.js';

// A member's payload: its items, as a design's would list them (a two-way decision is `major`).
interface Payload {
  items: PanelItem[];
}

function modeOwing(owes: ConsolidateMode['owes']): ConsolidateMode {
  return {
    itemsOf: (payload) => (payload as Payload).items,
    renderMembers: (members) => members.map((member) => `### ${member.key}`).join('\n\n'),
    reviseBy: 'consolidator',
    owes,
    leadBlock: 'panel-consolidate.md',
  };
}

function delivery(key: string, items: PanelItem[]): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: `Designer ${key}`,
    family: 'anthropic',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `default-cr-1--solution_architect~${key}/cycle-1`,
    outputData: { shape: 'structured', items },
  };
}

const TWO_WAY: PanelItem = { id: 'D1', rank: 'major', text: 'Store amounts in cents (two-way).' };
const ONE_WAY: PanelItem = { id: 'D2', rank: 'blocker', text: 'New payments table (one-way).' };
const RISK: PanelItem = { id: 'R1', rank: 'minor', text: 'Rounding on refunds.' };

const MEMBERS: PanelMemberDelivery[] = [delivery('m1', [TWO_WAY, ONE_WAY]), delivery('m2', [RISK])];

const PANEL: PanelRunContext = { role: 'consolidator', members: MEMBERS };

// The consolidated design: its own items, a blocker among them for the one-way decision.
const CONSOLIDATED = {
  payload: {
    items: [
      { id: 'D1', rank: 'blocker', text: 'New payments table, amounts in cents.' },
      { id: 'R1', rank: 'minor', text: 'Rounding on refunds.' },
    ],
  } satisfies Payload,
  rejected: false,
};

// The disposition that names only the blocker — what a review's rule asks, and not enough under
// 'every'.
const BLOCKER_ONLY: DispositionEntry[] = [
  { member: 'm1', itemId: 'D2', outcome: 'merged', into: 'D1' },
];

function consolidation(owes: ConsolidateMode['owes']) {
  const found = consolidationOf({ id: 'design@1', consolidate: modeOwing(owes) }, PANEL);
  if (found === undefined) throw new Error('expected a consolidation');
  return found;
}

describe('the disposition rule under the mode’s `owes`', () => {
  it("under 'blockers', a disposition naming the blocker alone is accepted", () => {
    expect(dispositionRefusal(consolidation('blockers'), CONSOLIDATED, BLOCKER_ONLY)).toBeNull();
  });

  it.each([
    'every',
    'blockers',
  ] as const)("the canned consolidator's disposition satisfies '%s'", (owes) => {
    const found = consolidation(owes);
    const canned = cannedDisposition(found, false);
    expect(dispositionRefusal(found, CONSOLIDATED, canned)).toBeNull();
    // Under 'every' it drops every item of every member; under 'blockers' the blocker alone.
    const named = canned.map((entry) =>
      entry.kind === 'attestation' ? '' : `${entry.member}/${entry.itemId ?? ''}`,
    );
    expect(named).toEqual(owes === 'every' ? ['m1/D1', 'm1/D2', 'm2/R1'] : ['m1/D2']);
    expect(canned.every((entry) => entry.reason !== undefined && entry.reason !== '')).toBe(true);
  });
});

describe('a consolidator with no members (revising alone)', () => {
  const alone: PanelRunContext = { role: 'consolidator', members: [] };

  it('owes no disposition: there is no consolidation', () => {
    expect(
      consolidationOf({ id: 'design@1', consolidate: modeOwing('every') }, alone),
    ).toBeUndefined();
    // Even on a contract with no consolidate mode: nothing to merge, nothing to throw about.
    expect(consolidationOf({ id: 'design@1' }, alone)).toBeUndefined();
  });
});

describe("the members section names the mode's rule", () => {
  it.each([
    ['every', 'Your disposition owes an entry for every item of every member.'],
    [
      'blockers',
      'Your disposition owes an entry for every blocker, and for every item of a member that rejected.',
    ],
  ] as const)("'%s'", (owes, line) => {
    const text = panelMembersSection(modeOwing(owes), MEMBERS);
    expect(
      text.startsWith("## The panel members' outputs\n\n2 panel members did this same step"),
    ).toBe(true);
    expect(text).toContain(line);
    // Neutral: no review word for a member's delivery.
    expect(text).not.toContain("Each one's verdict");
    expect(text).toContain('### m1');
  });
});
