// The Model uses routes (_plans/jev/jev-pilots-implementation.md 2.11, 2.14): every catalog use
// with its entry, fallbacks and route state on this box, what it may be set to, and a decide
// purpose's read-only mode and thresholds; a choice saved under the person who made it; every
// refusal a 422 naming its field, with nothing stored; Systems refused; and a model entry a use
// names refused a disable (409, naming the use). The review follow-up summary's Ask use (CR-12)
// is listed, set and refused through the same routes, on the text wires.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SEED_PROVIDERS, seedModelEntries } from '../../prisma/seed-agents.js';
import { configureDecide } from '../../src/change-requests/core/decide/decide.js';
import { TEXT_WIRES } from '../../src/models/core/model-uses/catalog.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import {
  type FakeModelEntry,
  type FakeProvider,
  type FakeProviderRegistry,
  fakeEntry,
  fakeProvider,
} from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const SYSTEM = { 'x-test-user': 'pm-client@clients' };

const JEV = '00000000-0000-4000-8000-000000000070';
const JEV_GW = '00000000-0000-4000-8000-000000000071';
const JEV_LOCAL = '00000000-0000-4000-8000-000000000072';
const JEV_OFF = '00000000-0000-4000-8000-000000000073';
const QWEN = '00000000-0000-4000-8000-000000000060';

const PROVIDERS: FakeProvider[] = [
  // Seeded with no URL, as every box but one with the env.
  { id: 'typesafe', kind: 'typesafe', baseURL: null, wire: 'system_one', keyed: true },
  // A URL, keyed, and this box has no key.
  {
    id: 'gateway',
    kind: 'typesafe',
    baseURL: 'https://gw.test/v1',
    wire: 'system_one',
    keyed: true,
  },
  // A URL and no key to take: ready.
  { id: 'local', kind: 'typesafe', baseURL: 'http://local.test/v1', wire: 'system_one' },
  { id: 'splash', kind: 'openai_compatible', baseURL: 'https://s.test/v1' },
];

const entry = (
  id: string,
  providerId: string,
  servedName: string,
  over: Partial<FakeModelEntry> = {},
) =>
  fakeEntry({
    id,
    providerId,
    servedName,
    label: servedName,
    family: 'jev',
    contextWindow: 64_000,
    ...over,
  });

const ENTRIES = [
  entry(JEV, 'typesafe', 'jev-1.13.0'),
  entry(JEV_GW, 'gateway', 'jev-1.13.0'),
  entry(JEV_LOCAL, 'local', 'system-one-local'),
  entry(JEV_OFF, 'local', 'jev-old', { disabled: true }),
  entry(QWEN, 'splash', 'qwen', { family: 'qwen' }),
];

function rows(): void {
  const registry = getProviderRegistry() as FakeProviderRegistry;
  registry.providers = PROVIDERS.map((p) => fakeProvider(p));
  registry.entries = ENTRIES;
}

interface UseBody {
  id: string;
  entry: { id: string; model: string; state: string } | null;
  fallbacks: { id: string; state: string }[];
  candidates: { id: string; model: string; state: string }[];
  decide: { mode: string; actListed: boolean; thresholdModels: string[] } | null;
  updatedBy: string | null;
}

