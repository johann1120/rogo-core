// The approval page at phone width (_plans/change-request-agent-interface.md, 2.5): an agent's
// approval link is opened on a phone as often as at a desk, so at 375 px the page has no
// horizontal scroll, the work item's number and title wrap rather than run off the edge, and
// its offers (Approve, then Reject) stay on the screen. jsdom lays nothing out, so this is the check
// that the layout really holds; `ApprovalRequest.spec.tsx` covers what it says and does.

import type { ApprovalRequestWire } from '@rogo/api-schemas';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { TestShell } from '../../../test/browser/layout';

import { ApprovalRequest } from './ApprovalRequest';

const PHONE = { width: 375, height: 812 };
const ID = '00000000-0000-4000-8000-0000000000a1';
const WORK_ITEM = '00000000-0000-4000-8000-0000000000b1';
// Long enough to need three lines at 375 px, with one unbroken run that only `break-words` wraps.
const TITLE =
  'Login fails on Safari_17_4_WebKit_partitioned_cookie_storage_regression when the session cookie is older than the refresh token';

const PENDING: ApprovalRequestWire = {
  id: ID,
  subject: { kind: 'work_item', id: WORK_ITEM },
  approveUrl: `http://web.test/approvals/${ID}`,
  tool: 'set_status',
  toolSays: 'Cancel B-17 as won’t do',
  args: { workItemId: WORK_ITEM, status: 'canceled', cancelReason: 'wont_do' },
  facts: { displayNumber: 'B-17', title: TITLE, status: 'in_progress' },
  reason: 'The reporter says it no longer happens on the current release.',
  requestedBy: 'e2e-ops',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  claimedAt: null,
  executionId: null,
  result: null,
  expiresAt: '2026-10-16T12:00:00.000Z',
  createdAt: '2026-10-15T12:00:00.000Z',
};

function box(element: Element) {
  return element.getBoundingClientRect();
}

// The request's offers, as the api answers them (_plans/next-actions.md 7.4).
function offering() {
  const subject = { type: 'approval', id: PENDING.id, version: 'v' };
  const offer = (kind: string, label: string, primary: boolean) => ({
    subject,
    kind,
    mode: 'command',
    label,
    meaning: label,
    consequence: { keeps: 'k', drops: null },
    primary,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        Response.json({
          data: {
            subject,
            offers: [offer('approve', 'Approve', true), offer('reject', 'Reject', false)],
          },
        }),
      ),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the approval page at phone width', () => {
  it('has no horizontal scroll, wraps the work item, and keeps its offers on the screen', async () => {
    offering();
    await page.viewport(PHONE.width, PHONE.height);
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <TestShell>
          <ApprovalRequest initial={PENDING} />
        </TestShell>
      </BrowserApiProvider>,
    );
    const link = screen.getByRole('link', { name: `Work item B-17 ${TITLE}` });
    const approve = await screen.findByRole('button', { name: 'Approve' });
    const reject = screen.getByRole('button', { name: 'Reject' });
    await document.fonts.ready;

    // Nothing runs past the right edge.
    expect(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ).toBeLessThanOrEqual(0);

    // The work item's line wraps inside the screen, never cut to one line.
    const linkBox = box(link);
    expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(PHONE.width);
    const style = getComputedStyle(link);
    const set = Number.parseFloat(style.lineHeight);
    // `normal` reads as NaN; the browser's normal is about 1.2 × the font size.
    const lineHeight = Number.isNaN(set) ? 1.2 * Number.parseFloat(style.fontSize) : set;
    expect(linkBox.height).toBeGreaterThan(1.5 * lineHeight);

    // The offers in their order — Approve, the primary, first — each inside the screen.
    const approveBox = box(approve);
    const rejectBox = box(reject);
    for (const button of [approveBox, rejectBox]) {
      expect(button.x).toBeGreaterThanOrEqual(0);
      expect(button.x + button.width).toBeLessThanOrEqual(PHONE.width);
    }
    expect(approveBox.y < rejectBox.y || approveBox.x < rejectBox.x).toBe(true);
  });
});
