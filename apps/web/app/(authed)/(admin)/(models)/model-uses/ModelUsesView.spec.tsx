// @vitest-environment jsdom

// The Model uses page (_plans/jev/jev-pilots-implementation.md 2.12, 2.14): the five decide uses
// under their consumer; a use's model picked from the entries the api says it may be set to
// (System One only), with whether each can answer from this box; up to two fallbacks, in order;
// what a purpose may do with an answer, read-only — a model with no threshold of its own acts on
// nothing, said for the model and for each fallback by its own threshold
// (_plans/jev/jev-openrouter-and-fallback.md 2.6); a save sending the choice and reading the page
// again; a refusal said beside the use.

import type { ModelUse, ModelUseEntry } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ModelUsesView } from './ModelUsesView';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/model-uses',
  useSearchParams: () => new URLSearchParams(),
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

const entry = (id: string, model: string, state: ModelUseEntry['state']): ModelUseEntry => ({
  id,
  model,
  label: model,
  providerId: model.split('/')[0] ?? '',
  wire: 'system_one',
  state,
});

const JEV = entry('e-jev', 'typesafe/jev-1.13.0', 'no_url');
const GW = entry('e-gw', 'gateway/jev-1.13.0', 'no_key');
const LOCAL = entry('e-local', 'local/system-one-local', 'ready');
const OLD = entry('e-old', 'local/jev-old', 'disabled');
// Jev through OpenRouter and its two fallbacks, as the seed sets every decide use off production.
const OR_JEV = entry('e-or-jev', 'openrouter/typesafe/jev-1.13', 'no_url');
const MERCURY = entry('e-mercury', 'openrouter/inception/mercury-decide', 'no_url');
const SOLAR = entry('e-solar', 'openrouter/upstage/solar-decide-flash', 'no_url');

function aUse(over: Partial<ModelUse> & Pick<ModelUse, 'id' | 'label'>): ModelUse {
  return {
    consumer: 'decide',
    consumerLabel: 'Decision model',
    description: `${over.label}, in words.`,
    accepts: ['system_one'],
    entry: JEV,
    fallbacks: [],
    candidates: [GW, LOCAL, JEV],
    decide: { mode: 'shadow', actListed: false, thresholdModels: [] },
    updatedBy: 'seed',
    updatedAt: '2026-10-08T10:00:00Z',
    ...over,
  };
}

const USES: ModelUse[] = [
  aUse({
    id: 'decide.park_triage',
    label: 'Park triage',
    decide: { mode: 'advise', actListed: true, thresholdModels: ['local/system-one-local'] },
  }),
  aUse({ id: 'decide.gate_comment_addressed', label: 'Review comment ledger' }),
  aUse({ id: 'decide.tool_call_guard', label: 'Tool-call guard', entry: OLD, fallbacks: [GW] }),
  aUse({ id: 'decide.provider_error_text', label: 'Provider error as text', entry: null }),
  // The change impact judgement in shadow (_plans/dispatcher-keeps-work-moving.md 2.4): the
  // catalog's fifth decide use (`apps/api/src/models/core/model-uses/catalog.ts`).
  aUse({ id: 'decide.change_impact', label: 'Change impact (shadow)' }),
];

function renderView(uses: ModelUse[] = USES) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <ModelUsesView uses={uses} />
    </BrowserApiProvider>,
  );
}

const card = (label: string) => {
  const heading = screen.getByRole('heading', { name: label });
  const li = heading.closest('li');
  if (li === null) throw new Error(`no card for ${label}`);
  return within(li);
};

const options = (select: HTMLElement) =>
  [...(select as HTMLSelectElement).options].map((o) => o.textContent);

const ACTS = 'Listed in ROGO_DECIDE_ACT, with a threshold for this model: it acts.';
const NO_THRESHOLD =
  'Listed in ROGO_DECIDE_ACT, but no threshold for this model: its answers never act.';
const NOT_LISTED = 'Not listed in ROGO_DECIDE_ACT: its answers never act.';

