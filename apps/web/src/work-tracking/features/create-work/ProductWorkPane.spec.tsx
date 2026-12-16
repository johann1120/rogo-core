// @vitest-environment jsdom
import type { ChoicesResponse, TargetProposalWire, WorkItem } from '@rogo/api-schemas';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import type { TargetChatOptions } from '@/work-tracking/components/target-chat/useTargetChat';
import type { WorkItemPaneProps } from '@/work-tracking/features/work-items/WorkItemPane';
import { ApiProviders, refusal, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';
import {
  AREA,
  AT,
  CUSTOMER,
  id,
  PRODUCT,
  PROJECT,
  productArea,
  productTree,
  subjectPage,
} from './__fixtures__/product';
import { ProductWorkPane } from './ProductWorkPane';

const assist = vi.hoisted(() => ({
  proposals: [] as TargetProposalWire[],
  push: (_p: TargetProposalWire[]) => {
    /* Assigned by the live hook. */
  },
  targets: [] as TargetChatOptions[],
  unavailable: false,
  send: vi.fn(),
  decide: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/work-tracking/components/target-chat/useTargetChat', () => ({
  useTargetChat: (options: TargetChatOptions) => {
    const [proposals, setProposals] = useState(assist.proposals);
    assist.push = setProposals;
    assist.targets.push(options);
    return {
      proposals,
      unavailable: assist.unavailable,
      unavailableReason: assist.unavailable ? 'Ask is unavailable' : null,
      error: null,
      sending: false,
      send: assist.send,
      decide: (proposalId: string, field: string, outcome: 'accepted' | 'dismissed') => {
        assist.decide(proposalId, field, outcome);
        setProposals(decidedProposals(proposals, proposalId, field, outcome));
        return Promise.resolve(null);
      },
    };
  },
}));
vi.mock('@/work-tracking/components/target-chat/TargetChat', () => ({
  TargetChat: () => <p>Shared Ask conversation</p>,
}));
vi.mock('@/work-tracking/features/work-items/WorkItemPane', () => ({
  WorkItemPane: (props: WorkItemPaneProps) => {
    const [title, setTitle] = useState('New work');
    return (
      <>
        <Input
          aria-label="Draft title"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
        <span>{props.choices.products.map((p) => p.name).join(',')}</span>
        <Button
          type="button"
          onClick={() => {
            void props
              .onCreate?.({
                customerId: CUSTOMER,
                clientId: id(90),
                projectIds: [PROJECT],
                title,
                description: 'Work description',
                kind: 'request',
                status: 'todo',
                functionalAreas: [],
              })
              .then((item) => {
                props.onCreated(item, false);
              })
              .catch(() => {
                /* Returning to the draft cancels review. */
              });
          }}
        >
          Review draft
        </Button>
      </>
    );
  },
}));
function decidedProposals(
  proposals: TargetProposalWire[],
  proposalId: string,
  field: string,
  outcome: 'accepted' | 'dismissed',
) {
  return proposals.map((proposal) =>
    proposal.id === proposalId
      ? { ...proposal, decisions: [{ field, outcome, decidedAt: AT, decidedBy: 'ada' }] }
      : proposal,
  );
}
const CHILD = id(50),
  FILE = id(70);
const TREE = productTree({
  areas: [
    productArea(),
    productArea({
      id: CHILD,
      parentId: AREA,
      depth: 2,
      pathIds: [AREA, CHILD],
      path: ['Payments', 'Cards'],
      title: 'Cards',
    }),
  ],
});
const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Selected product',
      projects: [{ id: PROJECT, name: 'Execution', repositories: [] }],
    },
    { id: id(91), name: 'Foreign product', projects: [] },
  ],
  initiatives: [],
};
const ITEM = { id: id(80), displayNumber: 'RQ-1' } as WorkItem;
function setup() {
  return stubApi()
    .on('GET /api/work-items/choices', CHOICES)
    .on('GET /api/product/products/:id/work-area-options', {
      areas: TREE.areas.map((area) => ({
        id: area.id,
        path: area.path,
        description: 'Relevant area description',
      })),
    })
    .on('POST /api/product/products/:id/work-item-attachments', [
      { id: FILE, filename: 'Area proof.txt' },
    ])
    .on('POST /api/product/products/:id/work-items', ITEM)
    .install();
}
function mount() {
  const onCreated = vi.fn();
  const view = render(
    <ApiProviders tenant={stubTenant({ customerId: CUSTOMER, productId: PRODUCT })}>
      <ProductWorkPane
        tree={TREE}
        page={subjectPage({ kind: 'product', id: PRODUCT })}
        tenant={stubTenant({ customerId: CUSTOMER, productId: PRODUCT })}
        me="ada"
        onClose={vi.fn()}
        onCreated={onCreated}
      />
    </ApiProviders>,
  );
  return { ...view, onCreated };
}
async function review() {
  fireEvent.click(await screen.findByRole('button', { name: 'Review draft' }));
  await screen.findByRole('dialog', { name: 'Review product areas' });
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Create work item' })).not.toHaveProperty(
      'disabled',
      true,
    );
  });
}
function proposal(areaIds: string[], seen: string[] = []): TargetProposalWire {
  return {
    id: id(60),
    conversationId: id(61),
    targetType: 'form',
    targetRef: {},
    descriptorVersion: 1,
    changes: { areaIds },
    seen: { areaIds: seen },
    rationale: 'Cards handles the payment flow',
    decisions: [],
    status: 'pending',
    createdAt: AT,
  } as unknown as TargetProposalWire;
}
beforeEach(() => {
  assist.proposals = [];
  assist.targets = [];
  assist.unavailable = false;
  assist.send.mockResolvedValue(true);
  assist.decide.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Product work creation review', () => {
  it('restricts execution choices to this product and submits only confirmed area/file ids', async () => {
    const api = setup(),
      { onCreated } = mount();
    expect(await screen.findByText('Selected product')).toBeTruthy();
    expect(screen.queryByText('Foreign product')).toBeNull();
    await review();
    expect(screen.getByRole('checkbox', { name: 'Area proof.txt' })).not.toHaveProperty(
      'checked',
      true,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Payments / Cards' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create work item' })).not.toHaveProperty(
        'disabled',
        true,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create work item' }));
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(ITEM);
    });
    expect(api.last('POST /api/product/products/:id/work-items')?.body).toMatchObject({
      projectId: PROJECT,
      areaIds: [CHILD],
      keepAttachmentIds: [],
    });
  });
  it('uses shared Ask proposals with rationale, explicit Accept/Dismiss and existing-id validation', async () => {
    const api = setup();
    mount();
    await review();
    fireEvent.click(screen.getByRole('button', { name: 'Suggest areas' }));
    expect(assist.send).toHaveBeenCalled();
    expect(assist.targets.at(-1)).toMatchObject({
      type: 'form',
      state: { productId: PRODUCT, title: 'New work', description: 'Work description' },
    });
    act(() => {
      assist.push([proposal([CHILD])]);
    });
    expect(screen.getByText(/Cards handles/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create work item' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(api.callsTo('POST /api/product/products/:id/work-items')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Accept the suggested product areas' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Payments / Cards' })).toHaveProperty(
        'checked',
        true,
      );
    });
    act(() => {
      assist.push([proposal([id(999)], [CHILD])]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept the suggested product areas' }));
    expect((await screen.findByRole('alert')).textContent).toContain('outside this product');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the suggested product areas' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Payments / Cards' })).toHaveProperty(
        'checked',
        true,
      );
    });
  });
  it('keeps manual selection available when Ask is unavailable', async () => {
    assist.unavailable = true;
    setup();
    mount();
    await review();
    expect(screen.getByText('Ask is unavailable')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search areas'), { target: { value: 'Cards' } });
    expect(screen.queryByRole('checkbox', { name: 'Payments' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Payments / Cards' }));
    expect(screen.getByRole('checkbox', { name: 'Payments / Cards' })).toHaveProperty(
      'checked',
      true,
    );
  });
  it('refuses a late suggestion after manual selection changes', async () => {
    setup();
    mount();
    await review();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Payments' }));
    act(() => {
      assist.push([proposal([CHILD])]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept the suggested product areas' }));
    expect((await screen.findByRole('alert')).textContent).toContain('selection changed');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the suggested product areas' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Payments' })).toHaveProperty('checked', true);
    });
  });
  it('opens a fresh target after Back and editing the draft; late replies from the old review cannot apply', async () => {
    setup();
    mount();
    await review();
    const old = assist.targets.at(-1);
    fireEvent.click(screen.getByRole('button', { name: 'Back to draft' }));
    fireEvent.change(screen.getByLabelText('Draft title'), { target: { value: 'Changed draft' } });
    await review();
    expect(assist.targets.at(-1)?.ref).not.toEqual(old?.ref);
    expect(assist.targets.at(-1)?.state).toMatchObject({ title: 'Changed draft' });
    expect(() => old?.apply?.({ areaIds: [CHILD] })).toThrow('review is closed');
    expect(screen.getByRole('checkbox', { name: 'Payments / Cards' })).not.toHaveProperty(
      'checked',
      true,
    );
  });
  it('freezes an uncertain create and retries its original operation without changing selected ids', async () => {
    const api = setup().once(
      'POST /api/product/products/:id/work-items',
      refusal(503, 'INTERRUPTED', 'Reply lost'),
    );
    mount();
    await review();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Payments' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create work item' })).not.toHaveProperty(
        'disabled',
        true,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create work item' }));
    expect(
      await screen.findByRole('button', { name: 'Retry original creation' }),
    ).not.toHaveProperty('disabled', true);
    expect(screen.getByRole('checkbox', { name: 'Payments' }).matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Back to draft' })).toHaveProperty('disabled', true);
    const original = api.last('POST /api/product/products/:id/work-items')?.body;
    fireEvent.click(screen.getByRole('button', { name: 'Retry original creation' }));
    await waitFor(() => {
      expect(api.callsTo('POST /api/product/products/:id/work-items')).toHaveLength(2);
    });
    expect(api.last('POST /api/product/products/:id/work-items')?.body).toEqual(original);
  });
});
