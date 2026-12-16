// @vitest-environment jsdom

// The work item marks: each kind, status and severity has its own shape, named
// for assistive tech only when asked (`labelled`), and the reference that
// shows a work item links to it or opens it in place.

import type { WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KindIcon } from './KindIcon';
import { SeverityMark } from './SeverityMark';
import { StatusIcon } from './StatusIcon';
import { StatusStrip } from './StatusStrip';
import { WorkItemRef } from './WorkItemRef';

afterEach(cleanup);

const KINDS: [WorkItemKind, string][] = [
  ['initiative', 'Initiative'],
  ['epic', 'Epic'],
  ['request', 'Request'],
  ['bug', 'Bug'],
  ['tech_debt', 'Tech debt'],
];

const STATUSES: [WorkItemStatus, string][] = [
  ['todo', 'To Do'],
  ['in_progress', 'In Progress'],
  ['done', 'Done'],
  ['canceled', 'Canceled'],
];

describe('KindIcon', () => {
  it('is hidden from assistive tech unless labelled', () => {
    const { container } = render(<KindIcon kind="bug" />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it.each(KINDS)('names %s by its label, with the same hover title', (kind, label) => {
    render(<KindIcon kind={kind} labelled />);
    const img = screen.getByRole('img', { name: label });
    expect(img.querySelector('title')?.textContent).toBe(label);
  });

  it('draws a different shape for every kind', () => {
    const shapes = KINDS.map(([kind]) => {
      const { container, unmount } = render(<KindIcon kind={kind} />);
      const html = container.querySelector('svg')?.innerHTML ?? '';
      unmount();
      return html;
    });
    expect(new Set(shapes).size).toBe(KINDS.length);
  });

  it('takes its size', () => {
    const { container } = render(<KindIcon kind="epic" size={13} />);
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('13');
  });
});

describe('StatusIcon', () => {
  it.each(STATUSES)('names %s by its label when labelled', (status, label) => {
    render(<StatusIcon status={status} labelled />);
    expect(screen.getByRole('img', { name: label })).toBeTruthy();
  });

  it('draws a different mark for every status, coloured through currentColor', () => {
    const marks = STATUSES.map(([status]) => {
      const { container, unmount } = render(<StatusIcon status={status} />);
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      const html = svg?.innerHTML ?? '';
      unmount();
      return html;
    });
    expect(new Set(marks).size).toBe(STATUSES.length);
    expect(marks.every((html) => html.includes('currentColor'))).toBe(true);
  });

  it('dashes the ring of To Do only', () => {
    const { container, rerender } = render(<StatusIcon status="todo" />);
    expect(container.querySelector('[stroke-dasharray]')).not.toBeNull();
    rerender(<StatusIcon status="in_progress" />);
    expect(container.querySelector('[stroke-dasharray]')).toBeNull();
  });

  it('takes its colour from the status map', () => {
    const { container } = render(<StatusIcon status="in_progress" />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('text-info');
  });
});

describe('SeverityMark', () => {
  it.each([
    ['critical', 'Critical', 4],
    ['high', 'High', 3],
    ['medium', 'Medium', 2],
    ['low', 'Low', 1],
  ] as const)('fills %s with its bars and names it when labelled', (severity, label, bars) => {
    render(<SeverityMark severity={severity} labelled />);
    const img = screen.getByRole('img', { name: `${label} severity` });
    expect(img.querySelectorAll('rect')).toHaveLength(4);
    expect(img.querySelectorAll('rect[data-filled="true"]')).toHaveLength(bars);
  });

  it('is hidden from assistive tech unless labelled', () => {
    const { container } = render(<SeverityMark severity="high" />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('StatusStrip', () => {
  it('shows nothing when there are no Epics', () => {
    const { container } = render(
      <StatusStrip counts={{ todo: 0, in_progress: 0, done: 0, canceled: 0 }} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('splits the bar done, in progress, to do, in proportion to the whole', () => {
    const { container } = render(
      <StatusStrip counts={{ todo: 1, in_progress: 1, done: 2, canceled: 0 }} />,
    );
    const segments = [...container.querySelectorAll<HTMLElement>('[data-status]')];
    expect(segments.map((s) => s.dataset['status'])).toEqual(['done', 'in_progress', 'todo']);
    expect(segments.map((s) => s.style.width)).toEqual(['50%', '25%', '25%']);
  });

  it('counts canceled Epics in the whole without drawing them, and names the counts when labelled', () => {
    const { container } = render(
      <StatusStrip counts={{ todo: 0, in_progress: 0, done: 1, canceled: 1 }} labelled />,
    );
    const segments = [...container.querySelectorAll<HTMLElement>('[data-status]')];
    expect(segments.map((s) => s.style.width)).toEqual(['50%']);
    expect(
      screen.getByRole('img', { name: '1 done, 0 in progress, 0 to do, 1 canceled' }),
    ).toBeTruthy();
  });
});

describe('WorkItemRef', () => {
  const B17 = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'bug',
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
  } as const;

  it('links to the work item by its number, named by kind, number and title', () => {
    render(<WorkItemRef item={B17} />);
    const link = screen.getByRole('link', {
      name: 'Bug B-17 Facts are lost when the worker restarts',
    });
    expect(link.getAttribute('href')).toBe('/work-items?item=B-17');
  });

  it('shows its status mark, named, when asked', () => {
    render(<WorkItemRef item={B17} withStatus />);
    expect(screen.getByRole('link', { name: /In Progress$/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'In Progress' })).toBeTruthy();
  });

  it('opens in place on a click or Enter when given onOpen', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<WorkItemRef item={B17} onOpen={onOpen} />);
    const link = screen.getByRole('link');
    await user.click(link);
    expect(onOpen).toHaveBeenLastCalledWith(B17.id);

    link.blur();
    await user.tab();
    expect(document.activeElement).toBe(link);
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('reads "deleted work item" for one that is gone', () => {
    render(<WorkItemRef item={null} />);
    expect(screen.getByText('deleted work item')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
