// @vitest-environment jsdom
// A work item's change requests: each CR with its state or Waiting for you,
// what a draft waits for, Start once it waits for nothing, and Start anyway or
// Cancel for a draft whose earlier CR was cancelled — as the api's readiness
// says (stage 3, 6b); the repository named when
// they span several, "linked by hand" and Unlink from ⋯, the lines no CR
// covers, an Epic's plan by wave, "Link a change request", the empty line and
// a view that could not be read. Its intakes (chunk 4f): each a row above the
// plan and the CRs, amber while it waits for the person, opening it; what is
// left of a verdict half done on its row; Start intake, Start another intake
// or Continue intake.
// Phase 5 (_plans/functional-areas/functional-area-hierarchy.md, 5.6): a ready
// draft the Dispatcher's report holds says what started work it waits for,
// with Allow together, and Start only where a person may start it; a Start
// the api refused says so, warned with Start anyway, held with Allow together.

import type {
  ChangeRequestReadiness,
  ChangeRequestSummary,
  WorkItemChangeRequest,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  epicHighLevel,
  storedEpicPlan,
} from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';
import type { FindingMarkProps } from '@/dispatch/components/FindingMark';
import type { StartRefusal } from '@/dispatch/components/startRefusal';

import { ChangeRequestsSection, type IntakeRowView, waitsWords } from './ChangeRequestsSection';
import type { ComesAfterItem } from './ComesAfter';

afterEach(cleanup);

vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

const R1 = '00000000-0000-4000-8000-0000000000b1';
const R2 = '00000000-0000-4000-8000-0000000000b2';

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: R1,
    repositoryName: 'rogo-mvp',
    title: `Change ${String(n)}`,
    status: 'design',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: '2026-09-27T10:00:00.000Z' },
    unreadable: null,
    updatedAt: '2026-09-27T10:00:00.000Z',
    ...over,
  };
}

// What the api answers for a draft that waits on these, or that these ended.
const ref = (s: ChangeRequestSummary) => ({
  kind: 'change_request' as const,
  id: s.id,
  displayNumber: s.displayNumber,
});

function waitsOn(...on: ChangeRequestSummary[]): ChangeRequestReadiness {
  return { kind: 'waits', on: on.map((s) => ({ ...ref(s), status: s.status })) };
}

function endedBy(...by: ChangeRequestSummary[]): ChangeRequestReadiness {
  return {
    kind: 'ended',
    by: by.map((s) => ({
      ...ref(s),
      status: s.status === 'failed' ? ('failed' as const) : ('cancelled' as const),
      endedAt: s.updatedAt,
    })),
  };
}

function entry(
  s: ChangeRequestSummary,
  over: Partial<WorkItemChangeRequest> = {},
): WorkItemChangeRequest {
  return {
    changeRequestId: s.id,
    repositoryId: s.repositoryId,
    position: s.number,
    covers: [],
    after: [],
    source: { feature: 'cr-intake', id: '00000000-0000-4000-8000-00000000ffff' },
    createdAt: '2026-09-27T10:00:00.000Z',
    summary: s,
    readiness: { kind: 'ready', since: '2026-09-27T10:00:00.000Z' },
    ...over,
  };
}

function view(over: Partial<WorkItemChangeRequestsView> = {}): WorkItemChangeRequestsView {
  return {
    changeRequests: [],
    doneWhen: [],
    uncovered: [],
    plan: null,
    readyToClose: false,
    ...over,
  };
}

function intake(n: number, over: Partial<IntakeRowView> = {}): IntakeRowView {
  return {
    id: `intake-${String(n)}`,
    number: n,
    href: `/work-items/RQ-22/intake/${String(n)}`,
    words: 'Reading the code',
    waiting: false,
    settled: false,
    ...over,
  };
}

const rows = () =>
  within(screen.getByRole('region', { name: 'Change requests' })).getAllByRole('listitem');

function rowAt(index: number): HTMLElement {
  const row = rows().at(index);
  if (row === undefined) throw new Error(`No row ${String(index)}`);
  return row;
}