describe('/api/model-uses', () => {
  let harness: TestHarness;
  const api = () => request(harness.app);

  beforeEach(() => {
    harness = buildTestApp();
    rows();
    configureDecide({
      timeoutMs: 1000,
      maxInFlight: 8,
      act: ['park_triage'],
      captureContent: false,
    });
  });
  afterEach(() => {
    resetAllPorts();
    configureDecide({ timeoutMs: 2000, maxInFlight: 8, act: [], captureContent: false });
  });

  it('refuses a provider entry or fallback for an evidence-tool use and permits clearing a stale choice', async () => {
    for (const body of [
      { entryId: QWEN, fallbackEntryIds: [] },
      { entryId: null, fallbackEntryIds: [QWEN] },
    ]) {
      const response = await api().put('/api/model-uses/ask.evidence_summary').set(auth).send(body);
      expect(response.status).toBe(422);
      expect(JSON.stringify(response.body)).toContain('needs evidence tools');
      expect(harness.modelUses.choices.get('ask.evidence_summary')).toBeUndefined();
    }
    const cleared = await api()
      .put('/api/model-uses/ask.evidence_summary')
      .set(auth)
      .send({ entryId: null, fallbackEntryIds: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({
      accepts: [],
      entry: null,
      candidates: [],
      askPolicy: { selection: 'assigned', evidenceTools: true },
    });
  });

  it('retains inactive impact provider choices as visible history and rejects new provider choices', async () => {
    await harness.modelUses.set(
      'ask.change_impact',
      { entryId: QWEN, fallbackEntryIds: [JEV] },
      'auth0|owner',
    );
    const previous = harness.modelUses.choices.get('ask.change_impact');
    if (previous === undefined) throw new Error('Missing historical choice');
    harness.modelUses.choices.set('ask.change_impact', {
      ...previous,
      inactiveReason: 'evidence_tools_required',
    });
    const res = await api().get('/api/model-uses').set(auth);
    expect(res.status).toBe(200);
    const impact = (res.body.data as Record<string, unknown>[]).find(
      (use) => use['id'] === 'ask.change_impact',
    );
    expect(impact).toMatchObject({
      inactiveReason: 'evidence_tools_required',
      updatedBy: 'auth0|owner',
      entry: { id: QWEN },
      fallbacks: [{ id: JEV }],
      candidates: [],
      askPolicy: { selection: 'assigned', evidenceTools: true },
    });
    expect(await harness.modelUses.get('ask.change_impact')).toEqual({
      entry: null,
      fallbacks: [],
      inactiveReason: 'evidence_tools_required',
    });
    const rejected = await api()
      .put('/api/model-uses/ask.change_impact')
      .set(auth)
      .send({ entryId: QWEN, fallbackEntryIds: [] });
    expect(rejected.status).toBe(422);
    expect(harness.modelUses.choices.get('ask.change_impact')).toEqual({
      ...previous,
      inactiveReason: 'evidence_tools_required',
    });
  });

  it('lists every use, each with what it may be set to and its route state here', async () => {
    const res = await api().get('/api/model-uses').set(auth);
    expect(res.status).toBe(200);
    const uses = res.body.data as (UseBody & Record<string, unknown>)[];
    expect(uses.map((u) => [u.id, u['consumerLabel'], u['label'], u['accepts']])).toEqual([
      ['decide.park_triage', 'Decision model', 'Park triage', ['system_one']],
      ['decide.gate_comment_addressed', 'Decision model', 'Review comment ledger', ['system_one']],
      ['decide.tool_call_guard', 'Decision model', 'Tool-call guard', ['system_one']],
      ['decide.provider_error_text', 'Decision model', 'Provider error as text', ['system_one']],
      ['decide.change_impact', 'Decision model', 'Change impact (shadow)', ['system_one']],
      ['ask.evidence_summary', 'Text model', 'Evidence summary', []],
      ['ask.change_impact', 'Text model', 'Change impact judge', []],
      ['ask.similar_work', 'Text model', 'Similar work', [...TEXT_WIRES]],
      [
        'ask.suggest_functional_areas',
        'Text model',
        'Functional area suggestions',
        [...TEXT_WIRES],
      ],
      ['ask.plan_fit_judge', 'Text model', 'Plan fit judge', [...TEXT_WIRES]],
      ['ask.review_follow_up_summary', 'Text model', 'Review follow-up summaries', [...TEXT_WIRES]],
      ['ask.repository_answer', 'Text model', 'Repository answer', []],
      ['ask.ticket_triage', 'Text model', 'Ticket triage', []],
    ]);
    const [park] = uses;
    expect(park).toMatchObject({ entry: null, fallbacks: [], updatedBy: null, updatedAt: null });
    // System One entries only, enabled ones, each with whether it can answer from this box.
    expect(park?.candidates.map((c) => [c.model, c.state])).toEqual([
      ['gateway/jev-1.13.0', 'no_key'],
      ['local/system-one-local', 'ready'],
      ['typesafe/jev-1.13.0', 'no_url'],
    ]);
    expect(uses.map((u) => u.decide)).toEqual([
      { mode: 'advise', actListed: true, thresholdModels: [] },
      { mode: 'shadow', actListed: false, thresholdModels: [] },
      { mode: 'shadow', actListed: false, thresholdModels: [] },
      { mode: 'shadow', actListed: false, thresholdModels: [] },
      { mode: 'shadow', actListed: false, thresholdModels: [] },
      // Ask uses carry no decide settings.
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    // The Ask use: text entries only, never System One, and nothing set.
    const summaries = uses.find((u) => u.id === 'ask.review_follow_up_summary');
    expect(summaries).toMatchObject({ entry: null, fallbacks: [], updatedBy: null });
    expect(summaries?.candidates.map((c) => c.model)).toEqual(['splash/qwen']);
  });

  it('saves a text model and a fallback for the review follow-up summary, and refuses System One', async () => {
    const saved = await api()
      .put('/api/model-uses/ask.review_follow_up_summary')
      .set(auth)
      .send({ entryId: QWEN, fallbackEntryIds: [] });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      id: 'ask.review_follow_up_summary',
      entry: { id: QWEN, model: 'splash/qwen' },
      updatedBy: 'tester',
    });
    expect(harness.modelUses.choices.get('ask.review_follow_up_summary')).toMatchObject({
      entryId: QWEN,
      by: 'tester',
    });

    const refused = await api()
      .put('/api/model-uses/ask.review_follow_up_summary')
      .set(auth)
      .send({ entryId: JEV, fallbackEntryIds: [] });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details.problems).toEqual([
      { field: 'entryId', message: expect.stringMatching(/speaks 'system_one'/) },
    ]);
    const refusedFallback = await api()
      .put('/api/model-uses/ask.review_follow_up_summary')
      .set(auth)
      .send({ entryId: QWEN, fallbackEntryIds: [JEV_LOCAL] });
    expect(refusedFallback.status).toBe(422);
    expect(refusedFallback.body.error.details.problems).toEqual([
      { field: 'fallbackEntryIds.0', message: expect.stringMatching(/speaks 'system_one'/) },
    ]);
    expect(harness.modelUses.choices.get('ask.review_follow_up_summary')?.entryId).toBe(QWEN);
  });

  it('saves a model and its fallbacks under the person who chose them', async () => {
    const res = await api()
      .put('/api/model-uses/decide.park_triage')
      .set(auth)
      .send({ entryId: JEV, fallbackEntryIds: [JEV_GW, JEV_LOCAL] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: 'decide.park_triage',
      entry: { id: JEV, model: 'typesafe/jev-1.13.0', state: 'no_url' },
      fallbacks: [
        { id: JEV_GW, state: 'no_key' },
        { id: JEV_LOCAL, state: 'ready' },
      ],
      updatedBy: 'tester',
    });
    expect(harness.modelUses.choices.get('decide.park_triage')).toMatchObject({
      entryId: JEV,
      fallbackEntryIds: [JEV_GW, JEV_LOCAL],
      by: 'tester',
    });
    // And it is what the list says from then on; clearing it is a choice too.
    const listed = await api().get('/api/model-uses').set(auth);
    expect((listed.body.data as UseBody[])[0]?.entry?.id).toBe(JEV);
    const cleared = await api()
      .put('/api/model-uses/decide.park_triage')
      .set(auth)
      .send({ entryId: null, fallbackEntryIds: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ entry: null, fallbacks: [] });
  });

  it('shows a disabled entry it was set to as disabled', async () => {
    await harness.modelUses.set(
      'decide.tool_call_guard',
      { entryId: JEV_OFF, fallbackEntryIds: [] },
      'auth0|ada',
    );
    const res = await api().get('/api/model-uses').set(auth);
    const guard = (res.body.data as UseBody[]).find((u) => u.id === 'decide.tool_call_guard');
    expect(guard?.entry).toMatchObject({ id: JEV_OFF, state: 'disabled' });
    expect(guard?.updatedBy).toBe('auth0|ada');
  });

  const refusals: [string, string, object, string, RegExp][] = [
    [
      'an unknown use',
      'decide.nope',
      { entryId: JEV, fallbackEntryIds: [] },
      'useId',
      /No model use is 'decide.nope'/,
    ],
    [
      'an entry that does not exist',
      'decide.park_triage',
      { entryId: '00000000-0000-4000-8000-0000000000ff', fallbackEntryIds: [] },
      'entryId',
      /No model entry has id/,
    ],
    [
      'a disabled entry',
      'decide.park_triage',
      { entryId: JEV_OFF, fallbackEntryIds: [] },
      'entryId',
      /is disabled/,
    ],
    [
      'an entry on a wire the use does not take',
      'decide.park_triage',
      { entryId: QWEN, fallbackEntryIds: [] },
      'entryId',
      /speaks 'chat_completions'; Park triage takes system_one only/,
    ],
    [
      'a fallback with no model',
      'decide.park_triage',
      { entryId: null, fallbackEntryIds: [JEV_GW] },
      'fallbackEntryIds',
      /needs a model to fall back from/,
    ],
    [
      'a fallback equal to the model',
      'decide.park_triage',
      { entryId: JEV, fallbackEntryIds: [JEV] },
      'fallbackEntryIds.0',
      /cannot be the model itself/,
    ],
    [
      'a fallback listed twice',
      'decide.park_triage',
      { entryId: JEV, fallbackEntryIds: [JEV_GW, JEV_GW] },
      'fallbackEntryIds.1',
      /listed twice/,
    ],
    [
      'more than two fallbacks',
      'decide.park_triage',
      { entryId: JEV, fallbackEntryIds: [JEV_GW, JEV_LOCAL, QWEN] },
      'fallbackEntryIds',
      /At most 2 fallbacks; 3 were sent/,
    ],
    [
      'a fallback on another wire',
      'decide.park_triage',
      { entryId: JEV, fallbackEntryIds: [QWEN] },
      'fallbackEntryIds.0',
      /speaks 'chat_completions'/,
    ],
  ];
  for (const [what, useId, body, field, message] of refusals) {
    it(`refuses ${what}: 422 naming ${field}, nothing stored`, async () => {
      const res = await api().put(`/api/model-uses/${useId}`).set(auth).send(body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details.problems).toEqual([
        { field, message: expect.stringMatching(message) },
      ]);
      expect(harness.modelUses.choices.size).toBe(0);
    });
  }

  it('refuses every System, reading or writing', async () => {
    expect((await api().get('/api/model-uses').set(SYSTEM)).status).toBe(403);
    const put = await api()
      .put('/api/model-uses/decide.park_triage')
      .set(SYSTEM)
      .send({ entryId: JEV, fallbackEntryIds: [] });
    expect(put.status).toBe(403);
    const askPut = await api()
      .put('/api/model-uses/ask.review_follow_up_summary')
      .set(SYSTEM)
      .send({ entryId: QWEN, fallbackEntryIds: [] });
    expect(askPut.status).toBe(403);
    expect(harness.modelUses.choices.size).toBe(0);
  });
});

describe('disabling a model entry a model use names', () => {
  let harness: TestHarness;
  const api = () => request(harness.app);

  beforeEach(() => {
    harness = buildTestApp();
    rows();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('is refused 409, naming the use, as its model or as a fallback', async () => {
    await harness.modelUses.set(
      'decide.park_triage',
      { entryId: JEV, fallbackEntryIds: [JEV_GW] },
      't',
    );
    for (const id of [JEV, JEV_GW]) {
      const res = await api().patch(`/api/model-entries/${id}`).set(auth).send({ disabled: true });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(/is the model or a fallback of decide\.park_triage/);
    }
    expect(
      (getProviderRegistry() as FakeProviderRegistry).entries
        .filter((e) => e.disabled)
        .map((e) => e.id),
    ).toEqual([JEV_OFF]);
  });

  it('goes through for an entry no use names, and for any other edit of a named one', async () => {
    await harness.modelUses.set('decide.park_triage', { entryId: JEV, fallbackEntryIds: [] }, 't');
    expect(
      (await api().patch(`/api/model-entries/${JEV_LOCAL}`).set(auth).send({ disabled: true }))
        .status,
    ).toBe(200);
    expect(
      (await api().patch(`/api/model-entries/${JEV}`).set(auth).send({ label: 'Jev' })).status,
    ).toBe(200);
  });
});

// Phase 0 baseline of _plans/jev/jev-openrouter-and-fallback.md (0.1): what a decide use may be set
// to on the seeded rows, cut to today's seeded entry ids — Jev on TypeSafe alone, never a chat
// entry. Phase 2 seeds three OpenRouter System One entries (`…0074`–`…0076`), which
// are candidates there; the cut leaves them out, so this row holds after it. The fixtures above
// (`…0071`–`…0073`) are not loaded here.
const TODAY_SEEDED_ENTRY_IDS = [
  '00000000-0000-4000-8000-000000000050', // openrouter/@preset/rogo-qwen3-8-flash
  '00000000-0000-4000-8000-000000000051', // openrouter/@preset/rogo-deepseek-v4-flash
  QWEN, // splash/incoai/Qwen3.8-27B-Splash
  JEV, // typesafe/jev-1.13.0
];

describe("a decide use's candidates on the seeded rows, as today (Phase 0 baseline)", () => {
  let harness: TestHarness;
  const api = () => request(harness.app);

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it("cut to today's entry ids, Jev on TypeSafe alone", async () => {
    const registry = getProviderRegistry() as FakeProviderRegistry;
    // As the seed writes them: no URL, a URL being per box.
    registry.providers = SEED_PROVIDERS.map((p) => fakeProvider({ ...p, baseURL: null }));
    registry.entries = seedModelEntries().map((e) => fakeEntry(e));
    // The cut names entries the seed writes, so it is not empty by accident.
    expect(registry.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(TODAY_SEEDED_ENTRY_IDS),
    );

    const res = await api().get('/api/model-uses').set(auth);
    expect(res.status).toBe(200);
    const cut = (res.body.data as UseBody[]).map((use) => [
      use.id,
      use.candidates
        .filter((c) => TODAY_SEEDED_ENTRY_IDS.includes(c.id))
        .map((c) => [c.id, c.model]),
    ]);
    expect(cut).toEqual([
      ['decide.park_triage', [[JEV, 'typesafe/jev-1.13.0']]],
      ['decide.gate_comment_addressed', [[JEV, 'typesafe/jev-1.13.0']]],
      ['decide.tool_call_guard', [[JEV, 'typesafe/jev-1.13.0']]],
      ['decide.provider_error_text', [[JEV, 'typesafe/jev-1.13.0']]],
      ['decide.change_impact', [[JEV, 'typesafe/jev-1.13.0']]],
      ['ask.evidence_summary', []],
      ['ask.change_impact', []],
      // Other Ask uses take the text entries, never Jev.
      ...[
        'ask.similar_work',
        'ask.suggest_functional_areas',
        'ask.plan_fit_judge',
        'ask.review_follow_up_summary',
      ].map((id) => [
        id,
        [
          ['00000000-0000-4000-8000-000000000051', 'openrouter/@preset/rogo-deepseek-v4-flash'],
          ['00000000-0000-4000-8000-000000000050', 'openrouter/@preset/rogo-qwen3-8-flash'],
          [QWEN, 'splash/incoai/Qwen3.8-27B-Splash'],
        ],
      ]),
      ['ask.repository_answer', []],
      ['ask.ticket_triage', []],
    ]);
  });
});
