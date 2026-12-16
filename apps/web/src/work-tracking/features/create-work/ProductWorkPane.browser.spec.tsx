// Create product work item, in a real browser: with a long description the dialog's own
// body does not scroll — the form column does. Before the fix the pane had no height to fill, so
// the dialog scrolled and the form scrolled inside it (two scrollbars).

import type {
  ChoicesResponse,
  ProductSubjectPage,
  SessionEvent,
  TargetChatWire,
} from '@rogo/api-schemas';
import { render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { Dialog } from '@/shared/components/ui/dialog';
import { TestShell } from '../../../../test/browser/layout';
import {
  ApiProviders,
  body,
  fakeSocket,
  stubApi,
  stubTenant,
} from '../../../../test/test-kit/stub-api';
import { productTree } from './__fixtures__/product';
import { ProductAreaSelect } from './ProductAreaSelect';
import { ProductWorkPane } from './ProductWorkPane';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/product',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant();
const PROJECT_ID = '00000000-0000-4000-8000-000000000111';
const PRODUCT_ID = '00000000-0000-4000-8000-000000000101';

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: '00000000-0000-4000-8000-000000000101',
      name: 'Test Product',
      projects: [
        {
          id: PROJECT_ID,
          name: 'Test Project',
          repositories: [{ id: '00000000-0000-4000-8000-000000000121', name: 'sample-repo' }],
        },
      ],
    },
  ],
  initiatives: [],
};

const LONG = Array.from({ length: 80 }, (_, i) => `Line ${String(i + 1)} of the work.`).join(
  '\n\n',
);

// Only what the pane reads: the subject, its description and its files.
const SUBJECT = {
  subject: {
    id: PRODUCT_ID,
    kind: 'product',
    productId: CHOICES.products[0]?.id,
    customerId: TENANT.customerId,
    name: 'Test Product',
    projectId: null,
  },
  description: { body: LONG },
  attachments: [],
} as unknown as ProductSubjectPage;

beforeEach(() => {
  localStorage.clear();
  fakeSocket.connected = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Create product work item', () => {
  it('scrolls only the form and chat columns, never the dialog body', async () => {
    await page.viewport(1280, 600);
    const chat: TargetChatWire = {
      id: '00000000-0000-4000-8000-000000000301',
      type: 'work_item',
      customerId: TENANT.customerId,
      activityType: 'target_chat',
      agentId: '00000000-0000-4000-8000-000000000201',
      state: 'open',
      sessionKey: 'target-chat:00000000-0000-4000-8000-000000000301',
      openedBy: 'operator@shyfox.ai',
      createdAt: '2026-11-11T10:00:00Z',
      lastActivityAt: '2026-11-11T10:00:00Z',
      proposals: [],
    };
    const api = stubApi()
      .on('GET /*', null)
      .on('GET /api/work-items/choices', CHOICES)
      .on('GET /api/functional-areas', { repositories: [], unknownRepositoryIds: [] })
      .on('GET /api/attachments', [])
      .on('GET /api/work-item-proposals', [])
      .on('GET /api/work-items/aids/*', { suggestions: [] })
      .on('POST /api/target-chats', body({ data: chat }, 201))
      .on('GET /api/target-chats/:id', chat)
      .on('GET /api/conversations/:id/events', { ticketId: chat.sessionKey, events: [], cursor: 0 })
      .on('POST /api/conversations/:id/messages', body({ data: { outcome: 'sent' } }, 202))
      .install();
    render(
      <ApiProviders tenant={TENANT}>
        <TestShell>
          <ProductWorkPane
            page={SUBJECT}
            tree={productTree({
              customerId: TENANT.customerId,
              product: { id: CHOICES.products[0]?.id ?? '', name: 'Test Product' },
            })}
            tenant={TENANT}
            me="operator@shyfox.ai"
            onClose={vi.fn()}
            onCreated={vi.fn()}
          />
        </TestShell>
      </ApiProviders>,
    );
    await screen.findByLabelText('Work item kind');
    await userEvent.fill(screen.getByLabelText("What's needed"), LONG);
    const dialog = screen.getByRole('dialog', { name: 'Create product work item' });
    const form = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-slot="pane-form"]');
      if (found === null) throw new Error('no pane form');
      return found;
    });
    const dialogBody = dialog.querySelector<HTMLElement>('[data-product-work]')?.parentElement;
    if (dialogBody === null || dialogBody === undefined) throw new Error('no dialog body');

    await waitFor(() => {
      expect(form.scrollHeight).toBeGreaterThan(form.clientHeight);
    });
    expect(dialogBody.scrollHeight).toBe(dialogBody.clientHeight);
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await userEvent.fill(screen.getByTestId('composer-input'), 'Draw the screen');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(api.callsTo('POST /api/conversations/:id/messages')).toHaveLength(1);
    });
    const event: SessionEvent = {
      id: 'long-chat',
      seq: 1,
      ticketId: chat.sessionKey,
      turnId: 't1',
      ts: chat.createdAt,
      kind: 'agent.text',
      actor: 'agent',
      refId: 'long',
      text: LONG,
      state: 'done',
    };
    await waitFor(() => {
      expect(fakeSocket.listening('agent-session:event')).toBeGreaterThan(0);
    });
    fakeSocket.push('agent-session:event', event);
    const thread = await screen.findByTestId('session-thread');
    await waitFor(() => {
      expect(thread.scrollHeight).toBeGreaterThan(thread.clientHeight);
    });
    expect(dialogBody.scrollHeight).toBe(dialogBody.clientHeight);
    for (const scroller of [form, thread]) {
      for (
        let parent = scroller.parentElement;
        parent !== null && parent !== dialog;
        parent = parent.parentElement
      ) {
        expect(parent.scrollHeight).toBe(parent.clientHeight);
      }
    }
  });
});

function DeepAreaPicker() {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const areas = Array.from({ length: 60 }, (_, n) => ({
    id: `area-${String(n)}`,
    path: Array.from({ length: n + 1 }, (_, level) => `Long area level ${String(level)}`),
  }));
  return (
    <Dialog
      open
      onClose={() => {
        /* Kept open for layout inspection. */
      }}
      title="Deep area selection"
      aria-label="Deep area selection"
      size="wide"
    >
      <div className="flex h-[70vh] min-w-0 flex-col overflow-y-auto">
        <ProductAreaSelect areas={areas} selectedIds={selectedIds} onChange={setSelectedIds} />
      </div>
    </Dialog>
  );
}
it('keeps arbitrary-depth paths searchable, selectable by keyboard and inside the viewport', async () => {
  await page.viewport(640, 600);
  render(
    <TestShell>
      <DeepAreaPicker />
    </TestShell>,
  );
  const dialog = screen.getByRole('dialog', { name: 'Deep area selection' });
  const options = dialog.querySelector<HTMLElement>('[data-product-area-options]');
  if (options === null) throw new Error('Missing area options');
  expect(options.scrollHeight).toBeGreaterThan(options.clientHeight);
  expect(dialog.scrollWidth).toBe(dialog.clientWidth);
  await userEvent.fill(screen.getByLabelText('Search areas'), 'Long area level 59');
  const option = screen.getByRole('checkbox');
  option.focus();
  await userEvent.keyboard(' ');
  expect(option).toHaveProperty('checked', true);
  const selected = dialog.querySelector<HTMLElement>('[data-selected-product-areas]');
  expect(selected?.textContent).toContain('Long area level 59');
  expect(dialog.scrollWidth).toBe(dialog.clientWidth);
});
