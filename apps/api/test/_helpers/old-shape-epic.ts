// An Epic's proposal in the shape every stored one has today, before the high-level design
// (_plans/high-level-design/plan.md, Phase 0, 0.3 and 0.4): its plan has no `highLevel`, and
// nothing in it names one. Frozen here as plain JSON, not as a `Proposal` and not built by the
// Null host, so a later phase that changes the schema, its types or the Null proposal cannot
// change what "old shape" means: the baselines that read it stay comparable.
//
// Every part of the plan is filled — goals, non-goals, an entity, a contract across the two
// repositories, two decisions, quality, risks, rollout, three components (one new, one with a
// functional area), relations and two waves — so a reader that drops or renames any of them shows.

// One requirement delivering one "Done when" line.
function requirement(id: string, line: string): Record<string, unknown> {
  return {
    id,
    title: `Delivers ${line}`,
    type: 'functional',
    statement: [`The change delivers what ${line} asks for.`],
    acceptanceCriteria: [
      {
        id: `${id}-AC1`,
        criterion: `Once the change is merged, it delivers what ${line} asks for.`,
        shape: 'example',
      },
    ],
    derivedFrom: line,
  };
}

// The work item's own "Done when" lines are DW1…DW3 (an Epic created with three acceptance
// criteria lines); its two repositories are given.
export function oldShapeEpicProposal(repositories: {
  first: string;
  second: string;
}): Record<string, unknown> {
  const { first, second } = repositories;
  return {
    verdict: { outcome: 'proceed', reason: ['Refunds touch the ledger and the admin.'] },
    understood: ['A customer can be refunded, and the admin sees every refund.'],
    changeRequests: [
      {
        key: 'C1',
        repositoryId: first,
        title: 'Refund an invoice',
        kind: 'change',
        covers: ['DW1', 'DW3'],
        after: [],
        requirements: [requirement('R1', 'DW1'), requirement('R2', 'DW3')],
        scope: { in: ['Refunding an invoice in full'], out: ['Partial refunds'] },
        areas: [{ area: 'unmapped', role: 'primary', reason: 'No code map is read here.' }],
        constraints: [],
        openQuestions: [],
        smells: [],
      },
      {
        key: 'C2',
        repositoryId: second,
        title: 'List the refunds',
        kind: 'change',
        covers: ['DW2'],
        after: ['C1'],
        requirements: [requirement('R1', 'DW2')],
        scope: { in: ['The admin list of refunds'], out: [] },
        areas: [{ area: 'unmapped', role: 'primary', reason: 'No code map is read here.' }],
        constraints: [],
        openQuestions: [],
        smells: [],
      },
    ],
    decisions: [
      {
        id: 'D1',
        decision: 'Where a refund goes',
        chosen: 'Back to the card it was paid with',
        reason: 'The owner said so.',
        source: 'owner',
      },
    ],
    notes: {},
    epicPlan: {
      goals: ['A customer can be refunded in full.', 'The admin sees every refund.'],
      nonGoals: ['Partial refunds.'],
      entities: [
        {
          key: 'N1',
          name: 'Refund',
          meaning: 'Money returned against one paid invoice.',
          lifecycle: 'Requested, then settled or failed; never reopened.',
          owner: 'K1',
        },
      ],
      contracts: [
        {
          key: 'T1',
          between: ['K1', 'K2'],
          what: 'The ledger tells the admin each refund: its invoice, amount and state.',
          honouredBy: ['C1', 'C2'],
        },
      ],
      designDecisions: [
        {
          key: 'ED1',
          decision: 'Where refunds are recorded',
          chosen: 'In the ledger, beside the invoice',
          alternatives: [
            { option: 'A refunds service of its own', whyNot: 'One more store for one record.' },
          ],
          concerns: ['C1', 'C2'],
        },
        {
          key: 'ED2',
          decision: 'How the admin learns of a refund',
          chosen: 'It reads the ledger',
          alternatives: [{ option: 'An event per refund', whyNot: 'Nothing else listens.' }],
          concerns: ['C2'],
        },
      ],
      quality: {
        security: ['Only the account owner can ask for a refund.'],
        operations: ['A failed refund is visible in the admin.'],
        cost: ['Nothing changes for cost.'],
      },
      risks: [
        {
          risk: 'A refund is paid twice.',
          mitigation: 'A refunded invoice refuses a second refund.',
        },
      ],
      rollout: ['The ledger lands first; the admin list after it.'],
      components: [
        {
          key: 'K1',
          name: 'Ledger',
          role: 'Records invoices, payments and now refunds.',
          repositoryId: first,
          functionalAreaId: 'invoicing',
          change: 'changed',
          implementedBy: ['C1'],
        },
        {
          key: 'K2',
          name: 'Admin reports',
          role: 'Lists what happened for the admin.',
          repositoryId: second,
          change: 'changed',
          implementedBy: ['C2'],
        },
        {
          key: 'K3',
          name: 'Refund button',
          role: 'Where a customer asks for a refund.',
          repositoryId: first,
          change: 'new',
          implementedBy: ['C1'],
        },
      ],
      relations: [
        { from: 'K3', to: 'K1', what: 'Asks the ledger for a refund.' },
        { from: 'K2', to: 'K1', what: 'Reads the refunds.' },
      ],
      waves: [
        { changeRequests: ['C1'], why: 'The ledger records refunds first.' },
        { changeRequests: ['C2'], why: 'The admin lists what C1 records.' },
      ],
    },
  };
}
