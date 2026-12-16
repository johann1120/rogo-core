// @vitest-environment jsdom
// The Dispatcher's section of the column: its header with Acts on its own, Off / On (a change
// calls the switch, and says when it did not go through); the day's count and what the switch
// means; Next in order, Out of date with what was judged unaffected folded, Overlaps (two started
// ones offer only Not now), each with its offers — its only buttons, sent through the act route
// (_plans/next-actions.md 8.1); the log; what the filters hide, with Show all; empty lists that
// say so; and a report not read yet, or that could not be read.
// Phase 5 (_plans/functional-areas/functional-area-hierarchy.md, 1.10, 5.4, 5.6): a held draft
// says what it waits for, each a link, with Start (switched off) and Allow together; an overlap to
// pause offers the pause of the later-started one and Allow together; "Running together" lists the
// live permissions with Revoke; the log says what the Dispatcher paused and resumed.

import type { DispatchWorkRef, NextItem } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DRAFT_52,
  dispatchReport,
  emptyReport,
  heldNextItem,
  heldReport,
  permissionRows,
  REFS,
} from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import {
  CR,
  CUSTOMER,
  minutesAgo,
  NOW,
  uid,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { DispatcherSection, type DispatcherSectionProps } from './DispatcherSection';
import { BARE_LOOKUPS } from './dispatchWords';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The act route, answering every act done.
function actRoute() {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(Response.json({ data: { status: 'done', says: 'Sent.', output: null } })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

let sent: ReturnType<typeof actRoute> = actRoute();

// What was sent through the act route: each act's finding and kind.
function acts(): { id: string; kind: string }[] {
  return sent.mock.calls
    .filter(([url]) => url.endsWith('/api/next-actions/act'))
    .map(
      ([, init]) =>
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          subject: { id: string };
          kind: string;
        },
    )
    .map((body) => ({ id: body.subject.id, kind: body.kind }));
}

function renderSection(over: Partial<DispatcherSectionProps> = {}) {
  sent = actRoute();
  const props: DispatcherSectionProps = {
    report: dispatchReport(),
    error: null,
    lookups: BARE_LOOKUPS,
    nowMs: NOW,
    onActed: vi.fn(),
    onSwitch: vi.fn(() => Promise.resolve()),
    ...over,
  };
  render(
    <BrowserApiProvider apiUrl="https://api" accessToken="t">
      <DispatcherSection {...props} />
    </BrowserApiProvider>,
  );
  return props;
}

const finding = (key: string): string => `${CUSTOMER}:${key}`;

function list(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

// The findings of a list (not the list items of their offers).
function findings(region: HTMLElement): HTMLElement[] {
  return within(region)
    .queryAllByRole('listitem')
    .filter((item) => item.dataset['slot'] === 'dispatch-suggestion');
}

function whats(region: HTMLElement): string[] {
  return within(region)
    .queryAllByRole('listitem')
    .filter((item) => item.dataset['slot'] === 'dispatch-suggestion' && !('folded' in item.dataset))
    .map((item) => item.querySelector('[data-what]')?.textContent ?? '');
}

describe('DispatcherSection — the report', () => {
  it('shows its header, the day, and each list in its order', () => {
    renderSection();
    const section = screen.getByRole('region', { name: 'Dispatcher' });
    expect(within(section).getByRole('radiogroup', { name: 'Acts on its own' })).toBeTruthy();
    expect(within(section).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      within(section).getByText(
        /2 of 50 judged today\. Off: it reports; drafts whose turn has come wait in Your turn\./,
      ),
    ).toBeTruthy();
    expect(whats(list('Next'))).toEqual(['Start CR-52', 'Start intake on B-30']);
    expect(whats(list('Out of date'))).toEqual(['CR-41 is out of date', 'CR-42 is out of date']);
    expect(whats(list('Overlaps'))).toEqual(['CR-41 and CR-43 overlap', 'CR-48 and CR-52 overlap']);
    expect(within(list('Done by the Dispatcher')).getAllByRole('listitem')).toHaveLength(4);
  });

  it('gives each finding its why, its judgement and its button', () => {
    renderSection();
    const [ready, intake] = findings(list('Next'));
    if (ready === undefined || intake === undefined) throw new Error('two next items');
    expect(within(ready).getByText('40 min')).toBeTruthy();
    expect(within(ready).getByRole('button', { name: 'Start' })).toBeTruthy();
    // Next is never dismissed.
    expect(within(ready).queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(within(intake).getByRole('link', { name: 'Start intake' }).getAttribute('href')).toBe(
      '/work-items?item=B-30&act=intake',
    );

    const [cr41, cr42] = findings(list('Out of date'));
    if (cr41 === undefined || cr42 === undefined) throw new Error('two out of date');
    expect(within(cr41).getByText('2 h 5 min')).toBeTruthy();
    expect(within(cr41).getByText('Affects')).toBeTruthy();
    expect(within(cr41).getByRole('link', { name: 'Redo the release plan' })).toBeTruthy();
    expect(within(cr41).getByRole('button', { name: 'Not now' })).toBeTruthy();
    expect(within(cr42).getByText('Not judged yet:')).toBeTruthy();
    expect(within(cr42).getByRole('link', { name: 'Edit the brief' })).toBeTruthy();
  });

  it('folds what a model judged unaffected', async () => {
    const user = userEvent.setup();
    renderSection();
    const fold = screen.getByText('Judged unaffected');
    expect(fold.closest('details')?.open).toBe(false);
    await user.click(fold);
    expect(fold.closest('details')?.open).toBe(true);
    const folded = document.querySelector('[data-folded]');
    expect(folded?.textContent).toContain('CR-44 is out of date');
    expect(folded?.textContent).toContain('Unaffected');
  });

  it('offers only Not now on an overlap of two started change requests, and orders the rest', () => {
    renderSection();
    const [started, declared] = findings(list('Overlaps'));
    if (started === undefined || declared === undefined) throw new Error('two overlaps');
    expect(
      within(started)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Not now']);
    expect(within(started).queryByRole('link')).toBeNull();
    expect(within(started).getByText(/Both have started/)).toBeTruthy();
    expect(within(declared).getByRole('link', { name: 'Order them' }).getAttribute('href')).toBe(
      `/work-items?item=B-17&act=order&cr=${DRAFT_52}&after=${CR[48]}`,
    );
    expect(within(declared).getByText('declared or targeted only')).toBeTruthy();
  });

  it('starts, and dismisses, through the act route, then asks the caller to read again', async () => {
    const user = userEvent.setup();
    const props = renderSection();
    await user.click(within(list('Next')).getByRole('button', { name: 'Start' }));
    await waitFor(() => {
      expect(props.onActed).toHaveBeenCalledTimes(1);
    });
    const [cr41] = findings(list('Out of date'));
    if (cr41 === undefined) throw new Error('an item');
    await user.click(within(cr41).getByRole('button', { name: 'Not now' }));
    await waitFor(() => {
      expect(props.onActed).toHaveBeenCalledTimes(2);
    });
    expect(acts()).toEqual([
      { id: finding(`next:${DRAFT_52}`), kind: 'start' },
      { id: finding('landed:cr41:c3'), kind: 'dismiss' },
    ]);
  });

  it('marks and opens the row a finding is on, when it has one', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onHover = vi.fn();
    renderSection({ hasRow: (id) => id === CR[41], onOpen, onHover, hotId: CR[41] });
    const [cr41, cr42] = findings(list('Out of date'));
    if (cr41 === undefined || cr42 === undefined) throw new Error('two out of date');
    expect(cr41.dataset['hot']).toBe('true');
    await user.click(within(cr41).getByRole('button', { name: 'CR-41 is out of date' }));
    expect(onOpen).toHaveBeenCalledWith(CR[41]);
    expect(within(cr42).queryByRole('button', { name: 'CR-42 is out of date' })).toBeNull();
  });
});

describe('DispatcherSection — the switch', () => {
  it('switches on, and says what it now does', async () => {
    const user = userEvent.setup();
    const props = renderSection();
    await user.click(screen.getByRole('radio', { name: 'On' }));
    expect(props.onSwitch).toHaveBeenCalledWith(true);
    cleanup();
    renderSection({ report: dispatchReport({ acts: true }) });
    expect(
      screen.getByText(/It starts a draft whose turn has come, and nothing else\./),
    ).toBeTruthy();
  });

  it('says when the switch did not change', async () => {
    const user = userEvent.setup();
    renderSection({ onSwitch: vi.fn(() => Promise.reject(new Error('Forbidden'))) });
    await user.click(screen.getByRole('radio', { name: 'On' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The switch did not change: Forbidden. Try again.',
    );
  });
});

function only41(refs: readonly DispatchWorkRef[]): boolean {
  return refs.some((ref) => ref.id === CR[41]);
}

describe('DispatcherSection — the filters, and nothing to show', () => {
  it('narrows every list, and says how many findings the filters hide', async () => {
    const user = userEvent.setup();
    const onShowAll = vi.fn();
    renderSection({ visible: only41, onShowAll });
    expect(screen.queryByRole('region', { name: 'Next' })).toBeNull();
    expect(whats(list('Out of date'))).toEqual(['CR-41 is out of date']);
    expect(whats(list('Overlaps'))).toEqual(['CR-41 and CR-43 overlap']);
    expect(screen.queryByText('Judged unaffected')).toBeNull();
    // 2 next, CR-42 and CR-44, the other overlap.
    expect(screen.getByText(/5 more findings outside these filters\./)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(onShowAll).toHaveBeenCalled();
  });

  it('shows no list with nothing in it, and keeps the switch', () => {
    renderSection({ report: emptyReport() });
    for (const name of ['Next', 'Out of date', 'Overlaps', 'Done by the Dispatcher']) {
      expect(screen.queryByRole('region', { name })).toBeNull();
    }
    expect(screen.getByRole('radiogroup', { name: 'Acts on its own' })).toBeTruthy();
    expect(screen.queryByText(/outside these filters/)).toBeNull();
  });

  it('says the report is being read, and when it could not be', async () => {
    const user = userEvent.setup();
    renderSection({ report: null });
    expect(screen.getByText('Reading what the Dispatcher found…')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'On' })).toHaveProperty('disabled', true);
    cleanup();
    const onRetry = vi.fn();
    renderSection({ report: null, error: 'Request failed (502)', onRetry });
    expect(screen.getByRole('alert').textContent).toBe(
      'The Dispatcher’s report could not be read: Request failed (502). It is read again on the next change.',
    );
    await user.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('DispatcherSection — an out-of-date draft starts fresh (5.5)', () => {
  it('offers Start, and the advice beside it', async () => {
    const user = userEvent.setup();
    const [landed] = dispatchReport().outOfDate;
    if (landed?.kind !== 'landed') throw new Error('fixture');
    renderSection({
      report: dispatchReport({
        next: [
          {
            kind: 'ready_out_of_date',
            changeRequest: { ...landed.changeRequest, id: DRAFT_52, displayNumber: 'CR-52' },
            since: new Date(NOW).toISOString(),
            held: null,
            judgement: landed.judgement,
            proposes: { kind: 'start', changeRequestId: DRAFT_52, workItemId: null },
            advice: { kind: 'edit_brief', changeRequestId: DRAFT_52 },
          },
        ],
      }),
    });
    const [stale] = findings(list('Next'));
    if (stale === undefined) throw new Error('a next item');
    expect(
      within(stale).getByText(
        'Out of date, and judged affected. It starts fresh on the new code. Editing its brief first is optional.',
      ),
    ).toBeTruthy();
    expect(within(stale).getByRole('link', { name: 'Edit the brief' }).getAttribute('href')).toBe(
      `/change-requests/${DRAFT_52}?act=edit`,
    );
    await user.click(within(stale).getByRole('button', { name: 'Start' }));
    await waitFor(() => {
      expect(acts()).toEqual([{ id: finding(`next:${DRAFT_52}`), kind: 'start' }]);
    });
  });
});

describe('DispatcherSection — overlapping work waits', () => {
  it('offers the pause of the later-started one and Allow together on an overlap to pause', async () => {
    const user = userEvent.setup();
    const props = renderSection({ report: heldReport() });
    const [pair, declared] = findings(list('Overlaps'));
    if (pair === undefined || declared === undefined) throw new Error('two overlaps');
    expect(
      within(pair)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Pause CR-43 until CR-41 lands', 'Allow together', 'Not now']);
    await user.click(within(pair).getByRole('button', { name: 'Pause CR-43 until CR-41 lands' }));
    await waitFor(() => {
      expect(props.onActed).toHaveBeenCalledTimes(1);
    });
    await user.click(within(pair).getByRole('button', { name: 'Allow together' }));
    await waitFor(() => {
      expect(props.onActed).toHaveBeenCalledTimes(2);
    });
    const key = heldReport().overlaps[0]?.key ?? '';
    expect(acts()).toEqual([
      { id: finding(key), kind: 'pause' },
      { id: finding(key), kind: 'allow_together' },
    ]);
    // A held draft's overlap: the order, and Allow together.
    expect(within(declared).getByRole('link', { name: 'Order them' })).toBeTruthy();
    expect(within(declared).getByRole('button', { name: 'Allow together' })).toBeTruthy();
  });

  it('offers a held draft its Start and Allow together beside what it waits for', () => {
    renderSection({ report: heldReport() });
    const [held] = findings(list('Next'));
    if (held === undefined) throw new Error('a next item');
    expect(
      within(held)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Start', 'Allow together']);
  });

  it('lists what runs together, and revokes one, saying when it did not go through', async () => {
    const user = userEvent.setup();
    const onRevoke = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('Not found'))
      .mockResolvedValueOnce();
    renderSection({
      report: heldReport(),
      // CR-44 is in no finding: its number comes from the caller.
      lookups: { ...BARE_LOOKUPS, changeRequestNumber: (id) => (id === CR[44] ? 'CR-44' : null) },
      permissions: permissionRows(),
      onRevoke,
    });
    const together = list('Running together');
    expect(within(together).getByText('CR-44 runs beside CR-41')).toBeTruthy();
    expect(within(together).getByText('Allowed by jana@ledgerly 30 min ago')).toBeTruthy();
    const revoke = within(together).getByRole('button', {
      name: 'Revoke: CR-44 runs beside CR-41',
    });
    await user.click(revoke);
    expect((await within(together).findByRole('alert')).textContent).toBe(
      'Revoke did not go through: Not found. Try again.',
    );
    await user.click(revoke);
    expect(onRevoke).toHaveBeenLastCalledWith(permissionRows()[0]?.id);
    expect(within(together).queryByRole('alert')).toBeNull();
  });

  it('shows no Running together with none, and no Revoke where it cannot', () => {
    renderSection({ report: heldReport(), permissions: [] });
    expect(screen.queryByRole('region', { name: 'Running together' })).toBeNull();
    cleanup();
    renderSection({ report: heldReport(), permissions: permissionRows() });
    expect(within(list('Running together')).queryByRole('button')).toBeNull();
  });

  // A PR closed unmerged: its completed change request holds what waits for it until a person
  // releases it (POST /api/dispatch/released).
  it('offers Release (won’t merge) for a blocker that completed with its merge waited for', async () => {
    const user = userEvent.setup();
    const [wait] = (heldNextItem() as Extract<ReturnType<typeof heldNextItem>, { kind: 'ready' }>)
      .waitsFor;
    if (wait === undefined) throw new Error('fixture');
    const completed = heldReport({
      next: [heldNextItem({ waitsFor: [{ ...wait, ref: { ...REFS[48], state: 'done' } }] })],
    });
    const onRelease = vi.fn(() => Promise.reject(new Error('the api did not answer')));
    renderSection({ report: completed, onRelease });
    const next = list('Next');
    await user.click(within(next).getByRole('button', { name: 'Release CR-48 (won’t merge)' }));
    expect(onRelease).toHaveBeenCalledWith(CR[48]);
    expect((await within(next).findByRole('alert')).textContent).toBe(
      'CR-48 was not released: the api did not answer. Try again.',
    );

    // A blocker still running offers none; nor does a section that cannot release.
    cleanup();
    renderSection({ report: heldReport(), onRelease });
    expect(within(list('Next')).queryByRole('button', { name: /^Release/ })).toBeNull();
    cleanup();
    renderSection({ report: completed });
    expect(within(list('Next')).queryByRole('button', { name: /^Release/ })).toBeNull();
  });

  it('logs what the Dispatcher paused and resumed', () => {
    const cr43 = { id: CR[43], displayNumber: 'CR-43' };
    renderSection({
      report: heldReport({
        acted: [
          {
            id: uid(811),
            kind: 'resume',
            changeRequest: cr43,
            outcome: 'done',
            reason: null,
            by: 'system:dispatcher',
            at: minutesAgo(2),
          },
          {
            id: uid(812),
            kind: 'pause',
            changeRequest: cr43,
            outcome: 'done',
            reason: null,
            by: 'system:dispatcher',
            at: minutesAgo(30),
          },
        ],
      }),
    });
    const log = list('Done by the Dispatcher');
    expect(within(log).getByText('Resumed CR-43')).toBeTruthy();
    expect(within(log).getByText('Paused CR-43')).toBeTruthy();
    expect(
      within(log).getByText('It came to overlap earlier work; it resumes once that work lands.'),
    ).toBeTruthy();
  });
});

// A change request waiting at its stop point, as the report lists it.
function waitingItem(over: Partial<Extract<NextItem, { kind: 'ready_to_build' }>> = {}): NextItem {
  return {
    kind: 'ready_to_build',
    changeRequest: { ...REFS[41], station: 'design', started: true },
    since: minutesAgo(30),
    held: 'implementation_cap',
    waitsFor: [],
    judgement: null,
    proposes: { kind: 'release', changeRequestId: CR[41] },
    redo: null,
    stopExplanation: {
      source: { kind: 'unknown' },
      arrivedAt: minutesAgo(30),
      automation: 'on',
      release: 'pending_checks',
      personReleaseOffered: true,
      explanation: 'Its repository is at its implementation limit.',
      next: 'Use Release into implementation on its page.',
    },
    ...over,
  };
}

// _plans/mvp-rework/10-cr-orchestration.md, "Report and web": what waits at its stop point is its
// own tier, "Ready to build", longest waiting first: why the Dispatcher has not released it, Release
// for a person, the design's redo beside it when what landed made it out of date; the log says what
// the Dispatcher released and whose design it redid.
describe('DispatcherSection — ready to build', () => {
  it('lists it under Ready to build, with why it waits and Release, sent through the act route', async () => {
    renderSection({ report: emptyReport({ next: [waitingItem()] }) });
    const tier = list('Ready to build');
    expect(whats(tier)).toEqual(['Release CR-41 into implementation']);
    expect(within(tier).getByText('Its repository is at its implementation limit.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Next' })).toBeNull();
    await userEvent.click(within(tier).getByRole('button', { name: 'Release' }));
    await waitFor(() => {
      expect(acts()).toEqual([{ id: finding(`next:${CR[41]}`), kind: 'release' }]);
    });
  });

  it('offers the design’s redo beside Release when what landed made it out of date', () => {
    renderSection({
      report: emptyReport({
        next: [
          waitingItem({
            held: 'design_redo',
            stopExplanation: {
              source: { kind: 'unknown' },
              arrivedAt: minutesAgo(30),
              automation: 'on',
              release: 'pending_checks',
              personReleaseOffered: true,
              explanation: 'Its design must be redone before release.',
              next: 'Read the current offered actions before acting.',
            },
            redo: {
              kind: 'redo',
              changeRequestId: CR[41],
              step: 'detailed_design',
              from: 'c3',
              note: null,
            },
          }),
        ],
      }),
    });
    const tier = list('Ready to build');
    expect(within(tier).getByText('Its design must be redone before release.')).toBeTruthy();
    expect(within(tier).getByRole('link', { name: 'Redo the detailed design' })).toBeTruthy();
  });

  it('says in the log what the Dispatcher released and whose design it redid', () => {
    renderSection({
      report: emptyReport({
        acted: [
          {
            id: uid(901),
            kind: 'release',
            changeRequest: { id: CR[41], displayNumber: 'CR-41' },
            outcome: 'done',
            reason: null,
            by: 'system:dispatcher',
            at: minutesAgo(2),
          },
          {
            id: uid(902),
            kind: 'redo',
            changeRequest: { id: CR[41], displayNumber: 'CR-41' },
            outcome: 'done',
            reason: 'redo:detailed_design:c3: what landed affects it',
            by: 'system:dispatcher',
            at: minutesAgo(1),
          },
        ],
      }),
    });
    expect(screen.getByText('Released CR-41')).toBeTruthy();
    expect(screen.getByText('Redid CR-41’s design')).toBeTruthy();
  });
});