const follows = (x: Element, y: Element): boolean =>
  Boolean(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('ChangeRequestsSection', () => {
  it('shows each CR with its state, and Waiting for you where someone has to act', () => {
    const cr41 = summary(41, { status: 'implementation' });
    const cr43 = summary(43, { status: 'design_review', waitingForYou: true });
    render(<ChangeRequestsSection view={view({ changeRequests: [entry(cr41), entry(cr43)] })} />);
    const [first, second] = rows();
    if (first === undefined || second === undefined) throw new Error('two rows');
    expect(first.textContent).toContain('CR-41');
    expect(first.textContent).toContain('Implementation');
    expect(within(first).getByRole('img', { name: 'Implementation' })).toBeTruthy();
    expect(second.textContent).toContain('Waiting for you');
    expect(within(first).getByRole('link', { name: /CR-41/ }).getAttribute('href')).toBe(
      `/delivery?cr=${cr41.id}`,
    );
  });

  it('says what a draft waits for, and that one it comes after was cancelled', () => {
    const cr54 = summary(54, { status: 'implementation' });
    const cr55 = summary(55, { status: 'draft' });
    const cr60 = summary(60, { status: 'cancelled' });
    const cr61 = summary(61, { status: 'draft' });
    const cr62 = summary(62, { status: 'completed' });
    const cr63 = summary(63, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [
            entry(cr54),
            entry(cr55, { after: [cr54.id], readiness: waitsOn(cr54) }),
            entry(cr60),
            entry(cr61, { after: [cr60.id], readiness: endedBy(cr60) }),
            entry(cr62),
            entry(cr63, { after: [cr62.id] }),
          ],
        })}
      />,
    );
    const texts = rows().map((row) => row.textContent);
    expect(texts[1]).toContain('Waits on CR-54, implementation');
    expect(texts[3]).toContain('Ended:CR-60 was cancelled.');
    expect(texts[5]).toContain('Readyits turn has come.');
  });

  it('names the repository when the CRs span several', () => {
    const a = summary(41);
    const b = summary(12, { repositoryId: R2, repositoryName: 'rogo-admin' });
    render(<ChangeRequestsSection view={view({ changeRequests: [entry(a), entry(b)] })} />);
    expect(within(rowAt(1)).getByRole('link', { name: 'CR-12 rogo-admin Change 12' })).toBeTruthy();
    expect(within(rowAt(0)).getByRole('link', { name: 'CR-41 rogo-mvp Change 41' })).toBeTruthy();
  });

  it('says a link was made by hand, and unlinks it from ⋯; an intake link has no ⋯', async () => {
    const user = userEvent.setup();
    const onUnlink = vi.fn();
    const byHand = summary(51);
    const byIntake = summary(52);
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [
            entry(byIntake),
            entry(byHand, { source: { feature: 'manual', id: null } }),
          ],
        })}
        onUnlink={onUnlink}
      />,
    );
    expect(rows()[1]?.textContent).toContain('linked by hand');
    expect(rows()[0]?.textContent).not.toContain('linked by hand');
    expect(screen.queryByRole('button', { name: 'Actions for CR-52' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions for CR-51' }));
    await user.click(screen.getByRole('menuitem', { name: /Unlink/ }));
    expect(onUnlink).toHaveBeenCalledWith(byHand.id);
  });

  it('marks the "Done when" lines no change request covers', () => {
    const cr = summary(41);
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [entry(cr, { covers: [{ id: 'DW1', text: 'It works' }] })],
          uncovered: [{ id: 'DW2', text: 'It is fast' }],
        })}
      />,
    );
    const uncovered = rows()[1];
    expect(uncovered?.textContent).toContain('DW2');
    expect(uncovered?.textContent).toContain('It is fast');
    expect(uncovered?.textContent).toContain('not covered by a change request');
    expect(rows()[0]?.getAttribute('title')).toBe('Covers DW1');
  });

  it("shows an Epic's plan, one line per wave", () => {
    const a = summary(41);
    const b = summary(42, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [entry(a), entry(b, { after: [a.id] })],
          plan: {
            version: 2,
            plan: {
              waves: [
                { changeRequests: [a.id], why: 'The events first.' },
                { changeRequests: [b.id], why: 'Then the hashes.' },
              ],
            },
            source: { feature: 'cr-intake', id: null },
            createdAt: '2026-09-27T10:00:00.000Z',
          },
        })}
      />,
    );
    expect(screen.getByText('version 2')).toBeTruthy();
    expect(screen.getByText('Wave 1').parentElement?.textContent).toContain('CR-41');
    expect(screen.getByText('Wave 2').parentElement?.textContent).toContain('Then the hashes.');
  });

  it('offers Link a change request, and says when there is none yet', async () => {
    const user = userEvent.setup();
    const onLink = vi.fn();
    render(<ChangeRequestsSection view={view()} onLink={onLink} />);
    expect(screen.getByText('No change requests yet.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Link a change request' }));
    expect(onLink).toHaveBeenCalled();
  });

  it('shows an empty state of the caller’s while it has no CR and no intake', () => {
    render(<ChangeRequestsSection view={view()} empty={<p>Start intake instead</p>} />);
    expect(screen.getByText('Start intake instead')).toBeTruthy();
    expect(screen.queryByText('No change requests yet.')).toBeNull();
  });

  it('offers Start on a draft that waits for nothing, and none on one that waits', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const cr54 = summary(54, { status: 'implementation' });
    const cr55 = summary(55, { status: 'draft' });
    const cr56 = summary(56, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [
            entry(cr54),
            entry(cr55, { after: [cr54.id], readiness: waitsOn(cr54) }),
            entry(cr56),
          ],
        })}
        onStart={onStart}
        onCancel={vi.fn()}
      />,
    );
    const waits = rowAt(1);
    expect(waits.textContent).toContain('Waits on CR-54, implementation');
    expect(within(waits).queryByRole('button')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start CR-56' }));
    expect(onStart).toHaveBeenCalledWith(cr56.id);
  });

  it('says a draft’s earlier CR was cancelled, and offers Start anyway or Cancel', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const onCancel = vi.fn();
    const cr54 = summary(54, { status: 'cancelled' });
    const cr55 = summary(55, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [
            entry(cr54),
            entry(cr55, { after: [cr54.id], readiness: endedBy(cr54) }),
          ],
        })}
        onStart={onStart}
        onCancel={onCancel}
      />,
    );
    const draft = rowAt(1);
    expect(draft.textContent).toContain('CR-54 was cancelled');
    await user.click(within(draft).getByRole('button', { name: 'Start CR-55 anyway' }));
    expect(onStart).toHaveBeenCalledWith(cr55.id);
    await user.click(within(draft).getByRole('button', { name: 'Cancel CR-55' }));
    expect(onCancel).toHaveBeenCalledWith(cr55.id);
  });

  it('holds the draft buttons while an action is in flight', () => {
    const cr = summary(56, { status: 'draft' });
    render(
      <ChangeRequestsSection view={view({ changeRequests: [entry(cr)] })} onStart={vi.fn()} busy />,
    );
    const start = screen.getByRole<HTMLButtonElement>('button', { name: 'Start CR-56' });
    expect(start.disabled).toBe(true);
  });

  it('lists its intakes, then the plan, then the CRs; each intake opens its page', () => {
    const a = summary(51, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [entry(a)],
          plan: {
            version: 1,
            plan: { waves: [{ changeRequests: [a.id], why: 'One wave.' }] },
            source: { feature: 'cr-intake', id: null },
            createdAt: '2026-09-27T10:00:00.000Z',
          },
        })}
        intakes={[
          intake(1, { words: 'Approved Sep 27, created CR-51', settled: true }),
          intake(2, { words: '3 questions waiting for you', waiting: true }),
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'Change requests' });
    const first = within(region).getByRole('link', { name: /Intake 1/ });
    const second = within(region).getByRole('link', { name: /Intake 2/ });
    const plan = within(region).getByText('Wave 1');
    const cr = within(region).getByRole('link', { name: /^CR-51/ });
    expect(follows(first, second) && follows(second, plan) && follows(plan, cr)).toBe(true);
    expect(first.getAttribute('href')).toBe('/work-items/RQ-22/intake/1');
    expect(first.closest('li')?.textContent).toContain('Approved Sep 27, created CR-51');
    expect(first.closest('li')?.textContent).toContain('Read only');
  });

  it('marks an intake waiting for the person amber, and one at work in progress', () => {
    render(
      <ChangeRequestsSection
        view={view()}
        intakes={[
          intake(1, { words: 'Ready for your review', waiting: true }),
          intake(2, { words: 'Reading the code' }),
        ]}
      />,
    );
    const waiting = rowAt(0);
    const working = rowAt(1);
    expect(waiting.className).toContain('bg-warning/10');
    expect(waiting.textContent).toContain('Waiting for you');
    const words = within(waiting).getByText('Ready for your review');
    expect(words.className).toContain('text-warning');
    expect(working.className).not.toContain('bg-warning');
    expect(working.textContent).toContain('In progress');
    expect(screen.queryByText('No change requests yet.')).toBeNull();
  });

  it('offers what is left of a verdict half done on its intake’s row', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    const epic = vi.fn();
    render(
      <ChangeRequestsSection
        view={view()}
        intakes={[
          intake(1, {
            words: 'Recommends not doing this now',
            waiting: true,
            action: { label: 'Close intake', note: 'RQ-22 is canceled', onAction: close },
          }),
          intake(2, {
            words: 'Proposes making it an Epic',
            waiting: true,
            action: { label: 'Go on as an Epic', note: 'E-22 is an Epic now', onAction: epic },
          }),
        ]}
      />,
    );
    const one = rowAt(0);
    const two = rowAt(1);
    expect(one.textContent).toContain('RQ-22 is canceled');
    await user.click(within(one).getByRole('button', { name: 'Close intake' }));
    expect(close).toHaveBeenCalled();
    expect(two.textContent).toContain('E-22 is an Epic now');
    await user.click(within(two).getByRole('button', { name: 'Go on as an Epic' }));
    expect(epic).toHaveBeenCalled();
  });

  it('offers Start another intake with what it is told, or Continue intake while one is open', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const { rerender } = render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(summary(41))] })}
        intakeEntry={{
          kind: 'start',
          label: 'Start another intake',
          note: 'it is told about the change requests above',
          onStart,
        }}
      />,
    );
    const start = screen.getByRole('button', { name: /Start another intake/ });
    expect(start.textContent).toContain('it is told about the change requests above');
    await user.click(start);
    expect(onStart).toHaveBeenCalled();

    rerender(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(summary(41))] })}
        intakes={[intake(2, { words: 'Reading the code' })]}
        intakeEntry={{ kind: 'continue', href: '/work-items/E-22/intake/2' }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Continue intake' }).getAttribute('href')).toBe(
      '/work-items/E-22/intake/2',
    );
    expect(screen.queryByRole('button', { name: /Start/ })).toBeNull();
  });

  it('says when its intakes could not be read', () => {
    render(<ChangeRequestsSection view={view()} intakesUnread />);
    expect(screen.getByText(/Its intakes could not be read/)).toBeTruthy();
  });

  it('still shows its intakes when its change requests could not be read', () => {
    render(
      <ChangeRequestsSection
        view={null}
        intakes={[intake(1)]}
        intakeEntry={{ kind: 'continue', href: '/work-items/RQ-22/intake/1' }}
        onLink={vi.fn()}
      />,
    );
    expect(screen.getByRole('link', { name: /Intake 1/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Continue intake' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Link a change request' })).toBeNull();
  });

  it('says so when its change requests could not be read', () => {
    render(<ChangeRequestsSection view={null} onLink={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain('could not be read');
    expect(screen.queryByRole('button', { name: 'Link a change request' })).toBeNull();
  });
});

