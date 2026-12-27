// @vitest-environment jsdom

// The Settings page (_plans/settings-registry/settings-registry.md, 4.2): one control per kind,
// each labelled by its key; the default, the value in force and its source, and when a change takes
// effect under every field; a page-only setting and one this scope may not hold read-only; a save
// sending the parsed value at the page's scope and reading the page again; a refusal said under the
// field; Reset only where an override is stored here; the history loaded on open; the overrides
// nothing resolves listed above.

import type { SettingDescriptor, SettingViewWire } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { SettingsView, type SettingsViewProps } from './SettingsView';

const { refresh, push } = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push, replace: vi.fn() }),
  usePathname: () => '/settings',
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
  push.mockClear();
});

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const REPO = '22222222-2222-4222-8222-222222222222';

function descriptor(
  over: Partial<SettingDescriptor> & Pick<SettingDescriptor, 'key' | 'kind'>,
): SettingDescriptor {
  return {
    owner: over.key.split('.')[0] ?? '',
    description: `${over.key}, in words.`,
    default: null,
    min: null,
    max: null,
    maxLength: null,
    maxItems: null,
    options: null,
    scopes: ['global', 'customer', 'repository'],
    effect: 'change_request',
    env: null,
    envOnly: false,
    formerly: [],
    ...over,
  };
}

function view(
  setting: SettingDescriptor,
  over: Partial<Omit<SettingViewWire, 'setting'>> = {},
): SettingViewWire {
  return {
    setting,
    local: null,
    effective: setting.default,
    source: { from: 'default' },
    ...over,
  };
}

const MAX_DOES = descriptor({
  key: 'planning.step.maxDoesEntries',
  kind: 'integer',
  default: 4,
  min: 2,
  max: 8,
});
const RATIO = descriptor({
  key: 'observing-rogo.trace.sampleRatio',
  kind: 'number',
  default: 0.5,
  min: 0,
  max: 1,
  effect: 'live',
});
const ASK = descriptor({
  key: 'observing-rogo.run.askTool',
  kind: 'boolean',
  default: false,
  effect: 'restart',
});
const MODE = descriptor({
  key: 'decide.mode',
  kind: 'enum',
  default: 'shadow',
  options: ['off', 'shadow', 'advise'],
});
const MODEL = descriptor({
  key: 'ask.model',
  kind: 'string',
  default: 'local/jev',
  maxLength: 200,
});
const ACT = descriptor({
  key: 'decide.act',
  kind: 'string_list',
  default: [],
  maxItems: 10,
});
const LOG_LEVEL = descriptor({
  key: 'observing-rogo.log.level',
  kind: 'enum',
  default: 'info',
  options: ['debug', 'info', 'warn'],
  scopes: [],
  env: 'LOG_LEVEL',
  envOnly: true,
  effect: 'restart',
});
const GLOBAL_ONLY = descriptor({
  key: 'observing-rogo.sweep.intervalMs',
  kind: 'integer',
  default: 60_000,
  scopes: ['global'],
  effect: 'restart',
});

const SETTINGS: SettingViewWire[] = [
  view(MAX_DOES),
  view(RATIO),
  view(ASK),
  view(MODE),
  view(MODEL),
  view(ACT),
  view(LOG_LEVEL, { effective: 'warn', source: { from: 'env', variable: 'LOG_LEVEL' } }),
  view(GLOBAL_ONLY),
];

const GLOBAL = { level: 'global', id: null } as const;
const AT_CUSTOMER = { level: 'customer', id: CUSTOMER } as const;
const AT_REPO = { level: 'repository', id: REPO } as const;

function renderView(over: Partial<SettingsViewProps> = {}) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <SettingsView
        scope={GLOBAL}
        scopes={[
          { scope: GLOBAL, name: 'Global' },
          { scope: AT_CUSTOMER, name: 'Acme' },
          { scope: AT_REPO, name: 'ledgerly' },
        ]}
        notOffered={null}
        settings={SETTINGS}
        unresolved={[]}
        {...over}
      />
    </BrowserApiProvider>,
  );
}

