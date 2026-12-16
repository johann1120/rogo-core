// @vitest-environment jsdom

// `renderItem`: a host puts its own rendering of an item in the item's place
// in the thread (a question batch as a QuestionSet), and anything it returns
// undefined for keeps the thread's own row.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TimelineItem } from './projection';
import { entriesOf, Thread } from './Thread';

afterEach(cleanup);

const ITEMS: readonly TimelineItem[] = [
  {
    kind: 'agent.text',
    id: 'i1',
    seq: 1,
    turnId: 't1',
    ts: '2026-09-28T10:00:00.000Z',
    refId: 'm1',
    text: 'Two things.',
    streaming: false,
  },
  {
    kind: 'questions',
    id: 'i2',
    seq: 2,
    turnId: 't1',
    ts: '2026-09-28T10:00:01.000Z',
    refId: 'call-1',
    questions: [{ id: 'q1', question: 'Which licence?' }],
    status: 'asked',
    answered: [],
  },
];

describe('Thread — renderItem', () => {
  it("renders the host's element in the item's place, and its own rows otherwise", () => {
    render(
      <Thread
        items={ITEMS}
        roleName="analyst"
        verbose={false}
        emptyMessage="Nothing yet"
        renderItem={(item) =>
          item.kind === 'questions' ? <div data-testid="hosted">{item.refId}</div> : undefined
        }
      />,
    );
    const rows = screen.getByTestId('session-thread').children;
    expect(rows[0]?.querySelector('[data-testid="agent-message"]')).not.toBeNull();
    expect(rows[1]?.querySelector('[data-testid="hosted"]')?.textContent).toBe('call-1');
    expect(screen.queryByTestId('questions-row')).toBeNull();
  });

  it('without it, every item is the thread’s own row', () => {
    render(<Thread items={ITEMS} roleName="analyst" verbose={false} emptyMessage="Nothing yet" />);
    expect(screen.getByTestId('questions-row')).toBeTruthy();
  });
});

// `placed`: a host's rows that are not in the log sit at their time; `waiting`: the first row that
// waits on the person is pinned at the foot while it is out of view.
describe('Thread — placed rows', () => {
  it('puts each after the last item up to its time, before them all when earlier', () => {
    const entries = entriesOf(ITEMS, [
      { id: 'late', ts: '2026-09-28T10:00:05.000Z', node: null },
      { id: 'between', ts: '2026-09-28T10:00:00.500Z', node: null },
      { id: 'first', ts: '2026-09-28T09:00:00.000Z', node: null },
    ]);
    expect(entries.map((e) => (e.kind === 'item' ? e.item.id : e.row.id))).toEqual([
      'first',
      'i1',
      'between',
      'i2',
      'late',
    ]);
  });

  it('renders a placed row inside the thread, the one scroller', () => {
    render(
      <Thread
        items={ITEMS}
        roleName="analyst"
        verbose={false}
        emptyMessage="Nothing yet"
        placed={[{ id: 'ask-1', ts: '2026-09-28T10:00:05.000Z', node: <p>The run asks</p> }]}
      />,
    );
    const rows = screen.getByTestId('session-thread').children;
    expect(rows[2]?.matches('[data-item-id="ask-1"]')).toBe(true);
    expect(rows[2]?.textContent).toBe('The run asks');
  });
});

describe('Thread — waiting', () => {
  let visible = true;
  beforeEach(() => {
    visible = true;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe(): void {
          this.callback(
            [{ isIntersecting: visible } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        }
        disconnect(): void {
          // Nothing is held.
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const waitingThread = () => (
    <Thread
      items={ITEMS}
      roleName="analyst"
      verbose={false}
      emptyMessage="Nothing yet"
      waiting={[{ id: 'i2', label: 'Which licence?' }]}
    />
  );

  it('pins the waiting row at the foot while it is out of view', () => {
    visible = false;
    render(waitingThread());
    expect(screen.getByTestId('thread-waiting').textContent).toContain('Which licence?');
    expect(screen.getByTestId('thread-waiting-answer')).toBeTruthy();
  });

  it('pins nothing while the row is in view', () => {
    render(waitingThread());
    expect(screen.queryByTestId('thread-waiting')).toBeNull();
  });
});
