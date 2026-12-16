// The old pop-out address (02-base-conversation U4): `/sessions/<ticketId>` redirects to the
// conversation's pop-out, `/conversations/<ticketId>` — a step's conversation id is its ticket id.

import { describe, expect, it, vi } from 'vitest';

const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock('next/navigation', () => ({ redirect }));

import SessionPopOutRedirect from './page';

describe('/sessions/[ticketId]', () => {
  it('redirects to the conversation pop-out of the same id', async () => {
    await expect(
      SessionPopOutRedirect({ params: Promise.resolve({ ticketId: 'ticket-1' }) }),
    ).rejects.toThrow('NEXT_REDIRECT /conversations/ticket-1');
    expect(redirect).toHaveBeenCalledWith('/conversations/ticket-1');
  });
});