const card = (key: string) => {
  const li = document.querySelector(`li[data-setting="${key}"]`);
  if (!(li instanceof HTMLElement)) throw new Error(`no card for ${key}`);
  return within(li);
};

const jsonReply = (status: number, body: unknown) =>
  Promise.resolve(Response.json(body, { status }));

describe('SettingsView', () => {
  it('groups the settings by their owning functional area', () => {
    renderView();
    const planning = screen.getByRole('region', { name: 'planning' });
    expect(within(planning).getByRole('heading', { level: 2 }).textContent).toBe('planning');
    const observing = screen.getByRole('region', { name: 'observing-rogo' });
    expect(within(observing).getAllByRole('listitem').length).toBeGreaterThanOrEqual(3);
  });

  it('renders a control per kind, each labelled by its key', () => {
    renderView();
    const integer = screen.getByLabelText(MAX_DOES.key);
    expect(integer.tagName).toBe('INPUT');
    expect(integer.getAttribute('inputmode')).toBe('numeric');
    expect(screen.getByLabelText(RATIO.key).getAttribute('inputmode')).toBe('decimal');

    const flag = screen.getByLabelText(ASK.key);
    expect(flag.tagName).toBe('SELECT');
    expect([...(flag as HTMLSelectElement).options].map((o) => o.value)).toEqual([
      '',
      'true',
      'false',
    ]);

    const mode = screen.getByLabelText(MODE.key);
    expect([...(mode as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Inherit (shadow)',
      'off',
      'shadow',
      'advise',
    ]);

    const text = screen.getByLabelText(MODEL.key);
    expect(text.tagName).toBe('INPUT');
    expect(text.getAttribute('maxlength')).toBe('200');

    expect(screen.getByLabelText(ACT.key).tagName).toBe('TEXTAREA');
  });

  it('gives each field an id unique to its key and scope', () => {
    renderView({ scope: AT_REPO });
    const id = screen.getByLabelText(MAX_DOES.key).id;
    expect(id).toContain('repository');
    expect(id).toContain(REPO);
    expect(document.querySelectorAll(`#${id}`)).toHaveLength(1);
  });

  it('says the default, the value in force and its source, and when a change applies', () => {
    renderView();
    const maxDoes = card(MAX_DOES.key);
    expect(maxDoes.getByText('Default: 4. A whole number, 2 to 8.')).toBeTruthy();
    expect(maxDoes.getByText('In force here: 4, from the default.')).toBeTruthy();
    expect(maxDoes.getByText('Applies to change requests started after you save.')).toBeTruthy();
    expect(card(RATIO.key).getByText('Applies within 30 seconds.')).toBeTruthy();
    expect(card(ASK.key).getByText('Applies after a restart.')).toBeTruthy();
    // The hints describe the field.
    const described = screen.getByLabelText(MAX_DOES.key).getAttribute('aria-describedby') ?? '';
    expect(described.split(' ')).toHaveLength(3);
  });

  it('names an override inherited from the customer, and one stored here', () => {
    renderView({
      scope: AT_REPO,
      settings: [
        view(MAX_DOES, { effective: 6, source: { from: 'override', scope: AT_CUSTOMER } }),
        view(RATIO, {
          local: { value: 0.25, changedBy: 'alice', changedAt: '2026-10-10T10:00:00Z' },
          effective: 0.25,
          source: { from: 'override', scope: AT_REPO },
        }),
      ],
    });
    expect(card(MAX_DOES.key).getByText('In force here: 6, from the customer Acme.')).toBeTruthy();
    expect(card(RATIO.key).getByText('In force here: 0.25, from this repository.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(RATIO.key).value).toBe('0.25');
  });

  it('shows a page-only setting read-only, with the value its env variable sets', () => {
    renderView();
    const level = screen.getByLabelText<HTMLInputElement>(LOG_LEVEL.key);
    expect(level.readOnly).toBe(true);
    expect(level.value).toBe('warn');
    const levelCard = card(LOG_LEVEL.key);
    expect(
      levelCard.getByText('Set by the env variable LOG_LEVEL; not editable here.'),
    ).toBeTruthy();
    expect(levelCard.getByText('In force here: warn, from env LOG_LEVEL.')).toBeTruthy();
    expect(levelCard.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows a setting this scope may not hold read-only', () => {
    renderView({ scope: AT_CUSTOMER });
    const sweep = screen.getByLabelText<HTMLInputElement>(GLOBAL_ONLY.key);
    expect(sweep.readOnly).toBe(true);
    expect(sweep.value).toBe('60000');
    expect(card(GLOBAL_ONLY.key).getByText('Set at global; not at this customer.')).toBeTruthy();
    // At global it is editable.
    cleanup();
    renderView();
    expect(screen.getByLabelText<HTMLInputElement>(GLOBAL_ONLY.key).readOnly).toBe(false);
  });

  it('saves the parsed value at the page scope, then reads the page again', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() => jsonReply(200, { data: view(MAX_DOES, { effective: 6 }) }));
    renderView({ scope: AT_CUSTOMER });
    const maxDoes = card(MAX_DOES.key);
    const save = maxDoes.getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(MAX_DOES.key), '6');
    await user.click(save);
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/settings/planning.step.maxDoesEntries');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ scope: AT_CUSTOMER, value: 6 });
  });

  it('saves a list one item per line, and a boolean as true or false', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() => jsonReply(200, { data: view(ACT) }));
    renderView();
    await user.type(screen.getByLabelText(ACT.key), 'park_triage{enter}{enter} tool_call_guard ');
    await user.click(card(ACT.key).getByRole('button', { name: 'Save' }));
    await user.selectOptions(screen.getByLabelText(ASK.key), 'true');
    await user.click(card(ASK.key).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    const bodies = fetchMock.mock.calls.map(([, init]): unknown =>
      JSON.parse((init as RequestInit).body as string),
    );
    expect(bodies).toEqual([
      { scope: GLOBAL, value: ['park_triage', 'tool_call_guard'] },
      { scope: GLOBAL, value: true },
    ]);
  });

  it('offers independent evidence as one switch, off by default, and no control for the flow', async () => {
    const user = userEvent.setup();
    const evidence = descriptor({
      key: 'review-and-ship.detailedDesignReview.independentEvidence',
      kind: 'boolean',
      default: false,
      description:
        'Independent evidence for the detailed design review. On: one extra session, paid usage on top of the review. Off (the default): no extra session starts; the reviewer can still run its own experiments.',
    });
    fetchMock.mockImplementation(() =>
      jsonReply(200, { data: view(evidence, { effective: true }) }),
    );
    renderView({
      scope: AT_REPO,
      settings: [
        view(evidence, { effective: true, source: { from: 'override', scope: AT_CUSTOMER } }),
      ],
    });
    const evidenceCard = card(evidence.key);
    expect(evidenceCard.getByText(/one extra session, paid usage/)).toBeTruthy();
    expect(evidenceCard.getByText(/can still run its own experiments/)).toBeTruthy();
    expect(evidenceCard.getByText('Default: false. True or false.')).toBeTruthy();
    expect(evidenceCard.getByText('In force here: true, from the customer Acme.')).toBeTruthy();
    expect(
      evidenceCard.getByText('Applies to change requests started after you save.'),
    ).toBeTruthy();
    expect(evidenceCard.queryByRole('button', { name: 'Reset' })).toBeNull();
    const field = screen.getByLabelText<HTMLSelectElement>(evidence.key);
    expect([...field.options].map((option) => option.text)).toEqual([
      'Inherit (true)',
      'true',
      'false',
    ]);
    await user.selectOptions(field, 'false');
    await user.click(evidenceCard.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.test/api/settings/${evidence.key}`);
    expect(JSON.parse(init.body as string)).toEqual({ scope: AT_REPO, value: false });
    expect(document.querySelector('li[data-setting*="doerFlow"]')).toBeNull();
  });

  it('says a value that is not a whole number under the field, without asking the api', async () => {
    const user = userEvent.setup();
    renderView();
    await user.type(screen.getByLabelText(MAX_DOES.key), '4.5');
    await user.click(card(MAX_DOES.key).getByRole('button', { name: 'Save' }));
    expect(card(MAX_DOES.key).getByRole('alert').textContent).toBe('A whole number.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText(MAX_DOES.key).getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the api’s refusal under the field', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() =>
      jsonReply(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          details: { problems: [{ field: 'value', message: 'At most 8.' }] },
        },
      }),
    );
    renderView();
    await user.type(screen.getByLabelText(MAX_DOES.key), '9');
    await user.click(card(MAX_DOES.key).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(card(MAX_DOES.key).getByRole('alert').textContent).toBe('At most 8.');
    });
    expect(refresh).not.toHaveBeenCalled();
    const described = screen.getByLabelText(MAX_DOES.key).getAttribute('aria-describedby') ?? '';
    expect(described).toContain('-problem');
  });

  it('offers Reset only where an override is stored here, and resets at this scope', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() => jsonReply(200, { data: view(MAX_DOES) }));
    renderView({
      scope: AT_REPO,
      settings: [
        view(MAX_DOES, {
          local: { value: 5, changedBy: 'bob', changedAt: '2026-10-10T10:00:00Z' },
          effective: 5,
          source: { from: 'override', scope: AT_REPO },
        }),
        view(RATIO),
      ],
    });
    expect(card(RATIO.key).queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(card(MAX_DOES.key).getByText(/Saved here by bob/)).toBeTruthy();
    await user.click(card(MAX_DOES.key).getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://api.test/api/settings/planning.step.maxDoesEntries?level=repository&id=${REPO}`,
    );
    expect(init.method).toBe('DELETE');
  });

  it('says an override stored here that the setting now refuses is ignored', () => {
    renderView({
      settings: [
        view(MAX_DOES, {
          local: { value: 12, changedBy: 'bob', changedAt: '2026-10-10T10:00:00Z' },
          effective: 4,
          source: { from: 'default' },
        }),
      ],
    });
    expect(
      card(MAX_DOES.key).getByText(
        'The value saved here (12) is not one this setting accepts now, so it is ignored.',
      ),
    ).toBeTruthy();
  });

  it('loads the history when it is opened', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() =>
      jsonReply(200, {
        data: [
          {
            key: MAX_DOES.key,
            scope: AT_CUSTOMER,
            before: 5,
            after: 6,
            changedBy: 'alice',
            changedAt: '2026-10-10T11:00:00Z',
          },
          {
            key: 'planning.maxDoes',
            scope: GLOBAL,
            before: null,
            after: 5,
            changedBy: 'bob',
            changedAt: '2026-10-09T11:00:00Z',
          },
        ],
      }),
    );
    renderView();
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(card(MAX_DOES.key).getByText('History'));
    const list = await screen.findByRole('list', { name: `${MAX_DOES.key} history` });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('alice');
    expect(rows[0]?.textContent).toContain('customer Acme');
    expect(rows[0]?.textContent).toContain('5 → 6');
    expect(rows[1]?.textContent).toContain('no override → 5');
    expect(rows[1]?.textContent).toContain('as planning.maxDoes');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://api.test/api/settings/planning.step.maxDoesEntries/history?limit=50',
    );
  });

  it('lists the overrides nothing resolves', () => {
    renderView({
      unresolved: [
        {
          key: 'planning.gone',
          scope: AT_CUSTOMER,
          value: 3,
          changedBy: 'alice',
          changedAt: '2026-10-10T10:00:00Z',
          reason: 'undeclared',
        },
      ],
    });
    const notice = screen.getByRole('status', { name: 'Overrides nothing resolves' });
    expect(notice.textContent).toContain('planning.gone');
    expect(notice.textContent).toContain('customer Acme');
    expect(notice.textContent).toContain('no setting declares this key');
  });

  it('switches scope through the URL: the customer from the header, a repository by id', async () => {
    const user = userEvent.setup();
    renderView();
    const picker = screen.getByLabelText('Scope');
    await user.selectOptions(picker, `customer:${CUSTOMER}`);
    expect(push).toHaveBeenLastCalledWith('/settings?level=customer');
    await user.selectOptions(picker, `repository:${REPO}`);
    expect(push).toHaveBeenLastCalledWith(`/settings?level=repository&id=${REPO}`);
  });
});
