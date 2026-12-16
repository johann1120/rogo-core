// Work items as change request intake reads them, one per kind, and the gate
// context an intake would build for each — for the cr-intake unit specs.

import type { Proposal, WorkItemKind } from '@rogo/api-schemas';

import type { IntakeGateContext } from '../../src/change-requests/core/cr-intake/gate/rules.js';
import { intakeKindFor } from '../../src/change-requests/core/cr-intake/kinds/registry.js';
import type { WorkItemForIntake } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';

export const LEDGERLY = '11111111-1111-4111-8111-111111111111';
export const LEDGERLY_ADMIN = '22222222-2222-4222-8222-222222222222';
// The customer's repository no work item here names: where needs_epic may go.
export const LEDGERLY_MOBILE = '33333333-3333-4333-8333-333333333333';

const REPOSITORY_NAMES: Record<string, string> = {
  [LEDGERLY]: 'ledgerly',
  [LEDGERLY_ADMIN]: 'ledgerly-admin',
  [LEDGERLY_MOBILE]: 'ledgerly-mobile',
};

export const repositoryNames: ReadonlyMap<string, string> = new Map(
  Object.entries(REPOSITORY_NAMES),
);

function repository(id: string): { id: string; name: string; defaultBranch: string } {
  return { id, name: repositoryNames.get(id) ?? id, defaultBranch: 'main' };
}

const BASE = {
  customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  clientId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  status: 'todo' as const,
  updatedAt: '2026-09-27T10:00:00.000Z',
  reporter: 'jo@ledgerly.example',
  guidance: null,
  attachments: [],
  otherRepositories: [{ id: LEDGERLY_MOBILE, name: 'ledgerly-mobile', projectId: 'p-mobile' }],
};

const BY_KIND: Record<Exclude<WorkItemKind, 'initiative'>, WorkItemForIntake> = {
  request: {
    ...BASE,
    id: 'c0000000-0000-4000-8000-000000000022',
    kind: 'request',
    displayNumber: 'RQ-22',
    title: "Show the customer's VAT number on invoices",
    sections: [
      { label: "What's needed", text: "Every invoice shows the customer's VAT number." },
      { label: 'Why it matters', text: 'EU customers cannot reclaim VAT without it.' },
    ],
    doneWhen: [
      { id: 'DW1', text: "The invoice PDF shows the customer's VAT number." },
      { id: 'DW2', text: 'An invoice for a customer with no VAT number shows none.' },
    ],
    settled: [{ name: 'Type', value: 'Feature' }],
    repositories: [repository(LEDGERLY)],
    functionalAreas: [{ repositoryId: LEDGERLY, functionalAreaId: 'invoicing' }],
  },
  bug: {
    ...BASE,
    id: 'c0000000-0000-4000-8000-000000000017',
    kind: 'bug',
    displayNumber: 'B-17',
    title: 'Invoice totals are off by a cent',
    sections: [
      {
        label: 'What happened',
        text: 'A three-line invoice totals 10.01 where it should be 10.00.',
      },
      { label: 'Steps to reproduce', text: 'Create an invoice with three lines of 3.333.' },
    ],
    doneWhen: [{ id: 'DW1', text: 'Totals round half up to the cent, once, on the total.' }],
    settled: [{ name: 'Severity', value: 'High' }],
    repositories: [repository(LEDGERLY)],
    functionalAreas: [{ repositoryId: LEDGERLY, functionalAreaId: 'invoicing' }],
  },
  tech_debt: {
    ...BASE,
    id: 'c0000000-0000-4000-8000-000000000005',
    kind: 'tech_debt',
    displayNumber: 'TD-5',
    title: 'Two money formatters',
    sections: [
      { label: 'What it is', text: 'Invoices and reports format money with different helpers.' },
      { label: 'What it costs', text: 'Every currency fix is made twice.' },
    ],
    doneWhen: [{ id: 'DW1', text: 'One formatter formats money everywhere.' }],
    settled: [{ name: 'Category', value: 'Code' }],
    repositories: [repository(LEDGERLY)],
    functionalAreas: [],
  },
  epic: {
    ...BASE,
    id: 'c0000000-0000-4000-8000-000000000009',
    kind: 'epic',
    displayNumber: 'E-9',
    title: 'Refunds',
    sections: [
      { label: 'Goal', text: 'A customer can be refunded, and the admin sees every refund.' },
      { label: 'Out of scope', text: 'Partial refunds.' },
    ],
    doneWhen: [
      { id: 'DW1', text: 'An invoice can be refunded in full.' },
      { id: 'DW2', text: 'The admin lists every refund.' },
      { id: 'DW3', text: 'A refunded invoice cannot be refunded again.' },
    ],
    settled: [{ name: 'Initiative', value: 'I-2 Payments' }],
    repositories: [repository(LEDGERLY), repository(LEDGERLY_ADMIN)],
    functionalAreas: [
      { repositoryId: LEDGERLY, functionalAreaId: 'invoicing' },
      { repositoryId: LEDGERLY_ADMIN, functionalAreaId: 'admin-reports' },
    ],
  },
};

export type SourceKind = keyof typeof BY_KIND;

export function workItemOf(
  kind: SourceKind,
  over: Partial<WorkItemForIntake> = {},
): WorkItemForIntake {
  // eslint-disable-next-line security/detect-object-injection -- `kind` is a SourceKind, the table's own keys
  return structuredClone({ ...BY_KIND[kind], ...over });
}

export function initiative(): WorkItemForIntake {
  return { ...workItemOf('epic'), kind: 'initiative', displayNumber: 'I-2', doneWhen: [] };
}

// The context an intake builds for the work item: its frozen lines, its
// repositories and the customer's, no code map, no snapshot, nothing asked.
export function gateContext(
  workItem: WorkItemForIntake,
  over: Partial<IntakeGateContext> = {},
): IntakeGateContext {
  const kind = intakeKindFor(workItem.kind);
  if (kind === null) throw new Error(`${workItem.displayNumber} is not a source`);
  const own = workItem.repositories.map((r) => r.id);
  return {
    kind: kind.kind,
    doneWhen: workItem.doneWhen,
    workItemRepositoryIds: own,
    customerRepositoryIds: [...own, ...workItem.otherRepositories.map((r) => r.id)],
    knownAreaIds: new Map(own.map((id) => [id, undefined])),
    listings: new Map(),
    askedQuestionIds: [],
    recordedDecisionIds: [],
    targetedAreas: workItem.functionalAreas,
    ...over,
  };
}

// A copy of a proposal changed by `change`, so each case starts from the
// passing one.
export function edited(proposal: Proposal, change: (draft: Proposal) => void): Proposal {
  const copy = structuredClone(proposal);
  change(copy);
  return copy;
}

// The one change request with this key, for a case to change.
export function crOf(proposal: Proposal, key: string): Proposal['changeRequests'][number] {
  const cr = proposal.changeRequests.find((candidate) => candidate.key === key);
  if (cr === undefined) throw new Error(`no ${key}`);
  return cr;
}

export function planOf(proposal: Proposal): NonNullable<Proposal['epicPlan']> {
  if (proposal.epicPlan === undefined) throw new Error('no plan');
  return proposal.epicPlan;
}
