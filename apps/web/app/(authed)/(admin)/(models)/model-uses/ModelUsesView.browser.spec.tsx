// The Model uses page's title row and its help (page-help) in a real browser: the native popover's
// own dismissals — Esc, a click outside it, a click on a select, its trigger again — each close the
// help, say so on the trigger and give the trigger focus, and a second click then reaches the
// select; and the title and the help share one row at 1440px and at 320px, the open help inside
// the window. jsdom has no Popover API and lays nothing out (`ModelUsesView.spec.tsx`,
// `page-help.spec.tsx` cover what the page says and does).

import type { ModelUse, ModelUseEntry } from '@rogo/api-schemas';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { TestShell } from '../../../../../test/browser/layout';

import { ModelUsesView } from './ModelUsesView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/model-uses',
  useSearchParams: () => new URLSearchParams(),
}));

const entry = (id: string, model: string): ModelUseEntry => ({
  id,
  model,
  label: model,
  providerId: model.split('/')[0] ?? '',
  wire: 'system_one',
  state: 'no_url',
});

// Jev through OpenRouter and its two fallbacks, as the seed sets every decide use off production.
const JEV = entry('e-or-jev', 'openrouter/typesafe/jev-1.13');
const MERCURY = entry('e-mercury', 'openrouter/inception/mercury-decide');
const SOLAR = entry('e-solar', 'openrouter/upstage/solar-decide-flash');

const USES: ModelUse[] = [
  ['decide.park_triage', 'Park triage'],
  ['decide.gate_comment_addressed', 'Review comment ledger'],
  ['decide.tool_call_guard', 'Tool-call guard'],
  ['decide.provider_error_text', 'Provider error as text'],
  ['decide.change_impact', 'Change impact (shadow)'],
].map(([id = '', label = '']) => ({
  id,
  label,
  consumer: 'decide',
  consumerLabel: 'Decision model',
  description: `${label}, in words.`,
  accepts: ['system_one'],
  entry: JEV,
  fallbacks: [MERCURY, SOLAR],
  candidates: [JEV, MERCURY, SOLAR],
  decide: { mode: 'shadow', actListed: false, thresholdModels: [] },
  updatedBy: 'seed',
  updatedAt: '2026-10-08T10:00:00Z',
}));

const INTRO =
  'The model each place that calls one directly asks — not through an agent — and the models tried after it when it cannot answer.';

function renderPage() {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <TestShell>
        <ModelUsesView uses={USES} />
      </TestShell>
    </BrowserApiProvider>,
  );
}

function trigger(): HTMLElement {
  return screen.getByRole('button', { name: 'About this page' });
}

function helpShown(): boolean {
  return (
    document
      .querySelector('[role="region"][aria-label="About this page"]')
      ?.matches(':popover-open') === true
  );
}

beforeEach(() => {
  // Read-only: nothing is saved, so no call may leave the page.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no call expected'))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/model-uses — the help', () => {
  it('native dismissal returns focus and updates expanded state', async () => {
    await page.viewport(1440, 900);
    renderPage();
    const model = screen.getAllByLabelText('Model', { exact: true })[0] as HTMLSelectElement;
    for (const dismissal of ['Escape', 'heading', 'select', 'trigger']) {
      await userEvent.click(trigger());
      await waitFor(() => {
        expect(trigger().getAttribute('aria-expanded')).toBe('true');
      });
      expect(helpShown()).toBe(true);
      expect(screen.getByRole('region', { name: 'About this page' }).textContent).toBe(INTRO);
      switch (dismissal) {
        case 'Escape': {
          await userEvent.keyboard('{Escape}');
          break;
        }
        case 'heading': {
          await userEvent.click(screen.getByRole('heading', { name: 'Decision model' }));
          break;
        }
        case 'select': {
          await userEvent.click(model);
          break;
        }
        default: {
          await userEvent.click(trigger());
        }
      }
      await waitFor(() => {
        expect(trigger().getAttribute('aria-expanded')).toBe('false');
      });
      expect(helpShown()).toBe(false);
      expect(document.activeElement).toBe(trigger());
    }
    // A second click reaches the select normally. Change only unsaved local state.
    await userEvent.click(model);
    expect(document.activeElement).toBe(model);
    await userEvent.keyboard('{Escape}');
    await userEvent.selectOptions(model, '');
    expect(model.value).toBe('');
    expect((screen.getAllByRole('button', { name: 'Save' })[0] as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it.each([1440, 320])('title and help share a row at %ipx', async (width) => {
    await page.viewport(width, 900);
    renderPage();
    const heading = screen.getByRole('heading', { name: 'Model uses', level: 1 });
    const row = heading.parentElement;
    const help = heading.nextElementSibling;
    if (!row || !help) throw new Error('missing title row');
    const t = heading.getBoundingClientRect();
    const h = help.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    expect(getComputedStyle(row).flexWrap).toBe('nowrap');
    expect(h.top).toBeLessThan(t.bottom);
    expect(h.bottom).toBeGreaterThan(t.top);
    expect(h.left - t.right).toBeGreaterThanOrEqual(0);
    expect(r.right - h.right).toBeGreaterThanOrEqual(-1);

    await userEvent.click(trigger());
    const panel = screen.getByRole('region', { name: 'About this page' });
    await waitFor(() => {
      expect(panel.textContent).toBe(INTRO);
    });
    const bounds = panel.getBoundingClientRect();
    expect(bounds.x).toBeGreaterThanOrEqual(8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
    expect(bounds.y).toBeGreaterThanOrEqual(8);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(892);
  });
});
