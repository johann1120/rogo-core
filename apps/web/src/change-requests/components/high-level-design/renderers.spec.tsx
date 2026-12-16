// @vitest-environment jsdom
// One render spec per view kind: each draws the parent's components by key
// (their names, never the key), marks every change in the one change-state
// vocabulary, and keeps one line per item. Mermaid and ELK are stand-ins:
// jsdom has no layout (no `getBBox`), and React Flow measures with a
// ResizeObserver jsdom does not ship.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ElkNode } from 'elkjs/lib/elk-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beforeAfterView,
  changeMapView,
  contractView,
  dataShapeView,
  designPayload,
  flowView,
  lifecycleView,
  mermaidView,
  wireframeView,
} from './__fixtures__/high-level-design';
import { BeforeAfter } from './BeforeAfter';
import { ChangeMap } from './ChangeMap';
import { Contract } from './Contract';
import { DataShape } from './DataShape';
import { FlowLanes } from './FlowLanes';
import { Lifecycle } from './Lifecycle';
import { MermaidView, stripMermaidStyling } from './MermaidView';
import { fromSolutionDesign } from './view-model';
import { Wireframe } from './Wireframe';

const mermaidRender = vi.hoisted(() => vi.fn());
const mermaidInitialize = vi.hoisted(() => vi.fn());
vi.mock('mermaid', () => ({
  default: { initialize: mermaidInitialize, render: mermaidRender },
}));

// ELK stand-in: lays each group's children out in a column, groups side by side.
const elkLayout = vi.hoisted(() => vi.fn());
vi.mock('elkjs/lib/elk.bundled.js', () => ({
  default: class {
    layout(graph: ElkNode) {
      return elkLayout(graph) as Promise<ElkNode>;
    }
  },
}));

function columnLayout(graph: ElkNode): Promise<ElkNode> {
  return Promise.resolve({
    ...graph,
    width: 800,
    height: 300,
    children: (graph.children ?? []).map((group, g) => ({
      ...group,
      x: g * 280,
      y: 0,
      width: 260,
      height: 280,
      children: (group.children ?? []).map((node, n) => ({ ...node, x: 12, y: 40 + n * 80 })),
    })),
  });
}

const model = fromSolutionDesign(designPayload);
if (model === null) throw new Error('the design fixture must carry highLevel');
const { components } = model;

// The n-th element, or the test fails here rather than on a null later.
function nth(list: readonly HTMLElement[], index: number): HTMLElement {
  const element = list.at(index);
  if (element === undefined) throw new Error(`no element at ${String(index)}`);
  return element;
}

// React Flow's wrapper around one component's card: where hover and click land.
function node(container: HTMLElement, key: string): HTMLElement {
  const wrapper = container.querySelector<HTMLElement>(`.react-flow__node[data-id="${key}"]`);
  if (wrapper === null) throw new Error(`no node ${key}`);
  return wrapper;
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {
        // no layout in jsdom
      }
      unobserve(): void {
        // no layout in jsdom
      }
      disconnect(): void {
        // no layout in jsdom
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mermaidRender.mockReset();
  mermaidInitialize.mockReset();
  elkLayout.mockReset();
});

describe('Wireframe', () => {
  it('sketches before and after side by side, removed struck through on the before side', () => {
    render(<Wireframe view={wireframeView} />);
    const before = screen.getByRole('region', { name: 'Before' });
    const after = screen.getByRole('region', { name: 'After' });
    const redo = within(before).getByText('Redo').closest<HTMLElement>('[data-slot="pill"]');
    expect(redo?.className).toContain('line-through');
    expect(redo?.dataset['change']).toBe('removed');
    // The removed footer is on the before side only.
    expect(within(before).getByText('Footer')).toBeTruthy();
    expect(within(after).queryByText('Footer')).toBeNull();
    expect(within(after).queryByText('Redo')).toBeNull();
    // An added item is a chip by type and change.
    const history = within(after).getByText('History').closest<HTMLElement>('[data-slot="pill"]');
    expect(history?.dataset['type']).toBe('chip');
    expect(history?.className).toContain('text-success');
  });
});