// Stage 4 (7a, 7c): what each row comes after, with the notes; the order dialog's ways in; the
// readiness line as the api said it, naming where an earlier one outside the work item is; the
// Dispatcher's marks; Rework plan on the plan's line.
describe('ChangeRequestsSection — the chain', () => {
  const B7 = {
    id: '00000000-0000-4000-8000-0000000000e7',
    kind: 'bug' as const,
    number: 7,
    displayNumber: 'B-7',
    title: 'Refund rounding',
    status: 'in_progress' as const,
  };

  function earlier(
    s: ChangeRequestSummary,
    note: string | null,
    elsewhere = false,
  ): ComesAfterItem {
    return {
      kind: 'change_request',
      id: s.id,
      displayNumber: s.displayNumber,
      title: s.title,
      note,
      source: 'manual',
      changeRequest: s,
      workItem: elsewhere ? B7 : null,
      elsewhere,
    };
  }

  it("shows what each comes after, with its note's first words; a draft's chips edit, Add adds", async () => {
    const user = userEvent.setup();
    const onOrder = vi.fn();
    const cr5 = summary(5, { status: 'completed' });
    const cr8 = summary(8, { status: 'draft' });
    const cr9 = summary(9, { waitingForYou: true, status: 'design_review' });
    const cr10 = summary(10, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [
            entry(cr5),
            entry(cr8, { after: [cr5.id, cr9.id], readiness: waitsOn(cr9) }),
            entry(cr10),
          ],
        })}
        comesAfter={
          new Map([
            [cr5.id, []],
            [cr8.id, [earlier(cr5, null), earlier(cr9, 'Read what CR-9 changed and adapt', true)]],
            [cr10.id, []],
          ])
        }
        onOrder={onOrder}
        onStart={vi.fn()}
      />,
    );
    const draft = rowAt(1);
    expect(draft.textContent).toContain('Comes after');
    const chip = within(draft).getByRole('button', { name: /CR-9/ });
    expect(chip.textContent).toContain('B-7');
    expect(chip.textContent).toContain('Read what CR-9 changed and adapt');
    // CR-9 is outside the work item: its order names it, and that someone has to act on it.
    expect(draft.textContent).toContain('Waits on CR-9, waiting for you');
    await user.click(chip);
    expect(onOrder).toHaveBeenCalledWith(cr8.id, cr9.id);
    await user.click(within(draft).getByRole('button', { name: 'Add what CR-8 comes after' }));
    expect(onOrder).toHaveBeenCalledWith(cr8.id, null);
    // A draft with nothing before it says so and offers Add; one that started and comes after
    // nothing has no such line.
    expect(rowAt(2).textContent).toContain('Comes afternothing');
    expect(rowAt(0).textContent).not.toContain('Comes after');
  });

  it("only shows a started one's chips: its order is history", () => {
    const cr5 = summary(5, { status: 'completed' });
    const cr6 = summary(6, { status: 'implementation' });
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr5), entry(cr6, { after: [cr5.id] })] })}
        comesAfter={new Map([[cr6.id, [earlier(cr5, 'Use its new table')]]])}
        onOrder={vi.fn()}
      />,
    );
    const started = rowAt(1);
    expect(started.textContent).toContain('Use its new table');
    expect(within(started).queryByRole('button', { name: /CR-5/ })).toBeNull();
    expect(within(started).queryByRole('button', { name: /Add what/ })).toBeNull();
  });

  it('leaves the Comes after line out while the order is unread', () => {
    const cr8 = summary(8, { status: 'draft' });
    render(
      <ChangeRequestsSection view={view({ changeRequests: [entry(cr8)] })} onOrder={vi.fn()} />,
    );
    expect(rowAt(0).textContent).not.toContain('Comes after');
    expect(rowAt(0).textContent).toContain('Readyits turn has come.');
  });

  it("carries the Dispatcher's marks beside a row's state", () => {
    const cr8 = summary(8, { status: 'draft' });
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr8)] })}
        marks={
          new Map([
            [
              cr8.id,
              [{ kind: 'overlap' as const, why: 'With CR-15 in Accounts: both changed it.' }],
            ],
          ])
        }
      />,
    );
    expect(
      within(rowAt(0)).getByRole('button', {
        name: 'Overlaps: With CR-15 in Accounts: both changed it.',
      }),
    ).toBeTruthy();
  });

  it("puts the caller's plan action on an Epic's plan line", () => {
    const a = summary(41);
    render(
      <ChangeRequestsSection
        view={view({
          changeRequests: [entry(a)],
          plan: {
            version: 1,
            plan: { waves: [{ changeRequests: [a.id], why: 'One wave.' }] },
            source: { feature: 'cr-intake', id: null },
            createdAt: '2026-09-27T10:00:00.000Z',
          },
        })}
        planAction={<span>Rework plan</span>}
      />,
    );
    expect(screen.getByText('version 1').parentElement?.textContent).toContain('Rework plan');
  });
});

