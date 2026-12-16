// The two design consolidate modes (_plans/mvp-rework/09-design-panel.md, Implement 3): what a
// design panel's consolidator accounts for and how a member's design reads in its prompt. Every
// member fixture is a REAL output — the contract's own `toOutput` over a payload — wrapped as the
// executor hands a member's delivery to the consolidator, so the modes read exactly what a member
// record holds (`memberPayloadOf` → the doer's `payload`, the recorded output beside it).
//
//   - high level: decisions (one-way → blocker, two-way → major), risks (high/medium/low →
//     major/minor/note) and `mapProposal` adds (minor), by kind-prefixed ids; the render shows
//     the items and the member's rendered `design.md`, never JSON;
//   - detailed: `file:<path>` and `artifact:<kind>:<name>`, each minor; the render reads the
//     payload; kept, merged, dropped and missing entries judged on real detailed fixtures (the
//     gate refuses a detail that names one artifact twice, so an item id is unique:
//     detailed-design.spec.ts).
//   - detailed, claims (verified-review-cycle 1.5): each member's claims are items keyed by kind
//     and subject, owed like its lines; the members' section shows them once across the panel —
//     an agreed claim once with both members named, a claim stated two ways marked `disagreed`
//     and returned by `disagreedClaimsOf`; a panel without claims renders as before.
//
// That each design's contract carries its mode, owing every item and revising alone, is
// activity-panel-capable.spec.ts's.

import type { Claim } from '@rogo/api-schemas';
import { readDoerDelivery } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detailedDesignConsolidateMode } from '../../../src/change-requests/core/activities/detailed-design/consolidate.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import { solutionDesignConsolidateMode } from '../../../src/change-requests/core/activities/solution-design/consolidate.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type {
  DesignDraftView,
  DesignGateContext,
} from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { submitDesignSchema } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  claimGroupsOf,
  consolidationOf,
  type DispositionEntry,
  disagreedClaimsOf,
  dispositionRefusal,
  memberOutputOf,
  panelMemberClaims,
  panelMembersSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { memberPayloadOf } from '../../../src/change-requests/core/structured-contract/panel/member-payload.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import {
  detailedDesignOutput,
  detailedDesignPayload,
} from '../../_helpers/detailed-design-record.js';

beforeAll(() => {
  registerCoChangeIndex(new FakeCoChangeIndex());
});
afterAll(() => {
  resetCoChangeIndex();
});

// ── fixtures ───────────────────────────────────────────────────────────────

const NO_DRAFT: DesignDraftView = { decisions: () => [], contradictionFlags: () => [] };

// What `toOutput` reads of the gate context: the draft (recorded decisions), the documents and
// the presentation facts its render shows.
const DESIGN_CTX: DesignGateContext = {
  triage: { depth: 'full', mustCover: [], requiredAnalyses: [] },
  requirementIds: ['R1', 'R2'],
  draft: NO_DRAFT,
  listing: null,
  knownDecisionMemoryIds: [],
  documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
  areaIndex: {
    format: 'none',
    areas: [],
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  },
  presentation: {
    revision: null,
    coChange: { partners: [], commitsScanned: 0 },
    adoptedAssumptions: [],
  },
};

const PAYMENTS_ADD = {
  kind: 'add',
  dir: 'apps/api/src/payments',
  functionalArea: 'payments',
  name: 'Payments',
  purpose: 'Records payments against invoices.',
  features: ['Record a payment'],
  reason: 'Invoicing sends bills; taking money is a capability of its own.',
};

// m1: the canned full design, plus a high risk and a proposed area.
function highLevelM1(): SubmitDesignInput {
  const base = nullDesignPayload('full', ['R1', 'R2']);
  return submitDesignSchema.parse({
    ...base,
    risks: [
      ...base.risks,
      {
        id: 'RISK-2',
        risk: 'A refund rounds a cent away.',
        severity: 'high',
        accepted: false,
        mitigation: 'Integer cents end to end.',
        owner: 'design',
        trigger: 'A partial refund.',
      },
    ],
    mapProposal: [PAYMENTS_ADD],
  });
}

// m2: the canned minimal design — one two-way decision, no risk.
function highLevelM2(): SubmitDesignInput {
  return submitDesignSchema.parse(nullDesignPayload('minimal', ['R1', 'R2']));
}

function delivery(key: string, outputData: Record<string, unknown>): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: `Designer ${key}`,
    family: key === 'm1' ? 'anthropic' : 'openai',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `default-cr-3--solution_architect~${key}/cycle-1`,
    outputData,
  };
}