describe('BeforeAfter', () => {
  it('lists each element old → new under its change', () => {
    render(<BeforeAfter view={beforeAfterView} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.dataset['change'])).toEqual(['changed', 'removed', 'new']);
    expect(within(nth(rows, 0)).getByText('CLAUDE.md')).toBeTruthy();
    expect(within(nth(rows, 0)).getByText('AGENTS.md')).toBeTruthy();
    // Removed: struck before, a dash after. Added: a dash before.
    expect(within(nth(rows, 1)).getByText('See CLAUDE.md').className).toContain('line-through');
    expect(within(nth(rows, 2)).getAllByText('—')).toHaveLength(1);
  });
});

describe('ChangeMap', () => {
  it('lays the components out with ELK, grouped by functional area, named from the parent', async () => {
    elkLayout.mockImplementation(columnLayout);
    render(<ChangeMap view={changeMapView} components={components} />);
    const nodes = await screen.findAllByTestId('map-node');
    expect(nodes.map((n) => n.dataset['key'])).toEqual(['P1', 'P2', 'P3']);
    expect(screen.getByText('Payment recorder')).toBeTruthy();
    expect(screen.getAllByTestId('map-area').map((a) => a.textContent)).toEqual([
      'billing',
      'Other',
    ]);
    // The groups went to ELK as compound nodes, the links as edges.
    const graph = elkLayout.mock.calls[0]?.[0] as ElkNode;
    expect(graph.children?.map((g) => g.children?.map((c) => c.id))).toEqual([
      ['P1', 'P2'],
      ['P3'],
    ]);
    expect(graph.edges?.map((e) => [e.sources[0], e.targets[0]])).toEqual([
      ['P1', 'P2'],
      ['P2', 'P3'],
    ]);
    // A card shows the kind icon only when the component has a kind.
    expect(nodes[0]?.querySelector('[data-kind="service"]')).not.toBeNull();
    expect(nodes[2]?.querySelector('[data-kind]')).toBeNull();
    // The canvas has an explicit height.
    expect(screen.getByTestId('change-map').style.height).not.toBe('');
  });

  it('lights a hovered component’s neighbours and dims the rest', async () => {
    elkLayout.mockImplementation(columnLayout);
    const { container } = render(<ChangeMap view={changeMapView} components={components} />);
    await screen.findAllByTestId('map-node');
    const wrapper = node(container, 'P1');
    fireEvent.mouseEnter(wrapper);
    const dimmed = screen
      .getAllByTestId('map-node')
      .filter((n) => n.dataset['dim'] === 'true')
      .map((n) => n.dataset['key']);
    expect(dimmed).toEqual(['P3']);
    fireEvent.mouseLeave(wrapper);
    expect(
      screen.getAllByTestId('map-node').filter((n) => n.dataset['dim'] === 'true'),
    ).toHaveLength(0);
  });

  it('shows a clicked component’s detail', async () => {
    elkLayout.mockImplementation(columnLayout);
    const { container } = render(<ChangeMap view={changeMapView} components={components} />);
    await screen.findAllByTestId('map-node');
    fireEvent.click(node(container, 'P2'));
    const detail = await screen.findByTestId('map-detail');
    expect(within(detail).getByText('Invoice store')).toBeTruthy();
    expect(within(detail).getByText('Keeps invoices and their payments')).toBeTruthy();
    expect(within(detail).getByText('→ Dashboard: Totals')).toBeTruthy();
    expect(within(detail).getByText('← Payment recorder: Balance')).toBeTruthy();
  });

  it('still draws when ELK fails, on a plain grid', async () => {
    elkLayout.mockRejectedValue(new Error('no layout'));
    render(<ChangeMap view={changeMapView} components={components} />);
    expect(await screen.findAllByTestId('map-node')).toHaveLength(3);
  });
});