describe('waitsWords', () => {
  it('names a change request by its summary, so it can name its repository', () => {
    const running = summary(1);
    const byId = new Map([[running.id, running]]);
    expect(waitsWords([{ ...ref(running), status: 'design' }], byId, true)).toEqual({
      head: `Waits on ${running.repositoryName} ${running.displayNumber}`,
      detail: ', design',
    });
  });

  it('says a work item it waits on has no change request yet (stage 4, 7a)', () => {
    expect(
      waitsWords(
        [{ kind: 'work_item', id: summary(9).id, displayNumber: 'B-7', status: 'todo' }],
        new Map(),
        false,
      ),
    ).toEqual({ head: 'Waits on B-7', detail: ': B-7 has no change request yet.' });
  });
});

describe('ChangeRequestsSection — overlapping work waits', () => {
  const cr41 = summary(41, { status: 'implementation' });
  const cr55 = summary(55, { status: 'draft' });
  const waits = [
    { changeRequestId: cr41.id, displayNumber: 'CR-41', functionalAreas: ['Payments'] },
  ];

  function heldMark(startable: boolean): FindingMarkProps {
    return {
      kind: 'held',
      why: 'waits for CR-41 (Payments), started work it overlaps.',
      held: {
        reason: 'overlap',
        waitsFor: waits,
        startable,
        allow: [{ earlierChangeRequestId: cr41.id, laterChangeRequestId: cr55.id }],
      },
    };
  }

  it('says a held draft waits for started work, with Allow together and, switched off, Start', async () => {
    const user = userEvent.setup();
    const onAllow = vi.fn();
    const onStart = vi.fn();
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr55)] })}
        marks={new Map([[cr55.id, [heldMark(true)]]])}
        onStart={onStart}
        onAllow={onAllow}
      />,
    );
    const line = rowAt(0).querySelector<HTMLElement>('[data-slot="readiness"]');
    if (line === null) throw new Error('a readiness line');
    expect(line.dataset['held']).toBe('true');
    expect(line.textContent).toContain(
      'Held: waits for CR-41 (Payments), started work it overlaps.',
    );
    expect(within(line).getByRole('link', { name: 'CR-41' }).getAttribute('href')).toBe(
      `/delivery?cr=${cr41.id}`,
    );
    expect(within(line).queryByText('Ready')).toBeNull();
    await user.click(within(line).getByRole('button', { name: 'Allow CR-55 together' }));
    expect(onAllow).toHaveBeenCalledWith(cr55.id, waits);
    await user.click(within(line).getByRole('button', { name: 'Start CR-55' }));
    expect(onStart).toHaveBeenCalledWith(cr55.id);
  });

  it('offers no Start on a held draft the Dispatcher would refuse', () => {
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr55)] })}
        marks={new Map([[cr55.id, [heldMark(false)]]])}
        onStart={vi.fn()}
        onAllow={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Start CR-55' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow CR-55 together' })).toBeTruthy();
  });

  function refused(held: boolean): StartRefusal {
    return {
      held,
      reason: 'overlap',
      message: 'CR-55 overlaps started work',
      waitsFor: [
        { changeRequestId: cr41.id, displayNumber: 'CR-41', functionalAreas: ['payments'] },
      ],
    };
  }

  it('says a warned Start, and Start anyway starts it past the warning', async () => {
    const user = userEvent.setup();
    const onStartAnyway = vi.fn();
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr55)] })}
        onStart={vi.fn()}
        onStartAnyway={onStartAnyway}
        onAllow={vi.fn()}
        refused={{ changeRequestId: cr55.id, refusal: refused(false) }}
        areaName={(_repositoryId, id) => (id === 'payments' ? 'Payments' : id)}
      />,
    );
    const note = screen.getByRole('status');
    expect(note.textContent).toMatch(
      /^Overlaps started work: CR-41 \(Payments\)\. Start it anyway, or let it wait until that work lands\./,
    );
    expect(screen.queryByRole('button', { name: 'Start CR-55' })).toBeNull();
    expect(screen.queryByRole('button', { name: /together/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start CR-55 anyway' }));
    expect(onStartAnyway).toHaveBeenCalledWith(cr55.id);
  });

  it('says a held Start, and Allow together lets it run beside what it waits for', async () => {
    const user = userEvent.setup();
    const onAllow = vi.fn();
    render(
      <ChangeRequestsSection
        view={view({ changeRequests: [entry(cr55)] })}
        onStart={vi.fn()}
        onStartAnyway={vi.fn()}
        onAllow={onAllow}
        refused={{ changeRequestId: cr55.id, refusal: refused(true) }}
      />,
    );
    expect(screen.getByRole('status').textContent).toMatch(
      /^Not started: it waits for CR-41 \(payments\), started work it overlaps\./,
    );
    expect(screen.queryByRole('button', { name: /anyway/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Allow CR-55 together' }));
    expect(onAllow).toHaveBeenCalledWith(cr55.id, refused(true).waitsFor);
  });
});

// A section whose view holds a stored plan: its two change requests are the plan's waves.
function planned(
  plan: Record<string, unknown> & { waves: { changeRequests: string[]; why: string }[] },
) {
  const a = summary(61, { id: String(storedEpicPlan.waves[0]?.changeRequests[0]) });
  const b = summary(62, {
    id: String(storedEpicPlan.waves[1]?.changeRequests[0]),
    status: 'draft',
  });
  return view({
    changeRequests: [entry(a), entry(b, { after: [a.id] })],
    plan: {
      version: 3,
      plan,
      source: { feature: 'cr-intake', id: null },
      createdAt: '2026-09-27T10:00:00.000Z',
    },
  });
}

// high-level-design 8.2: the stored plan's high-level design, one click from the plan line.
describe('ChangeRequestsSection — the plan’s high-level design', () => {
  it('opens it beside the plan action, its waves named by the section’s change requests', () => {
    render(
      <ChangeRequestsSection
        view={planned(storedEpicPlan)}
        planAction={<span>Rework plan</span>}
        areaName={(_repositoryId, id) => (id === 'getting-paid' ? 'Getting paid' : id)}
      />,
    );
    const line = screen.getByText('version 3').parentElement;
    if (line === null) throw new Error('no plan line');
    const open = within(line).getByRole('button', { name: 'High-level design' });
    expect(within(line).getByText('Rework plan')).toBeTruthy();
    fireEvent.click(open);
    const article = screen.getByRole('article', { name: 'High-level design' });
    expect(within(article).getByText(epicHighLevel.headline)).toBeTruthy();
    // Stored waves hold change request ids: each named by its number and title; an id the
    // section does not hold is left out.
    const members = within(article).getByRole('list', { name: 'Wave members' });
    expect(
      within(members)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['CR-61: Change 61', 'CR-62: Change 62']);
    expect(within(article).getByText('K1 Pay page in Getting paid')).toBeTruthy();
    expect(screen.getByText('The plan’s high-level design, version 3')).toBeTruthy();
  });

  it('has no button for a plan stored without one', () => {
    render(<ChangeRequestsSection view={planned({ ...storedEpicPlan, highLevel: undefined })} />);
    expect(screen.getByText('version 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'High-level design' })).toBeNull();
  });
});