function highLevelMembers(): PanelMemberDelivery[] {
  return [
    delivery('m1', { ...solutionDesignContract.toOutput(highLevelM1(), DESIGN_CTX) }),
    delivery('m2', { ...solutionDesignContract.toOutput(highLevelM2(), DESIGN_CTX) }),
  ];
}

// A member's rendered `design.md`, as its record keeps it.
function designOf(member: PanelMemberDelivery): string {
  const rendered = readDoerDelivery(member.outputData).delivered['renderedDocuments'];
  return (rendered as Record<string, string>)['design.md'] ?? '';
}

// ── the high-level design ──────────────────────────────────────────────────

describe("the high-level design's consolidate mode", () => {
  it("a member's payload is its stored design, read off the real output", () => {
    const [m1] = highLevelMembers();
    if (m1 === undefined) throw new Error('fixture');
    expect(memberPayloadOf(m1.outputData)).toEqual(highLevelM1());
  });

  it('lists decisions, risks and proposed areas, each ranked', () => {
    const [m1, m2] = highLevelMembers();
    if (m1 === undefined || m2 === undefined) throw new Error('fixture');
    const items = solutionDesignConsolidateMode.itemsOf(memberPayloadOf(m1.outputData));
    expect(items.map(({ id, rank }) => ({ id, rank }))).toEqual([
      { id: 'decision:dd-1', rank: 'blocker' },
      { id: 'risk:RISK-1', rank: 'note' },
      { id: 'risk:RISK-2', rank: 'major' },
      { id: 'area:payments', rank: 'minor' },
    ]);
    expect(items[0]?.text).toContain('(one-way)');
    expect(items[3]?.text).toContain('adds the functional area `payments`');
    // A two-way decision is major.
    expect(
      solutionDesignConsolidateMode
        .itemsOf(memberPayloadOf(m2.outputData))
        .map(({ id, rank }) => ({ id, rank })),
    ).toEqual([{ id: 'decision:dd-1', rank: 'major' }]);
  });

  it('an amendment is no item: only an add proposes an area', () => {
    const payload = {
      ...highLevelM2(),
      mapProposal: [
        { kind: 'amend', functionalArea: 'engine', changes: { purpose: 'x' }, reason: 'y' },
      ],
    };
    expect(solutionDesignConsolidateMode.itemsOf(payload).map((item) => item.id)).toEqual([
      'decision:dd-1',
    ]);
  });

  it('a member that does not read is a fault, never an empty member', () => {
    expect(() => solutionDesignConsolidateMode.itemsOf({ decisions: 'not a list' })).toThrow(
      /a design does not read/,
    );
  });

  it("renders each member's items and its rendered design, never JSON", () => {
    const members = highLevelMembers();
    const text = solutionDesignConsolidateMode.renderMembers(
      members.map((member) => memberOutputOf(member)),
    );
    expect(text).toContain('### m1 (anthropic, Designer m1)');
    expect(text).toContain('### m2 (openai, Designer m2)');
    expect(text).toContain('- `decision:dd-1` · blocker — ');
    expect(text).toContain('- `risk:RISK-2` · major — high risk: A refund rounds a cent away.');
    expect(text).toContain('- `area:payments` · minor — ');
    // The member's own design, as its record rendered it.
    for (const member of members) {
      const body = designOf(member);
      expect(body.length).toBeGreaterThan(0);
      expect(text).toContain(body.trim());
    }
    // Member body text, not a payload dump.
    expect(text).toContain('A refund rounds a cent away.');
    expect(text).not.toMatch(/\{\s*"/);
  });

  it('falls back on compact lines for a record with no rendered design', () => {
    const [m1] = highLevelMembers();
    if (m1 === undefined) throw new Error('fixture');
    const delivered = m1.outputData['delivered'] as Record<string, unknown>;
    const bare = {
      ...m1,
      outputData: { ...m1.outputData, delivered: { ...delivered, renderedDocuments: {} } },
    };
    const text = solutionDesignConsolidateMode.renderMembers([memberOutputOf(bare)]);
    expect(text).toContain('**Approach**');
    expect(text).toContain('**Components**');
    expect(text).not.toMatch(/\{\s*"/);
  });

  it('holds the disposition to every item: kept, merged and dropped pass; a missing one is named', () => {
    const panel: PanelRunContext = { role: 'consolidator', members: highLevelMembers() };
    const consolidation = consolidationOf(solutionDesignContract, panel);
    if (consolidation === undefined) throw new Error('expected a consolidation');
    // The consolidated design: m1's, which keeps its one-way decision and both risks.
    const consolidated = { payload: highLevelM1(), rejected: false };
    const full: DispositionEntry[] = [
      { member: 'm1', itemId: 'decision:dd-1', outcome: 'kept', into: 'decision:dd-1' },
      { member: 'm1', itemId: 'risk:RISK-1', outcome: 'kept', into: 'risk:RISK-1' },
      { member: 'm1', itemId: 'risk:RISK-2', outcome: 'kept', into: 'risk:RISK-2' },
      { member: 'm1', itemId: 'area:payments', outcome: 'kept', into: 'area:payments' },
      {
        member: 'm2',
        itemId: 'decision:dd-1',
        outcome: 'dropped',
        reason: 'The formatter is shared: m1’s one-way decision stands.',
      },
    ];
    expect(dispositionRefusal(consolidation, consolidated, full)).toBeNull();
    const refusal = dispositionRefusal(consolidation, consolidated, full.slice(0, 4));
    expect(refusal).toContain('m2/decision:dd-1 (major): no entry');
  });

  it("a member's one-way decision cannot land on a two-way one", () => {
    const panel: PanelRunContext = { role: 'consolidator', members: highLevelMembers() };
    const consolidation = consolidationOf(solutionDesignContract, panel);
    if (consolidation === undefined) throw new Error('expected a consolidation');
    // The consolidated design is m2's: its dd-1 is two-way.
    const refusal = dispositionRefusal(consolidation, { payload: highLevelM2(), rejected: false }, [
      { member: 'm1', itemId: 'decision:dd-1', outcome: 'merged', into: 'decision:dd-1' },
    ]);
    expect(refusal).toContain("m1/decision:dd-1 is a blocker and your 'decision:dd-1' is major");
  });
});

// ── the detailed design ────────────────────────────────────────────────────

const DETAIL_M1 = {
  files: [
    { path: 'src/payments/record.ts', status: 'new' as const, change: ['Records a payment.'] },
    { path: 'src/invoices/invoice.ts', status: 'existing' as const, change: ['Adds a balance.'] },
  ],
  otherArtifacts: [
    { kind: 'migration' as const, name: 'add_payments', change: ['Creates the payments table.'] },
  ],
};

const DETAIL_M2 = {
  files: [
    { path: 'src/payments/record.ts', status: 'new' as const, change: ['Records it.'] },
    { path: 'src/invoices/pay.ts', status: 'new' as const, change: ['A second handler.'] },
  ],
  otherArtifacts: [
    { kind: 'setting' as const, name: 'payments.enabled', change: ['Switches payments on.'] },
  ],
};

function detailedMembers(): PanelMemberDelivery[] {
  return [
    {
      ...delivery('m1', detailedDesignOutput(DETAIL_M1)),
      stepKey: 'x--detailed_design~m1/cycle-1',
    },
    {
      ...delivery('m2', detailedDesignOutput(DETAIL_M2)),
      stepKey: 'x--detailed_design~m2/cycle-1',
    },
  ];
}

describe("the detailed design's consolidate mode", () => {
  it('lists every file and artifact by identity, each minor', () => {
    const [m1] = detailedMembers();
    if (m1 === undefined) throw new Error('fixture');
    const items = detailedDesignConsolidateMode.itemsOf(memberPayloadOf(m1.outputData));
    expect(items.map(({ id, rank }) => ({ id, rank }))).toEqual([
      { id: 'file:src/payments/record.ts', rank: 'minor' },
      { id: 'file:src/invoices/invoice.ts', rank: 'minor' },
      { id: 'artifact:migration:add_payments', rank: 'minor' },
    ]);
    expect(items[1]?.text).toBe('existing, serves P1: Adds a balance.');
  });

  it("renders each member's items and its detail from the payload, never JSON", () => {
    const text = detailedDesignConsolidateMode.renderMembers(
      detailedMembers().map((member) => memberOutputOf(member)),
    );
    expect(text).toContain('### m1 (anthropic, Designer m1)');
    expect(text).toContain(
      '- `file:src/invoices/invoice.ts` · minor — existing, serves P1: Adds a balance.',
    );
    expect(text).toContain('- `artifact:setting:payments.enabled` · minor — ');
    // Member body text: the summary and narrative the helper's payload carries.
    expect(text).toContain('**Narrative**');
    expect(text).toContain('The files and artifacts below.');
    expect(text).toContain('- The detail the planner places.');
    expect(text).not.toMatch(/\{\s*"/);
  });

  it('judges kept, merged, dropped and missing entries on real details', () => {
    const panel: PanelRunContext = { role: 'consolidator', members: detailedMembers() };
    const consolidation = consolidationOf(detailedDesignContract, panel);
    if (consolidation === undefined) throw new Error('expected a consolidation');
    // The consolidated detail: m1's lines.
    const consolidated = { payload: detailedDesignPayload(DETAIL_M1), rejected: false };
    const disposition: DispositionEntry[] = [
      {
        member: 'm1',
        itemId: 'file:src/payments/record.ts',
        outcome: 'kept',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm1',
        itemId: 'file:src/invoices/invoice.ts',
        outcome: 'kept',
        into: 'file:src/invoices/invoice.ts',
      },
      {
        member: 'm1',
        itemId: 'artifact:migration:add_payments',
        outcome: 'kept',
        into: 'artifact:migration:add_payments',
      },
      {
        member: 'm2',
        itemId: 'file:src/payments/record.ts',
        outcome: 'kept',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm2',
        itemId: 'file:src/invoices/pay.ts',
        outcome: 'merged',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm2',
        itemId: 'artifact:setting:payments.enabled',
        outcome: 'dropped',
        reason: 'No switch is asked for.',
      },
    ];
    expect(dispositionRefusal(consolidation, consolidated, disposition)).toBeNull();

    // Missing: m2's setting has no entry.
    const missing = dispositionRefusal(consolidation, consolidated, disposition.slice(0, 5));
    expect(missing).toContain('m2/artifact:setting:payments.enabled (minor): no entry');

    // Merged into a line the consolidated detail does not have.
    const wrongInto = dispositionRefusal(consolidation, consolidated, [
      ...disposition.slice(0, 4),
      {
        member: 'm2',
        itemId: 'file:src/invoices/pay.ts',
        outcome: 'merged',
        into: 'file:src/invoices/pay.ts',
      },
      ...disposition.slice(5),
    ]);
    expect(wrongInto).toContain(
      "into 'file:src/invoices/pay.ts', which is not an item of your output",
    );

    // Dropped with no reason.
    const noReason = dispositionRefusal(consolidation, consolidated, [
      ...disposition.slice(0, 5),
      { member: 'm2', itemId: 'artifact:setting:payments.enabled', outcome: 'dropped' },
    ]);
    expect(noReason).toContain('m2/artifact:setting:payments.enabled is dropped with no reason');
  });
});

// ── the detailed design's claims ───────────────────────────────────────────

const RETRY_PATH = 'src/config/env.ts';

function retryClaim(id: string, expected: number, statement: string): Claim {
  return {
    id,
    kind: 'setting',
    statement,
    subject: { path: RETRY_PATH, symbol: 'PAYMENTS_RETRY_LIMIT' },
    locators: [`${RETRY_PATH}:41`],
    expected,
  };
}

function fieldsClaim(id: string, expected: string[], line: number): Claim {
  return {
    id,
    kind: 'fields',
    statement: 'payment.recorded logs the invoice and the amount.',
    subject: { path: 'src/payments/log.ts', symbol: 'payment.recorded' },
    locators: [`src/payments/log.ts:${String(line)}`],
    expected,
  };
}

const RETRY_KEY = 'claim:setting:src/config/env.ts#PAYMENTS_RETRY_LIMIT';
const FIELDS_KEY = 'claim:fields:src/payments/log.ts#payment.recorded';

// A member's delivery with claims: the real output, its payload carrying `claims` beside the
// detail, as an adopting detailed design stores it.
function withClaims(member: PanelMemberDelivery, claims: readonly Claim[]): PanelMemberDelivery {
  const payload = member.outputData['payload'] as Record<string, unknown>;
  return { ...member, outputData: { ...member.outputData, payload: { ...payload, claims } } };
}

// m1 and m2 agree on the log call's fields (in another order) and disagree on the retry
// limit's default; m1 alone claims the old handler exists.
function claimingMembers(): PanelMemberDelivery[] {
  const [m1, m2] = detailedMembers();
  if (m1 === undefined || m2 === undefined) throw new Error('fixture');
  return [
    withClaims(m1, [
      retryClaim('k1', 3, 'The retry limit defaults to 3.'),
      fieldsClaim('k2', ['invoiceId', 'amount'], 12),
      {
        id: 'k3',
        kind: 'exists',
        statement: 'The old pay handler is still exported.',
        subject: { path: 'src/invoices/pay-legacy.ts', symbol: 'payInvoice' },
        locators: [],
        expected: true,
      },
    ]),
    withClaims(m2, [
      fieldsClaim('k1', ['amount', 'invoiceId'], 13),
      retryClaim('k2', 5, 'Payments retry five times by default.'),
    ]),
  ];
}

describe("the detailed design's consolidate mode, with members' claims", () => {
  it("lists a member's claims among its items, keyed by kind and subject, each minor", () => {
    const [m1] = claimingMembers();
    if (m1 === undefined) throw new Error('fixture');
    const items = detailedDesignConsolidateMode.itemsOf(memberPayloadOf(m1.outputData));
    expect(items.map(({ id, rank }) => ({ id, rank })).slice(3)).toEqual([
      { id: RETRY_KEY, rank: 'minor' },
      { id: FIELDS_KEY, rank: 'minor' },
      { id: 'claim:exists:src/invoices/pay-legacy.ts#payInvoice', rank: 'minor' },
    ]);
  });

  it('marks a claim two members state differently disagreed, and returns it as data', () => {
    const members = claimingMembers();
    const claims = panelMemberClaims(detailedDesignConsolidateMode, members);
    const disagreed = disagreedClaimsOf(claims);
    expect(disagreed).toHaveLength(1);
    expect(disagreed[0]?.key).toBe(RETRY_KEY);
    expect(disagreed[0]?.statements.map(({ member, claim }) => [member, claim.expected])).toEqual([
      ['m1', 3],
      ['m2', 5],
    ]);

    const text = panelMembersSection(detailedDesignConsolidateMode, members);
    expect(text).toContain("### The members' claims");
    expect(text).toContain(
      `- \`${RETRY_KEY}\` · setting · ${RETRY_PATH} · PAYMENTS_RETRY_LIMIT · **disagreed** — stated differently by m1 (k1), m2 (k2)`,
    );
    expect(text).toContain(
      `  - m1 (k1): The retry limit defaults to 3. · expected: 3 · at: ${RETRY_PATH}:41`,
    );
    expect(text).toContain(
      `  - m2 (k2): Payments retry five times by default. · expected: 5 · at: ${RETRY_PATH}:41`,
    );
    expect(text).toContain('1 disagreed.');
  });

  it('shows a claim the members agree on once, naming both', () => {
    const text = panelMembersSection(detailedDesignConsolidateMode, claimingMembers());
    const groups = claimGroupsOf(
      panelMemberClaims(detailedDesignConsolidateMode, claimingMembers()),
    );
    expect(groups.map(({ key, status }) => [key, status])).toEqual([
      [RETRY_KEY, 'disagreed'],
      [FIELDS_KEY, 'agreed'],
      ['claim:exists:src/invoices/pay-legacy.ts#payInvoice', 'single'],
    ]);
    expect(text).toContain(
      `- \`${FIELDS_KEY}\` · fields · src/payments/log.ts · payment.recorded · agreed by m1 (k2), m2 (k1)`,
    );
    // Once: its statement and expected appear a single time, with both members' locators.
    expect(text.split('payment.recorded logs the invoice and the amount.')).toHaveLength(2);
    expect(text).toContain(
      '  - payment.recorded logs the invoice and the amount. · expected: invoiceId, amount · at: src/payments/log.ts:12; src/payments/log.ts:13',
    );
    expect(text).toContain(
      '- `claim:exists:src/invoices/pay-legacy.ts#payInvoice` · exists · src/invoices/pay-legacy.ts · payInvoice · m1 (k3) only',
    );
    // The member's own Items name each claim by its item id.
    expect(text).toContain(
      `- \`${RETRY_KEY}\` · minor — its setting claim k1, under "The members' claims"`,
    );
  });

  it("owes an entry for every member's claim, kept into the consolidator's own", () => {
    const panel: PanelRunContext = { role: 'consolidator', members: claimingMembers() };
    const consolidation = consolidationOf(detailedDesignContract, panel);
    if (consolidation === undefined) throw new Error('expected a consolidation');
    // The consolidated detail: m1's lines, and the retry limit it checked (3).
    const consolidated = {
      payload: {
        ...detailedDesignPayload(DETAIL_M1),
        claims: [retryClaim('k1', 3, 'Defaults to 3.')],
      },
      rejected: false,
    };
    const lines: DispositionEntry[] = [
      {
        member: 'm1',
        itemId: 'file:src/payments/record.ts',
        outcome: 'kept',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm1',
        itemId: 'file:src/invoices/invoice.ts',
        outcome: 'kept',
        into: 'file:src/invoices/invoice.ts',
      },
      {
        member: 'm1',
        itemId: 'artifact:migration:add_payments',
        outcome: 'kept',
        into: 'artifact:migration:add_payments',
      },
      {
        member: 'm2',
        itemId: 'file:src/payments/record.ts',
        outcome: 'kept',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm2',
        itemId: 'file:src/invoices/pay.ts',
        outcome: 'merged',
        into: 'file:src/payments/record.ts',
      },
      {
        member: 'm2',
        itemId: 'artifact:setting:payments.enabled',
        outcome: 'dropped',
        reason: 'No switch.',
      },
    ];
    const missing = dispositionRefusal(consolidation, consolidated, lines);
    expect(missing).toContain(`m1/${RETRY_KEY} (minor): no entry`);
    expect(missing).toContain(`m2/${RETRY_KEY} (minor): no entry`);
    expect(missing).toContain(`m2/${FIELDS_KEY} (minor): no entry`);
    expect(missing).toContain(
      'm1/claim:exists:src/invoices/pay-legacy.ts#payInvoice (minor): no entry',
    );

    const claims: DispositionEntry[] = [
      { member: 'm1', itemId: RETRY_KEY, outcome: 'kept', into: RETRY_KEY },
      {
        member: 'm2',
        itemId: RETRY_KEY,
        outcome: 'dropped',
        reason: 'env.ts:41 defaults it to 3.',
      },
      { member: 'm1', itemId: FIELDS_KEY, outcome: 'dropped', reason: 'Not checked.' },
      { member: 'm2', itemId: FIELDS_KEY, outcome: 'dropped', reason: 'Not checked.' },
      {
        member: 'm1',
        itemId: 'claim:exists:src/invoices/pay-legacy.ts#payInvoice',
        outcome: 'dropped',
        reason: 'Not checked.',
      },
    ];
    expect(dispositionRefusal(consolidation, consolidated, [...lines, ...claims])).toBeNull();

    // A claim kept into one the consolidator does not state.
    const wrongInto = dispositionRefusal(consolidation, consolidated, [
      ...lines,
      ...claims.slice(0, 2),
      { member: 'm1', itemId: FIELDS_KEY, outcome: 'kept', into: FIELDS_KEY },
      ...claims.slice(3),
    ]);
    expect(wrongInto).toContain(`into '${FIELDS_KEY}', which is not an item of your output`);
  });

  it('gives a member stating two claims of one kind about one subject an id each', () => {
    const [m1] = detailedMembers();
    if (m1 === undefined) throw new Error('fixture');
    const twice = withClaims(m1, [
      retryClaim('k1', 3, 'Three.'),
      retryClaim('k4', 3, 'Three again.'),
    ]);
    const items = detailedDesignConsolidateMode.itemsOf(memberPayloadOf(twice.outputData));
    expect(items.slice(3).map(({ id }) => id)).toEqual([`${RETRY_KEY}~k1`, `${RETRY_KEY}~k4`]);
  });

  it('renders a panel whose members state no claims as before: no claims section, no claim items', () => {
    const members = detailedMembers();
    const text = panelMembersSection(detailedDesignConsolidateMode, members);
    expect(text).not.toContain("The members' claims");
    expect(text).not.toContain('claim:');
    expect(
      text.endsWith(
        detailedDesignConsolidateMode.renderMembers(members.map((m) => memberOutputOf(m))),
      ),
    ).toBe(true);
    // One member with claims, one without: the one without reads as it did, owing none.
    const [m1] = claimingMembers();
    const [, plain] = detailedMembers();
    if (m1 === undefined || plain === undefined) throw new Error('fixture');
    const mixed = claimGroupsOf(panelMemberClaims(detailedDesignConsolidateMode, [m1, plain]));
    expect(mixed.every((group) => group.status === 'single')).toBe(true);
    expect(
      detailedDesignConsolidateMode.itemsOf(memberPayloadOf(plain.outputData)).map(({ id }) => id),
    ).toEqual([
      'file:src/payments/record.ts',
      'file:src/invoices/pay.ts',
      'artifact:setting:payments.enabled',
    ]);
  });
});
