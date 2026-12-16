// @vitest-environment jsdom
// The page and its one-click opener. The page lays the parts out in the
// plan's order; the dialog mounts it only while open, so nothing (Mermaid,
// ELK) loads with the page, and it renders no button without a model.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ElkNode } from 'elkjs/lib/elk-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  designPayload,
  lifecycleView,
  mermaidView,
  proposalEpicPlan,
} from './__fixtures__/high-level-design';
import { HighLevelDesign } from './HighLevelDesign';
import { HighLevelDesignDialog } from './HighLevelDesignDialog';
import { fromEpicPlan, fromSolutionDesign } from './view-model';

const mermaidRender = vi.hoisted(() => vi.fn());
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: mermaidRender } }));

const elkLayout = vi.hoisted(() => vi.fn());
vi.mock('elkjs/lib/elk.bundled.js', () => ({
  default: class {
    layout(graph: ElkNode) {
      return elkLayout(graph) as Promise<ElkNode>;
    }
  },
}));

// The n-th element, or the test fails here rather than on a null later.
function nth(list: readonly HTMLElement[], index: number): HTMLElement {
  const element = list.at(index);
  if (element === undefined) throw new Error(`no element at ${String(index)}`);
  return element;
}

beforeEach(() => {
  elkLayout.mockImplementation((graph: ElkNode) =>
    Promise.resolve({ ...graph, width: 400, height: 200 }),
  );
  mermaidRender.mockResolvedValue({ svg: '<svg data-testid="drawn"></svg>' });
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
  elkLayout.mockReset();
});

function designModel(views = designPayload.highLevel.views) {
  const model = fromSolutionDesign({
    ...designPayload,
    highLevel: { ...designPayload.highLevel, views },
  });
  if (model === null) throw new Error('fixture must carry highLevel');
  return model;
}

describe('HighLevelDesign', () => {
  it('shows the profile, the headline, goals and non-goals, the views under their why, decisions and risks', async () => {
    render(<HighLevelDesign model={designModel([lifecycleView, mermaidView])} />);
    expect(screen.getByTestId('hld-profile').textContent).toBe('featurelarge');
    expect(screen.getByText('Invoices gain payments and a computed balance.')).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Goals' })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(
      within(screen.getByRole('region', { name: 'Non-goals' })).getByText('Refunds'),
    ).toBeTruthy();
    // The views keep the model's order, each under its why.
    const views = screen
      .getAllByRole('region')
      .filter((r) => Object.hasOwn(r.dataset, 'viewKind'))
      .map((r) => r.dataset['viewKind']);
    expect(views).toEqual(['lifecycle', 'mermaid']);
    const lifecycle = screen.getByRole('region', { name: 'An invoice' });
    expect(within(lifecycle).getByText('A new part-paid state.')).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Decisions' })).getByText('Balance is computed'),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Risks' })).getByText('Rounding drift'),
    ).toBeTruthy();
    // A design has no waves.
    expect(screen.queryByRole('region', { name: 'Waves' })).toBeNull();
    expect(await screen.findByTestId('drawn')).toBeTruthy();
  });

  it('shows an Epic’s waves', async () => {
    const model = fromEpicPlan(proposalEpicPlan.highLevel, proposalEpicPlan, (key) => ({
      label: key,
      title: `Change ${key}`,
    }));
    if (model === null) throw new Error('fixture must carry highLevel');
    render(<HighLevelDesign model={model} />);
    const waves = within(screen.getByRole('region', { name: 'Waves' })).getAllByRole('listitem');
    expect(waves).toHaveLength(2);
    expect(within(nth(waves, 0)).getByText('Wave 1')).toBeTruthy();
    expect(within(nth(waves, 0)).getByText('Change C1')).toBeTruthy();
    expect(within(nth(waves, 1)).getByText('Then the ledger')).toBeTruthy();
    expect(await screen.findAllByTestId('map-node')).toHaveLength(2);
  });

  it('shows the headline alone when the model picked no view', () => {
    render(<HighLevelDesign model={designModel([])} />);
    expect(screen.getByText('Invoices gain payments and a computed balance.')).toBeTruthy();
    expect(
      screen.getAllByRole('region').filter((r) => Object.hasOwn(r.dataset, 'viewKind')),
    ).toHaveLength(0);
  });
});

describe('HighLevelDesignDialog', () => {
  it('renders no button without a model', () => {
    const { container } = render(<HighLevelDesignDialog model={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('mounts the design only while open: nothing draws before the click', async () => {
    render(<HighLevelDesignDialog model={designModel([mermaidView])} title="CR-7" />);
    expect(screen.queryByRole('article', { name: 'High-level design' })).toBeNull();
    expect(mermaidRender).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'High-level design' }));
    expect(screen.getByRole('article', { name: 'High-level design' })).toBeTruthy();
    expect(screen.getByText('CR-7')).toBeTruthy();
    expect(await screen.findByTestId('drawn')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('article', { name: 'High-level design' })).toBeNull();
  });
});
