// High-level designs for the view's specs: one view of each kind, a design
// payload carrying P-keyed components, and an Epic plan in its three shapes
// (stored: waves of change request ids; proposal and rework draft: `C` keys).
// Every `highLevel` here parses with `highLevelDesignSchema` (a spec holds it).

import type { HighLevelDesign, HighLevelDesignViewOf } from '@rogo/api-schemas';

export const wireframeView: HighLevelDesignViewOf<'wireframe'> = {
  kind: 'wireframe',
  title: 'The step card',
  why: 'Shows the footer goes and the history moves into a fold.',
  surface: 'Change request page, step card',
  before: [
    {
      label: 'Header',
      layout: 'row',
      change: 'unchanged',
      items: [
        { label: 'Design', type: 'heading', change: 'unchanged' },
        { label: 'Redo', type: 'button', change: 'removed', note: 'Moves to the menu' },
      ],
    },
    {
      label: 'Footer',
      layout: 'row',
      change: 'removed',
      items: [{ label: 'Attempt 3 of 3', type: 'meta', change: 'removed' }],
    },
  ],
  after: [
    {
      label: 'Header',
      layout: 'row',
      change: 'changed',
      items: [
        { label: 'Design', type: 'heading', change: 'unchanged' },
        { label: 'History', type: 'chip', change: 'added' },
      ],
    },
  ],
};

export const beforeAfterView: HighLevelDesignViewOf<'before_after'> = {
  kind: 'before_after',
  title: 'Renamed guides',
  why: 'The old and new names side by side.',
  surface: 'Agent guides',
  elements: [
    { element: 'Root guide', change: 'changed', before: 'CLAUDE.md', after: 'AGENTS.md' },
    { element: 'Old pointer', change: 'removed', before: 'See CLAUDE.md', after: '' },
    { element: 'Index', change: 'added', before: '', after: 'guides/index.md' },
  ],
};

export const changeMapView: HighLevelDesignViewOf<'change_map'> = {
  kind: 'change_map',
  title: 'Parts of recording a payment',
  why: 'One balance feeds the check, the read and the dashboard.',
  components: [
    { key: 'P1', change: 'new' },
    { key: 'P2', change: 'changed' },
    { key: 'P3', change: 'unchanged' },
  ],
  links: [
    { from: 'P1', to: 'P2', label: 'Balance', change: 'new' },
    { from: 'P2', to: 'P3', label: 'Totals', change: 'changed' },
  ],
};

export const flowView: HighLevelDesignViewOf<'flow'> = {
  kind: 'flow',
  title: 'Paying an invoice',
  why: 'Only the provider’s confirmation marks it paid.',
  actors: ['Client', 'P1', 'P2'],
  steps: [
    { from: 'Client', to: 'P1', what: 'Opens the pay link', change: 'new' },
    { from: 'P1', to: 'P2', what: 'Records the payment', change: 'changed' },
    { from: 'P2', to: 'P1', what: 'New balance', change: 'unchanged' },
  ],
};

export const lifecycleView: HighLevelDesignViewOf<'lifecycle'> = {
  kind: 'lifecycle',
  title: 'An invoice',
  why: 'A new part-paid state.',
  entity: 'Invoice',
  states: [
    { name: 'Sent', note: 'Waiting for money', change: 'unchanged' },
    { name: 'Part paid', note: 'Some money in', change: 'new' },
    { name: 'Paid', note: 'Balance zero', change: 'changed' },
  ],
  moves: [
    { from: 'Sent', to: 'Part paid', when: 'A payment below the total', change: 'new' },
    { from: 'Part paid', to: 'Paid', when: 'The balance reaches zero', change: 'new' },
  ],
};

export const dataShapeView: HighLevelDesignViewOf<'data_shape'> = {
  kind: 'data_shape',
  title: 'Payments',
  why: 'A new table beside the invoice.',
  entities: [
    {
      name: 'Payment',
      change: 'new',
      fields: [
        { name: 'amountCents', change: 'added', note: 'What was paid' },
        { name: 'legacyRef', change: 'removed', note: 'No longer kept' },
      ],
    },
  ],
};

export const contractView: HighLevelDesignViewOf<'contract'> = {
  kind: 'contract',
  title: 'The provider webhook',
  why: 'What the provider sends us.',
  between: ['Payment provider', 'P1'],
  carries: [
    { item: 'payment.succeeded', change: 'added', note: 'Signed confirmation' },
    { item: 'amount', change: 'unchanged', note: 'In cents' },
  ],
};

