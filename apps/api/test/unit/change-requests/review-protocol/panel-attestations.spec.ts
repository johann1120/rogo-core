// A past review panel's members, as the review protocol still reads them (in-session-doer-validation
// 7.2): a member's record is no delivery of the gate — its consolidator's is the step's — but its
// attestation rows ride on its consolidator's delivery, keyed by the member as `<type>~<key>`. The
// doer's cycle brief lists what a member disputed and its consolidator confirmed. Reviews run one
// reviewer now (obligation-list-review-and-scoped-revision 5.2) and the thread fold that counted
// these as conflicts is gone (5.4); a past CR's records still read this way.

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import { protocolRunState } from '../../../../src/change-requests/core/review-protocol/history.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';

import {
  ARCHITECT_TYPE,
  briefFor,
  CR,
  DOER_KEY,
  designOutput,
  Gate,
  L2,
  L2_KEY,
  OPS,
  reviewOutput,
  SECTION,
} from '../../../_helpers/review-gate.js';
import { attestation, must } from './_entries.js';

beforeAll(() => {
  registerActivityContracts();
});

const SIDE_EFFECTS = 'check.side-effects#2';
const LAYERING = 'arch.layering#1';
const LAYERING_EXPLAIN = 'arch.layering#2';

function attest(obligationId: string, assessment: 'confirmed' | 'disputed') {
  return {
    documentId: obligationId.split('#')[0],
    obligationId,
    activityType: ARCHITECT_TYPE,
    assessment,
    ...(assessment === 'disputed' && { reason: 'Not by a key.' }),
  };
}

function mustFix(id: string, obligationId: string, text: string) {
  return {
    id,
    doc: 'risks.md',
    sectionId: SECTION,
    comment: [text],
    kind: 'must_fix',
    obligationId,
    toHold: 'Name the idempotency key the retry writes under.',
  };
}

function withPanel(gate: Gate, panel: Record<string, unknown>): Gate {
  const record = must(gate.records.at(-1));
  record.inputData = { ...record.inputData, panel };
  return gate;
}

const MEMBER_KEY = (key: string) => `default-cr-3--design_review_l2~${key}/cycle-1`;

// Round 1: the design; L2 as a panel of two — m1 disputes the side-effects obligation, m2 the
// layering one, each with a finding of its own; the consolidator confirms both and disputes the
// layering `explain` with one finding; OPS confirms both.
function panelRound(members: boolean): Gate {
  const gate = new Gate().add(
    'r1',
    ARCHITECT_TYPE,
    'default-cr-2--solution_architect/cycle-1',
    designOutput(),
  );
  if (members) {
    withPanel(
      gate.add(
        'm1',
        L2,
        MEMBER_KEY('m1'),
        reviewOutput({
          comments: [mustFix('c1', SIDE_EFFECTS, 'The retry writes the row twice.')],
          upstreamConformance: [attest(LAYERING, 'confirmed'), attest(SIDE_EFFECTS, 'disputed')],
        }),
      ),
      { role: 'member', key: 'm1' },
    );
    withPanel(
      gate.add(
        'm2',
        L2,
        MEMBER_KEY('m2'),
        reviewOutput({
          comments: [mustFix('c1', LAYERING, 'The route reads the store directly.')],
          upstreamConformance: [attest(LAYERING, 'disputed'), attest(SIDE_EFFECTS, 'confirmed')],
        }),
      ),
      { role: 'member', key: 'm2' },
    );
  }
  withPanel(
    gate.add(
      'r2',
      L2,
      'default-cr-3--design_review_l2/cycle-1',
      reviewOutput({
        comments: [mustFix('c1', LAYERING_EXPLAIN, 'The read in the route is not explained.')],
        upstreamConformance: [
          attest(LAYERING, 'confirmed'),
          attest(LAYERING_EXPLAIN, 'disputed'),
          attest(SIDE_EFFECTS, 'confirmed'),
        ],
      }),
    ),
    {
      role: 'consolidator',
      keys: ['m1', 'm2'],
      memberRecordIds: members ? ['m1', 'm2'] : [],
      assignmentId: 'assignment-1',
      level: 'L2',
    },
  );
  return gate.add(
    'r3',
    OPS,
    'default-cr-3--design_review_ops/cycle-1',
    reviewOutput({
      verdict: 'approve',
      upstreamConformance: [attest(LAYERING, 'confirmed'), attest(SIDE_EFFECTS, 'confirmed')],
    }),
  );
}

