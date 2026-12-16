// @vitest-environment jsdom
// One finding: what it is, the aside, what it is on, its why, the judgement (a verdict in `info`,
// "Not judged:" muted), and what it offers (_plans/next-actions.md 8.1) — its offers, rendered by
// `<ItemOffers>` and sent through the one act route, a link going where it is done; hovering marks
// its row, and the words open the row's card. With nothing offered, it has no buttons; it has
// none of its own. A detail line under the why (Phase 5, 5.4).

import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findingOffer } from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ItemOffers } from './in-flight/ItemOffers';
import { Suggestion, type SuggestionProps } from './Suggestion';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderOne(over: Partial<SuggestionProps> = {}) {
  render(
    <ul>
      <Suggestion
        glyph="out_of_date"
        what="CR-5 is out of date"
        aside="2 h"
        subject={<span>CR-5 Refund a captured payment</span>}
        why="Since its base: CR-9 landed in Payments (3 files)."
        {...over}
      />
    </ul>,
  );
  return screen.getByRole('listitem');
}

describe('Suggestion', () => {
  it('says what, on what, why and the judgement', () => {
    const item = renderOne({
      judgement: { label: 'Affects', text: 'CR-9 stores amounts in minor units.', judged: true },
    });
    expect(within(item).getByText('CR-5 is out of date')).toBeTruthy();
    expect(within(item).getByText('2 h')).toBeTruthy();
    expect(within(item).getByText('CR-5 Refund a captured payment')).toBeTruthy();
    expect(within(item).getByText(/CR-9 landed in Payments/)).toBeTruthy();
    const verdict = within(item).getByText('Affects');
    expect(verdict.className).toContain('text-info');
    expect(item.querySelector<HTMLElement>('[data-slot="judgement"]')?.dataset['judged']).toBe(
      'true',
    );
    expect(within(item).queryAllByRole('button')).toHaveLength(0);
  });

  it('folds the detail under a closed Details and cuts a long why to two lines', () => {
    const areas = Array.from({ length: 40 }, (_, i) => `Area ${String(i)}`).join(', ');
    const long = `Since its base: 1 commit outside Rogo in ${areas}.`;
    const item = renderOne({
      why: long,
      detail: <span>Waits for CR-48</span>,
      judgement: { label: 'Affects', text: 'CR-9 stores amounts in minor units.', judged: true },
    });
    expect(item.querySelector('[data-slot="why"]')?.className).toContain('line-clamp-2');
    const details = item.querySelector<HTMLDetailsElement>('[data-slot="dispatch-details"]');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('Waits for CR-48');
    expect(details?.textContent).toContain('CR-9 stores amounts in minor units.');
    expect(details?.textContent).toContain('Area 39');
  });

  it('has no Details for a short why alone', () => {
    const item = renderOne();
    expect(item.querySelector('[data-slot="dispatch-details"]')).toBeNull();
  });

  it('says muted when not judged', () => {
    const item = renderOne({
      judgement: { label: 'Not judged:', text: 'no model is set for Ask.', judged: false },
    });
    expect(within(item).getByText('Not judged:').className).toContain('text-muted-foreground');
    expect(within(item).getByText('no model is set for Ask.')).toBeTruthy();
  });

  it('shows what it offers, sent through the act route, and no button of its own', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(Response.json({ data: { status: 'done', says: 'Started.', output: null } })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onDone = vi.fn();
    const key = 'landed:x:y';
    const offers = [
      findingOffer(key, 'redo', 'Redo the release plan', '/change-requests/x?act=redo'),
      findingOffer(key, 'dismiss', 'Not now'),
    ];
    render(
      <BrowserApiProvider apiUrl="https://api" accessToken="t">
        <ul>
          <Suggestion
            glyph="out_of_date"
            what="CR-5 is out of date"
            why="Since its base: CR-9 landed in Payments (3 files)."
            offered={<ItemOffers offers={offers} onDone={onDone} />}
          />
        </ul>
      </BrowserApiProvider>,
    );
    const [item] = screen.getAllByRole('listitem');
    if (item === undefined) throw new Error('no finding');
    const link = within(item).getByRole('link', { name: 'Redo the release plan' });
    expect(link.getAttribute('href')).toBe('/change-requests/x?act=redo');
    expect(within(item).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    await user.click(within(item).getByRole('button', { name: 'Not now' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api/api/next-actions/act');
    expect(JSON.parse(typeof init?.body === 'string' ? init.body : '{}')).toEqual({
      subject: offers[1]?.subject,
      kind: 'dismiss',
    });
  });

  it('marks its row on hover, and its words open the row’s card', async () => {
    const user = userEvent.setup();
    const onHover = vi.fn();
    const onOpen = vi.fn();
    const item = renderOne({ rowId: 'cr-5', onHover, onOpen });
    await user.hover(item);
    expect(onHover).toHaveBeenLastCalledWith('cr-5');
    await user.click(within(item).getByRole('button', { name: 'CR-5 is out of date' }));
    expect(onOpen).toHaveBeenCalledWith('cr-5');
    await user.unhover(item);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it('has no row to open for work that is not on the line', () => {
    const item = renderOne({ glyph: 'intake', what: 'Start intake on B-15', onOpen: vi.fn() });
    expect(within(item).queryByRole('button', { name: 'Start intake on B-15' })).toBeNull();
    expect(item.dataset['glyph']).toBe('intake');
  });
});
