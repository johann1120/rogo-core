// The adapters are the dialog's only way in: a design (full payload, or the
// fields the review route picks) and an Epic's plan in each of its shapes. Old
// data — no `highLevel` — must read as null, so the caller shows no button.

import { COMPONENT_KINDS, highLevelDesignSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  beforeAfterView,
  CR_IDS,
  contractView,
  dataShapeView,
  designHighLevel,
  designPayload,
  epicHighLevel,
  flowView,
  lifecycleView,
  mermaidView,
  proposalEpicPlan,
  reworkDraftPlan,
  storedEpicPlan,
  wireframeView,
} from './__fixtures__/high-level-design';
import {
  COMPONENT_KIND_ICON,
  fromEpicPlan,
  fromSolutionDesign,
  type ResolveWaveMember,
  type SolutionDesignHighLevelSource,
} from './view-model';

const byKey: ResolveWaveMember = (key) =>
  /^C\d+$/.test(key) ? { label: key, title: `Change ${key}` } : null;

describe('fixtures', () => {
  it('every high-level design and view parses with the reader schema', () => {
    for (const hld of [designHighLevel, epicHighLevel]) {
      expect(highLevelDesignSchema.safeParse(hld).success).toBe(true);
    }
    const views = [
      wireframeView,
      beforeAfterView,
      lifecycleView,
      dataShapeView,
      contractView,
      mermaidView,
      flowView,
    ];
    expect(
      highLevelDesignSchema.safeParse({ ...designHighLevel, views: views.slice(0, 3) }).success,
    ).toBe(true);
    expect(
      highLevelDesignSchema.safeParse({ ...designHighLevel, views: views.slice(3, 6) }).success,
    ).toBe(true);
  });
});

describe('fromSolutionDesign', () => {
  it('reads an old design — no highLevel — as null', () => {
    const old = Object.fromEntries(
      Object.entries(designPayload).filter(([key]) => key !== 'highLevel'),
    );
    expect(fromSolutionDesign(old)).toBeNull();
    expect(fromSolutionDesign(null)).toBeNull();
  });

  it('reads an unreadable highLevel as null', () => {
    expect(fromSolutionDesign({ ...designPayload, highLevel: { headline: 'x' } })).toBeNull();
  });

  it('takes profile, headline and views from highLevel, the rest from the design', () => {
    const model = fromSolutionDesign(designPayload);
    expect(model).not.toBeNull();
    expect(model?.parent).toBe('design');
    expect(model?.profile).toEqual({ shape: 'feature', scale: 'large' });
    expect(model?.headline).toBe('Invoices gain payments and a computed balance.');
    expect(model?.views.map((v) => v.kind)).toEqual(['change_map', 'flow']);
    expect(model?.goals).toEqual(['Record part-payments', 'Show what is owed']);
    expect(model?.nonGoals).toEqual(['Refunds']);
    expect(model?.decisions).toEqual([
      { text: 'Balance is computed', detail: 'Never stored; summed on read' },
    ]);
    expect(model?.risks).toEqual([{ text: 'Rounding drift', detail: 'Cents only' }]);
    expect(model?.waves).toBeNull();
  });

  it('cards a component by key: first responsibility as its role, first area as its group', () => {
    const model = fromSolutionDesign(designPayload);
    expect(model?.components.get('P1')).toEqual({
      key: 'P1',
      name: 'Payment recorder',
      role: 'Records a payment against an invoice',
      area: 'billing',
      areas: ['billing', 'payments'],
      kind: 'service',
      change: 'new',
    });
    // No area: "Other". No kind: no icon. No responsibility: no role.
    expect(model?.components.get('P3')).toMatchObject({
      area: 'Other',
      kind: null,
      role: null,
      change: 'modified',
    });
  });

  it('groups an unmapped component under "Other", as design.md does', () => {
    const model = fromSolutionDesign({
      ...designPayload,
      components: [{ key: 'P1', name: 'Loose part', change: 'new', areas: ['unmapped'] }],
    });
    expect(model?.components.get('P1')).toMatchObject({ area: 'Other', areas: [] });
  });

  it('reads the picked object the review route returns the same as the payload', () => {
    const picked: SolutionDesignHighLevelSource = {
      highLevel: designPayload.highLevel,
      components: designPayload.components,
      goals: designPayload.goals,
      nonGoals: designPayload.nonGoals,
      decisions: designPayload.decisions,
      risks: designPayload.risks,
    };
    expect(fromSolutionDesign(picked)).toEqual(fromSolutionDesign(designPayload));
  });

  it('names areas through areaLabel when given', () => {
    const model = fromSolutionDesign(designPayload, { areaLabel: (id) => `apps/${id}` });
    expect(model?.components.get('P1')?.area).toBe('apps/billing');
  });

  it('drops a kind that is not one of the seven', () => {
    const model = fromSolutionDesign({
      ...designPayload,
      components: [{ ...designPayload.components[0], kind: 'database' }],
    });
    expect(model?.components.get('P1')?.kind).toBeNull();
  });
});