function stateOf(records: readonly ActivityRecordRow[], side: 'doer' | 'reviewer') {
  return protocolRunState({
    changeRequestId: CR,
    stepKey: side === 'doer' ? DOER_KEY : L2_KEY,
    activityType: side === 'doer' ? ARCHITECT_TYPE : L2,
    activityRecordId: 'record-run',
    side,
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
}

describe('the history — a consolidator carries its members', () => {
  it("reads each member's rows off the records its consolidator names, in the panel's order", () => {
    const state = stateOf(panelRound(true).records, 'doer');
    expect(state.deliveries.map((d) => d.record.id)).toEqual(['r1', 'r2', 'r3']);
    const consolidator = must(state.deliveries.find((d) => d.record.id === 'r2'));
    expect(consolidator.members).toEqual([
      {
        author: { activityType: L2, memberKey: 'm1' },
        attestations: [attestation(LAYERING, 'confirmed'), attestation(SIDE_EFFECTS, 'disputed')],
      },
      {
        author: { activityType: L2, memberKey: 'm2' },
        attestations: [attestation(LAYERING, 'disputed'), attestation(SIDE_EFFECTS, 'confirmed')],
      },
    ]);
    expect(state.deliveries.filter((d) => d.record.id !== 'r2').map((d) => d.members)).toEqual([
      [],
      [],
    ]);
  });

  it('a member no delivered consolidator names is read nowhere', () => {
    const gate = panelRound(true);
    const consolidator = must(gate.records.find((r) => r.id === 'r2'));
    consolidator.status = 'failed';
    expect(stateOf(gate.records, 'doer').deliveries.flatMap((d) => d.members)).toEqual([]);
    const unnamed = panelRound(true);
    const named = must(unnamed.records.find((r) => r.id === 'r2'));
    named.inputData = {
      ...named.inputData,
      panel: { role: 'consolidator', memberRecordIds: ['m1'] },
    };
    expect(
      stateOf(unnamed.records, 'doer')
        .deliveries.flatMap((d) => d.members)
        .map((m) => m.author),
    ).toEqual([{ activityType: L2, memberKey: 'm1' }]);
  });
});

describe("the doer's brief — what a member disputed and the consolidator confirmed", () => {
  it('lists the obligations confirmed over a member dispute apart', () => {
    const { brief } = briefFor(panelRound(true), ARCHITECT_TYPE, DOER_KEY, 'doer');
    const text = must(brief ?? undefined).text;
    expect(text).toContain(
      `Round-1 attestations (${L2}, ${OPS}): 2 confirmed (2 over a panel member's dispute), 1 disputed, 0 not attested.`,
    );
    expect(text).toContain(
      [
        'Not settled:',
        '',
        `- \`${LAYERING_EXPLAIN}\` [explain] not_followed — disputed by ${L2}`,
        '',
        "Confirmed over a panel member's dispute — the consolidator's verdict is the step's; check the member's point does not still hold:",
        '',
        `- \`${LAYERING}\` [must] holds — confirmed by ${L2}, ${OPS} — panel member ${L2}~m2 disputed it, its consolidator confirmed it`,
        `- \`${SIDE_EFFECTS}\` [must] holds — confirmed by ${L2}, ${OPS} — panel member ${L2}~m1 disputed it, its consolidator confirmed it`,
      ].join('\n'),
    );
  });

  it('without members the brief says nothing of a panel', () => {
    const { brief } = briefFor(panelRound(false), ARCHITECT_TYPE, DOER_KEY, 'doer');
    const text = must(brief ?? undefined).text;
    expect(text).toContain(
      `Round-1 attestations (${L2}, ${OPS}): 2 confirmed, 1 disputed, 0 not attested.`,
    );
    expect(text).not.toContain('panel member');
  });

  it("a reviewer's brief carries no member dispute: it reaches the doer only", () => {
    const gate = panelRound(true).withRevision();
    const { brief } = briefFor(gate, OPS, 'default-cr-3--design_review_ops/cycle-2', 'reviewer');
    expect(must(brief ?? undefined).text).not.toContain('panel member');
  });
});