describe('FlowLanes', () => {
  it('draws a lane per actor and a numbered step between lanes', () => {
    render(<FlowLanes view={flowView} components={components} />);
    // A key reads as its component's name; an outside party keeps its own.
    expect(screen.getAllByTestId('flow-lane').map((l) => l.textContent)).toEqual([
      'Client',
      'Payment recorder',
      'Invoice store',
    ]);
    const steps = screen.getAllByTestId('flow-step');
    expect(steps.map((s) => s.dataset['change'])).toEqual(['new', 'changed', 'unchanged']);
    expect(screen.getByText('1.')).toBeTruthy();
    expect(screen.getByText('Client to Payment recorder')).toBeTruthy();
    expect(screen.getByText('Opens the pay link')).toBeTruthy();
  });
});

describe('Lifecycle', () => {
  it('draws the states in order and the moves between them', () => {
    render(<Lifecycle view={lifecycleView} />);
    const states = within(screen.getByRole('list', { name: 'States' })).getAllByRole('listitem');
    expect(states.map((s) => s.dataset['change'])).toEqual(['unchanged', 'new', 'changed']);
    expect(screen.getByText('Some money in')).toBeTruthy();
    const moves = within(screen.getByRole('list', { name: 'Moves' })).getAllByRole('listitem');
    expect(moves).toHaveLength(2);
    expect(within(nth(moves, 0)).getByText('A payment below the total')).toBeTruthy();
  });
});

describe('DataShape', () => {
  it('draws each entity with its fields, removed struck through', () => {
    render(<DataShape view={dataShapeView} />);
    const payment = screen.getByRole('region', { name: 'Payment' });
    expect(payment.dataset['change']).toBe('new');
    expect(within(payment).getByText('amountCents')).toBeTruthy();
    expect(within(payment).getByText('legacyRef').className).toContain('line-through');
    expect(within(payment).getByText('added').className).toContain('text-success');
  });
});

describe('Contract', () => {
  it('draws the two sides and what crosses between them', () => {
    render(<Contract view={contractView} components={components} />);
    expect(screen.getAllByTestId('contract-side').map((s) => s.textContent)).toEqual([
      'Payment provider',
      'Payment recorderRecords a payment against an invoice',
    ]);
    const crosses = within(screen.getByRole('list', { name: 'What crosses' })).getAllByRole(
      'listitem',
    );
    expect(crosses.map((c) => c.dataset['change'])).toEqual(['new', 'unchanged']);
    expect(screen.getByText('payment.succeeded')).toBeTruthy();
  });
});

describe('MermaidView', () => {
  it('draws the source without its own styling, strict and themed', async () => {
    mermaidRender.mockResolvedValue({ svg: '<svg data-testid="drawn"></svg>' });
    render(<MermaidView source={mermaidView.mermaid} label="The retry schedule" />);
    expect(screen.getByText('Drawing the diagram…')).toBeTruthy();
    expect(await screen.findByTestId('drawn')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'The retry schedule' })).toBeTruthy();
    expect(mermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph LR\n  A --> B');
    expect(mermaidInitialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: 'strict', startOnLoad: false }),
    );
  });

  it('falls back to the source, with the reason, when Mermaid cannot draw it', async () => {
    mermaidRender.mockRejectedValue(new Error('Parse error'));
    render(<MermaidView source={mermaidView.mermaid} />);
    const fallback = await screen.findByTestId('mermaid-fallback');
    expect(within(fallback).getByText(/could not be drawn.*Parse error/)).toBeTruthy();
    expect(fallback.querySelector('pre')?.textContent).toBe(mermaidView.mermaid);
  });
});

describe('stripMermaidStyling', () => {
  it('drops classDef, style, linkStyle and init directives, and keeps the rest', () => {
    expect(
      stripMermaidStyling(
        [
          '%%{init: {"theme": "dark"}}%%',
          'flowchart LR',
          '  A --> B',
          '  classDef hot fill:red',
          '  style A fill:blue',
          '  linkStyle 0 stroke:green',
          '  A:::hot',
        ].join('\n'),
      ),
    ).toBe('flowchart LR\n  A --> B\n  A:::hot');
  });
});