export const mermaidView: HighLevelDesignViewOf<'mermaid'> = {
  kind: 'mermaid',
  title: 'Retry timing',
  why: 'When a retry fires.',
  shows: 'The retry schedule',
  mermaid: 'graph LR\n  A --> B\n  classDef hot fill:red\n  style A fill:blue',
};

export const designHighLevel: HighLevelDesign = {
  profile: { shape: 'feature', scale: 'large' },
  headline: 'Invoices gain payments and a computed balance.',
  views: [changeMapView, flowView],
};

/** A design payload as `solution_architect` records it (only what the view reads). */
export const designPayload = {
  depth: 'full',
  goals: ['Record part-payments', 'Show what is owed'],
  nonGoals: ['Refunds'],
  components: [
    {
      key: 'P1',
      name: 'Payment recorder',
      change: 'new',
      kind: 'service',
      areas: ['billing', 'payments'],
      responsibility: ['Records a payment against an invoice', 'Closes it at zero'],
    },
    {
      key: 'P2',
      name: 'Invoice store',
      change: 'modified',
      kind: 'store',
      areas: ['billing'],
      responsibility: ['Keeps invoices and their payments'],
    },
    { key: 'P3', name: 'Dashboard', change: 'modified', responsibility: [] },
  ],
  decisions: [
    { title: 'Balance is computed', decision: 'Never stored; summed on read', slug: 'computed' },
  ],
  risks: [{ id: 'r1', risk: 'Rounding drift', mitigation: 'Cents only', severity: 'low' }],
  highLevel: designHighLevel,
};

export const epicHighLevel: HighLevelDesign = {
  profile: { shape: 'system', scale: 'large' },
  headline: 'Clients pay a sent invoice by card.',
  views: [
    {
      kind: 'change_map',
      title: 'Online payment',
      why: 'Two new public parts on three changed ones.',
      components: [
        { key: 'K1', change: 'new' },
        { key: 'K2', change: 'changed' },
      ],
      links: [{ from: 'K1', to: 'K2', label: 'Cleared payment', change: 'new' }],
    },
  ],
};

const epicPlanBody = {
  goals: ['Card payments from a pay link'],
  nonGoals: ['Subscriptions'],
  components: [
    {
      key: 'K1',
      name: 'Pay page',
      role: 'Public page a client pays from',
      repositoryId: '00000000-0000-4000-8000-000000000001',
      functionalAreaId: 'getting-paid',
      change: 'new',
      kind: 'ui',
      implementedBy: ['C1'],
    },
    {
      key: 'K2',
      name: 'Ledger',
      role: 'Marks invoices paid',
      repositoryId: '00000000-0000-4000-8000-000000000001',
      change: 'changed',
      implementedBy: ['C2'],
    },
  ],
  designDecisions: [
    {
      key: 'ED1',
      decision: 'Only the webhook marks paid',
      chosen: 'Signed provider event',
      alternatives: [{ option: 'Redirect', whyNot: 'Forgeable' }],
      concerns: ['C1'],
    },
  ],
  risks: [{ risk: 'Webhook replay', mitigation: 'Idempotency key' }],
  relations: [{ from: 'K1', to: 'K2', what: 'Payment' }],
};

export const CR_IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
] as const;

/** A stored plan: its waves name change request ids (`planWithIds`). */
export const storedEpicPlan = {
  ...epicPlanBody,
  highLevel: epicHighLevel,
  waves: [
    { changeRequests: [CR_IDS[0]], why: 'The page first' },
    { changeRequests: [CR_IDS[1], '99999999-9999-4999-8999-999999999999'], why: 'Then the ledger' },
  ],
};

/** A proposal's plan: its waves name the proposal's `C` keys. */
export const proposalEpicPlan = {
  ...epicPlanBody,
  highLevel: epicHighLevel,
  waves: [
    { changeRequests: ['C1'], why: 'The page first' },
    { changeRequests: ['C2'], why: 'Then the ledger' },
  ],
};

/** A rework draft: partial, some parts not written yet. */
export const reworkDraftPlan = {
  highLevel: epicHighLevel,
  components: epicPlanBody.components,
  waves: [{ changeRequests: ['C1', 'C2'], why: 'Together now' }],
};