describe('fromEpicPlan', () => {
  it('reads an old plan — no highLevel — as null', () => {
    expect(fromEpicPlan(undefined, storedEpicPlan, byKey)).toBeNull();
    expect(fromEpicPlan(null, proposalEpicPlan, byKey)).toBeNull();
  });

  it('reads a stored plan: waves of change request ids, named by the resolver', () => {
    const numbers = new Map<string, { label: string; title: string }>([
      [CR_IDS[0], { label: 'CR-4', title: 'Pay page' }],
      [CR_IDS[1], { label: 'CR-5', title: 'Ledger' }],
    ]);
    const model = fromEpicPlan(
      storedEpicPlan.highLevel,
      storedEpicPlan,
      (id) => numbers.get(id) ?? null,
    );
    expect(model?.parent).toBe('epic');
    expect(model?.waves).toEqual([
      { members: [{ label: 'CR-4', title: 'Pay page' }], why: 'The page first' },
      // A member the resolver does not know is left out.
      { members: [{ label: 'CR-5', title: 'Ledger' }], why: 'Then the ledger' },
    ]);
  });

  it('reads a proposal: waves of keys, the rest from the plan', () => {
    const model = fromEpicPlan(proposalEpicPlan.highLevel, proposalEpicPlan, byKey);
    expect(model?.headline).toBe('Clients pay a sent invoice by card.');
    expect(model?.goals).toEqual(['Card payments from a pay link']);
    expect(model?.nonGoals).toEqual(['Subscriptions']);
    expect(model?.decisions).toEqual([
      { text: 'Only the webhook marks paid', detail: 'Signed provider event' },
    ]);
    expect(model?.risks).toEqual([{ text: 'Webhook replay', detail: 'Idempotency key' }]);
    expect(model?.waves?.map((w) => w.members.map((m) => m.label))).toEqual([['C1'], ['C2']]);
    expect(model?.components.get('K1')).toEqual({
      key: 'K1',
      name: 'Pay page',
      role: 'Public page a client pays from',
      area: 'getting-paid',
      areas: ['getting-paid'],
      kind: 'ui',
      change: 'new',
    });
    // No functional area: "Other"; no kind: no icon.
    expect(model?.components.get('K2')).toMatchObject({ area: 'Other', kind: null });
  });

  it('reads a rework draft with parts not written yet', () => {
    const model = fromEpicPlan(reworkDraftPlan.highLevel, reworkDraftPlan, byKey);
    expect(model?.goals).toEqual([]);
    expect(model?.decisions).toEqual([]);
    expect(model?.risks).toEqual([]);
    expect(model?.components.size).toBe(2);
    expect(model?.waves).toEqual([
      {
        members: [
          { label: 'C1', title: 'Change C1' },
          { label: 'C2', title: 'Change C2' },
        ],
        why: 'Together now',
      },
    ]);
  });

  it('passes the repository to areaLabel', () => {
    const seen: (string | undefined)[] = [];
    const model = fromEpicPlan(epicHighLevel, proposalEpicPlan, byKey, {
      areaLabel: (id, repositoryId) => {
        seen.push(repositoryId);
        return `path/${id}`;
      },
    });
    expect(model?.components.get('K1')?.area).toBe('path/getting-paid');
    expect(seen).toEqual(['00000000-0000-4000-8000-000000000001']);
  });

  it('draws a plan that is not an object as one with nothing but its high-level design', () => {
    const model = fromEpicPlan(epicHighLevel, null, byKey);
    expect(model?.components.size).toBe(0);
    expect(model?.waves).toEqual([]);
  });
});

describe('COMPONENT_KIND_ICON', () => {
  it('has an icon for every kind', () => {
    for (const kind of COMPONENT_KINDS) expect(COMPONENT_KIND_ICON.get(kind)).toBeDefined();
  });
});