// Each fallback row in order: its model, its route state and whether its answer acts (null: no line).
const fallbackRows = (scope: ReturnType<typeof card>, label: string) =>
  within(scope.getByRole('list', { name: `${label} fallbacks, in order` }))
    .getAllByRole('listitem')
    .map((row) => [
      within(row).getByText(/^openrouter\//).textContent,
      row.querySelector('[data-slot="pill"]')?.textContent ?? null,
      row.querySelector('p')?.textContent ?? null,
    ]);

const INTRO =
  'The model each place that calls one directly asks — not through an agent — and the models tried after it when it cannot answer.';

describe('ModelUsesView', () => {
  it('shows an evidence use on its Activities assignment without provider controls', () => {
    renderView([
      aUse({
        id: 'ask.evidence_summary',
        askPolicy: { selection: 'assigned', evidenceTools: true },
        label: 'Implementation overlap score',
        consumer: 'ask',
        consumerLabel: 'Text model',
        accepts: [],
        decide: null,
      }),
    ]);
    const overlap = card('Implementation overlap score');
    expect(
      overlap.getByText(
        'Needs evidence tools. Uses the Ask agent assigned on the Activities page.',
      ),
    ).not.toBeNull();
    expect(overlap.queryByRole('combobox')).toBeNull();
    expect(overlap.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows retained impact providers as inactive history beside its effective assignment', () => {
    renderView([
      aUse({
        id: 'ask.change_impact',
        label: 'Change impact judge',
        consumer: 'ask',
        consumerLabel: 'Text model',
        askPolicy: { selection: 'assigned', evidenceTools: true },
        accepts: [],
        decide: null,
        inactiveReason: 'evidence_tools_required',
      }),
    ]);
    const impact = card('Change impact judge');
    expect(impact.getByText(/Saved provider choices are inactive/)).toBeTruthy();
    expect(impact.getByText(/Kept for history/)).toBeTruthy();
    expect(impact.queryByRole('combobox')).toBeNull();
    expect(impact.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('intro starts absent and remounts closed', async () => {
    const user = userEvent.setup();
    renderView();
    expect(screen.queryByText(INTRO)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'About this page' }));
    expect(screen.getByRole('region', { name: 'About this page' }).textContent).toBe(INTRO);
    cleanup();
    renderView();
    expect(screen.queryByText(INTRO)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'About this page' }).getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('uses declared assignment policy independently of accepted wire lists', () => {
    renderView([
      aUse({
        id: 'ask.assigned_question',
        label: 'Assigned question',
        consumer: 'ask',
        askPolicy: { selection: 'assigned', evidenceTools: false },
        accepts: ['chat_completions'],
        decide: null,
      }),
      aUse({
        id: 'ask.configured_question',
        label: 'Configured question',
        consumer: 'ask',
        askPolicy: { selection: 'configured', evidenceTools: false },
        accepts: [],
        decide: null,
      }),
    ]);
    expect(card('Assigned question').queryByLabelText('Model')).toBeNull();
    expect(
      card('Assigned question').getByText('Uses the Ask agent assigned on the Activities page.'),
    ).toBeTruthy();
    expect(card('Assigned question').queryByText(/Needs evidence tools/)).toBeNull();
    expect(card('Configured question').getByLabelText('Model')).toBeTruthy();
  });

  it('opening and dismissing help preserves unsaved model choices without requests', async () => {
    const user = userEvent.setup();
    renderView();
    const park = card('Park triage');
    const model = park.getByLabelText('Model');
    await user.selectOptions(model, 'e-local');
    await user.selectOptions(park.getByLabelText('Fall back to'), 'e-gw');
    const help = screen.getByRole('button', { name: 'About this page' });
    for (const close of [
      () => user.keyboard('{Escape}'),
      () => user.click(screen.getByRole('heading', { name: 'Decision model' })),
      () => user.click(model),
      () => user.click(help),
    ]) {
      await user.click(help);
      expect(screen.getByRole('region', { name: 'About this page' }).textContent).toBe(INTRO);
      await close();
      expect(help.getAttribute('aria-expanded')).toBe('false');
      expect((model as HTMLSelectElement).value).toBe('e-local');
      expect(
        park.getByRole('list', { name: 'Park triage fallbacks, in order' }).textContent,
      ).toContain('gateway/jev-1.13.0');
      expect(park.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('lists the five decide uses under their consumer', () => {
    renderView();
    const section = screen.getByRole('region', { name: 'Decision model' });
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([
      'Park triage',
      'Review comment ledger',
      'Tool-call guard',
      'Provider error as text',
      'Change impact (shadow)',
    ]);
  });

  it('offers what the use may be set to, and says whether the pick can answer from this box', async () => {
    const user = userEvent.setup();
    renderView();
    const park = card('Park triage');
    const model = park.getByLabelText('Model');
    expect(options(model)).toEqual([
      'None — this use asks no model',
      'gateway/jev-1.13.0',
      'local/system-one-local',
      'typesafe/jev-1.13.0',
    ]);
    expect(park.getByText('No URL on this box')).toBeTruthy();
    await user.selectOptions(model, 'e-gw');
    expect(park.getByText('No key')).toBeTruthy();
    await user.selectOptions(model, 'e-local');
    expect(park.getByText('Ready')).toBeTruthy();
  });

  it('shows a disabled model a use still names, and its fallbacks with theirs', () => {
    renderView();
    const guard = card('Tool-call guard');
    expect(options(guard.getByLabelText('Model'))).toContain('local/jev-old (disabled)');
    expect(guard.getByText('Disabled')).toBeTruthy();
    const chain = guard.getByRole('list', { name: 'Tool-call guard fallbacks, in order' });
    expect(within(chain).getByText('gateway/jev-1.13.0')).toBeTruthy();
    expect(within(chain).getByText('No key')).toBeTruthy();
  });

  it('says what a purpose may do with an answer, for the model picked', async () => {
    const user = userEvent.setup();
    renderView();
    const park = card('Park triage');
    expect(park.getByText('Advise — shown to a person, never followed')).toBeTruthy();
    // Listed, but its one threshold is another model's.
    expect(
      park.getByText(
        'Listed in ROGO_DECIDE_ACT, but no threshold for this model: its answers never act.',
      ),
    ).toBeTruthy();
    expect(park.getByText('local/system-one-local', { selector: 'dd' })).toBeTruthy();
    await user.selectOptions(park.getByLabelText('Model'), 'e-local');
    expect(
      park.getByText('Listed in ROGO_DECIDE_ACT, with a threshold for this model: it acts.'),
    ).toBeTruthy();
    const ledger = card('Review comment ledger');
    expect(ledger.getByText('Not listed in ROGO_DECIDE_ACT: its answers never act.')).toBeTruthy();
    expect(ledger.getByText('None set yet, for any model.')).toBeTruthy();
  });

  it('says for the model and for each fallback whether its answer acts, each by its own threshold', async () => {
    const user = userEvent.setup();
    renderView([
      aUse({
        id: 'decide.tool_call_guard',
        label: 'Tool-call guard',
        entry: OR_JEV,
        fallbacks: [MERCURY, SOLAR],
        candidates: [OR_JEV, MERCURY, SOLAR],
        // Jev's threshold and Solar's own; none for Mercury.
        decide: {
          mode: 'shadow',
          actListed: true,
          thresholdModels: [
            'openrouter/typesafe/jev-1.13',
            'openrouter/upstage/solar-decide-flash',
          ],
        },
      }),
    ]);
    const guard = card('Tool-call guard');
    expect(guard.getByText(ACTS, { selector: 'dd' })).toBeTruthy();
    expect(fallbackRows(guard, 'Tool-call guard')).toEqual([
      ['openrouter/inception/mercury-decide', 'No URL on this box', NO_THRESHOLD],
      ['openrouter/upstage/solar-decide-flash', 'No URL on this box', ACTS],
    ]);
    // Moved, a line goes with its model, not with its place.
    await user.click(
      guard.getByRole('button', { name: 'Move openrouter/upstage/solar-decide-flash up' }),
    );
    expect(fallbackRows(guard, 'Tool-call guard')).toEqual([
      ['openrouter/upstage/solar-decide-flash', 'No URL on this box', ACTS],
      ['openrouter/inception/mercury-decide', 'No URL on this box', NO_THRESHOLD],
    ]);
  });

  it('says a purpose not listed in ROGO_DECIDE_ACT never acts, on the model or a fallback', () => {
    renderView([
      aUse({
        id: 'decide.tool_call_guard',
        label: 'Tool-call guard',
        entry: OR_JEV,
        fallbacks: [MERCURY, SOLAR],
        candidates: [OR_JEV, MERCURY, SOLAR],
        decide: {
          mode: 'shadow',
          actListed: false,
          thresholdModels: [
            'openrouter/typesafe/jev-1.13',
            'openrouter/upstage/solar-decide-flash',
          ],
        },
      }),
      // A use that is no decide purpose says nothing of acting, for any model.
      aUse({
        id: 'other.use',
        label: 'Another use',
        entry: OR_JEV,
        fallbacks: [MERCURY],
        candidates: [OR_JEV, MERCURY],
        decide: null,
      }),
    ]);
    const guard = card('Tool-call guard');
    expect(guard.getByText(NOT_LISTED, { selector: 'dd' })).toBeTruthy();
    expect(fallbackRows(guard, 'Tool-call guard')).toEqual([
      ['openrouter/inception/mercury-decide', 'No URL on this box', NOT_LISTED],
      ['openrouter/upstage/solar-decide-flash', 'No URL on this box', NOT_LISTED],
    ]);
    const other = card('Another use');
    expect(fallbackRows(other, 'Another use')).toEqual([
      ['openrouter/inception/mercury-decide', 'No URL on this box', null],
    ]);
    expect(other.queryByText(/ROGO_DECIDE_ACT/)).toBeNull();
  });

  it('adds up to two fallbacks, never the model itself, and none without a model', async () => {
    const user = userEvent.setup();
    renderView();
    const park = card('Park triage');
    const add = park.getByLabelText('Fall back to');
    expect(options(add)).toEqual([
      'Add a model to fall back to…',
      'gateway/jev-1.13.0',
      'local/system-one-local',
    ]);
    await user.selectOptions(add, 'e-gw');
    await user.selectOptions(add, 'e-local');
    expect((add as HTMLSelectElement).disabled).toBe(true);
    expect(options(add)[0]).toBe('At most 2 fallbacks');
    await user.click(park.getByRole('button', { name: 'Move local/system-one-local up' }));
    const chain = park.getByRole('list', { name: 'Park triage fallbacks, in order' });
    expect(
      within(chain)
        .getAllByRole('listitem')
        .map((li) => li.textContent.includes('local')),
    ).toEqual([true, false]);

    const errors = card('Provider error as text');
    const none = errors.getByLabelText('Fall back to');
    expect((none as HTMLSelectElement).disabled).toBe(true);
    expect(options(none)[0]).toBe('Pick a model first');
  });

  it('saves the choice, then reads the page again', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: USES[0] }));
    renderView();
    const park = card('Park triage');
    const save = park.getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.selectOptions(park.getByLabelText('Model'), 'e-local');
    await user.selectOptions(park.getByLabelText('Fall back to'), 'e-jev');
    await user.click(save);
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/model-uses/decide.park_triage');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({
      entryId: 'e-local',
      fallbackEntryIds: ['e-jev'],
    });
  });

  it('clears the fallbacks with the model', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: USES[2] }));
    renderView();
    const guard = card('Tool-call guard');
    await user.selectOptions(guard.getByLabelText('Model'), '');
    expect(guard.queryByRole('list', { name: 'Tool-call guard fallbacks, in order' })).toBeNull();
    await user.click(guard.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ entryId: null, fallbackEntryIds: [] });
  });

  it("says the api's refusal beside the use, and reads nothing again", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message:
              "Model entry 'local/system-one-local' is disabled: enable it on the Providers page first.",
          },
        },
        { status: 422 },
      ),
    );
    renderView();
    const park = card('Park triage');
    await user.selectOptions(park.getByLabelText('Model'), 'e-local');
    await user.click(park.getByRole('button', { name: 'Save' }));
    expect((await park.findByRole('alert')).textContent).toBe(
      "Model entry 'local/system-one-local' is disabled: enable it on the Providers page first.",
    );
    expect(refresh).not.toHaveBeenCalled();
  });
  it('shows the effective evidence ceiling and conservative capacity from policy metadata', () => {
    renderView([
      aUse({
        id: 'ask.evidence_summary',
        label: 'Evidence score',
        consumer: 'ask',
        accepts: [],
        askPolicy: {
          selection: 'assigned',
          evidenceTools: true,
          supportPolicy: {
            id: 'evidence-support-v1',
            maxTurns: 12,
            unit: 'tool_calls',
            timeoutMs: 360_000,
            contextTokens: 128_000,
            knownCapacity: false,
          },
        },
      }),
    ]);
    expect(screen.getByText(/Execution ceiling: 12 tool calls/)).toBeTruthy();
    expect(screen.getByText(/conservative unknown-capacity policy/)).toBeTruthy();
  });
});
