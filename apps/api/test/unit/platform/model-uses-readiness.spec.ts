// The `model_uses` readiness check (_plans/dispatcher-keeps-work-moving.md 1.1, 1.4, 1.5): a
// required model use that resolves to nothing — no entry, no URL, a provider that does not answer
// its probe — or whose recent questions all failed fails it, naming the use and why; a Decide use
// with no route is an informational line and fails nothing. The deploy's verify reads the first
// kind back out of the detail (`unresolvedRequiredUses`, 1.6).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AskPolicyService } from '../../../src/models/core/ask/AskPolicyService.js';
import { askResolution, configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { AskOutcome } from '../../../src/models/core/ask/types.js';
import { type ModelUseDeclaration, modelUse } from '../../../src/models/core/model-uses/catalog.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../src/models/core/ports/ModelUses.port.js';
import {
  HISTORY_WINDOW,
  ModelUsesReadinessCheck,
  unresolvedRequiredUses,
} from '../../../src/platform/core/health/ModelUsesReadinessCheck.js';
import { ProvidersReadinessCheck } from '../../../src/platform/core/health/ProvidersReadinessCheck.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { FakeProviderProbe } from '../../../src/shared/core/ports/__fakes__/FakeProviderProbe.js';
import {
  type FakeProvider,
  FakeProviderRegistry,
  fakeEntry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const SPLASH: FakeProvider = {
  id: 'splash',
  kind: 'openai_compatible',
  baseURL: 'http://mac01.test:11500/v1',
};
const TYPESAFE_NO_URL: FakeProvider = { id: 'typesafe', kind: 'openai_compatible', baseURL: null };

const QWEN = fakeEntry({
  id: 'e-qwen',
  providerId: 'splash',
  servedName: 'incoai/Qwen3.8-27B-Splash',
  label: 'Qwen',
  family: 'qwen',
  contextWindow: null,
});
const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev',
  family: 'jev',
  contextWindow: null,
});

function declared(id: string): ModelUseDeclaration {
  const use = modelUse(id);
  if (use === null) throw new Error(`no model use ${id} in the catalog`);
  return use;
}
const CONFIGURED_ASK = declared('ask.similar_work');
const PARK_TRIAGE = declared('decide.park_triage');
// A required Ask use whose purpose names no model of its own: it falls through to ROGO_ASK_MODEL.
const UNSET = { ...declared('ask.review_follow_up_summary'), required: true };

interface World {
  providers?: readonly FakeProvider[];
  // use id → entry id
  choices?: Readonly<Record<string, string>>;
  probe?: FakeProviderProbe;
  askLog?: FakeAskLog;
  uses?: readonly ModelUseDeclaration[];
  hostsTools?: (route: string) => boolean;
}

function eligibility(hostsTools: (route: string) => boolean = (route) => route === 'agent') {
  const policy = new AskPolicyService({
    uses: new FakeModelUses(),
    defaultModel: () => null,
    resolver: {
      prepare: (target) =>
        new FakeModelCompletion(
          new Map([
            [
              target.route,
              {
                billed: false,
                tools: hostsTools(target.route),
                capabilities: { selection: target.route === 'agent' ? 'assigned' : 'configured' },
              },
            ],
          ]),
        ).prepare(target),
    },
  });
  return (purpose: string, ref: string) => policy.execution(purpose, ref);
}

function checkOver(world: World = {}): ModelUsesReadinessCheck {
  const modelUses = new FakeModelUses([QWEN, JEV]);
  for (const [useId, entryId] of Object.entries(world.choices ?? {})) {
    void modelUses.set(useId, { entryId, fallbackEntryIds: [] }, 'seed');
  }
  // `askResolution` reads the registered port, as it does in the api.
  registerModelUses(modelUses);
  const providers = new ProvidersReadinessCheck({
    registry: new FakeProviderRegistry({ providers: world.providers ?? [SPLASH] }),
    probe: world.probe ?? new FakeProviderProbe(),
    discovery: { keySet: () => true },
    env: {},
  });
  const askLog = world.askLog ?? new FakeAskLog();
  return new ModelUsesReadinessCheck({
    askResolution,
    askExecution: eligibility(world.hostsTools),
    modelUses,
    providerReady: (id) => providers.readiness(id),
    askLog,
    uses: world.uses ?? [CONFIGURED_ASK],
  });
}

// `count` questions of `purpose` ending `outcome`, one a day from `from`.
async function asked(
  log: FakeAskLog,
  purpose: string,
  outcome: AskOutcome,
  count: number,
  from: Date,
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    const at = new Date(from.getTime() + i * 86_400_000);
    log.clock = () => at;
    await log.record({
      id: `ask-${purpose}-${String(log.rows.length)}`,
      purpose,
      model: '',
      provider: null,
      modelEntryId: null,
      clientId: null,
      customerId: null,
      repositoryId: null,
      changeRequestId: null,
      outcome,
      repairs: 0,
      tokensInput: 0,
      tokensOutput: 0,
      durationMs: 1,
      costUsd: null,
      correlationId: null,
      prompt: null,
      reply: null,
      schemaErrors: null,
      toolCalls: null,
      partsRead: null,
    });
  }
}

describe('ModelUsesReadinessCheck', () => {
  beforeEach(() => {
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
  });
  afterEach(() => {
    resetModelUses();
  });

  it('is the non-blocking `model_uses` check', () => {
    const check = checkOver();
    expect(check.id).toBe('model_uses');
    expect(check.blocking).toBe(false);
  });

  it('passes when every required use answers on a ready provider, naming the ref', async () => {
    const outcome = await checkOver({ choices: { 'ask.similar_work': 'e-qwen' } }).run();
    expect(outcome).toEqual({
      passed: true,
      detail: 'ask.similar_work: answers on splash/incoai/Qwen3.8-27B-Splash',
    });
    expect(unresolvedRequiredUses(outcome)).toEqual([]);
  });

  it('fails on a required use with no entry, no purpose model and no ROGO_ASK_MODEL', async () => {
    const outcome = await checkOver({ uses: [UNSET] }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      "required ask.review_follow_up_summary resolves to nothing — agent/ask: no provider row 'agent'",
    );
    expect(outcome.fix).toEqual({ label: 'Model uses', href: '/model-uses' });
    expect(unresolvedRequiredUses(outcome)).toEqual(['ask.review_follow_up_summary']);
  });

  it('fails on a required use whose provider has no URL on this box', async () => {
    const outcome = await checkOver({
      providers: [{ ...SPLASH, baseURL: null }],
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'required ask.similar_work resolves to nothing — splash/incoai/Qwen3.8-27B-Splash: no URL on this box — set it on the Providers page',
    );
  });

  it('fails on a required use whose provider does not answer its probe', async () => {
    const probe = new FakeProviderProbe();
    probe.answers.set('splash', {
      ok: false,
      reason: 'fetch failed (connect ECONNREFUSED)',
      errorClass: 'unreachable',
    });
    const outcome = await checkOver({ probe, choices: { 'ask.similar_work': 'e-qwen' } }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'required ask.similar_work resolves to nothing — splash/incoai/Qwen3.8-27B-Splash: does not answer its probe (unreachable — fetch failed (connect ECONNREFUSED))',
    );
    expect(unresolvedRequiredUses(outcome)).toEqual(['ask.similar_work']);
  });

  it('fails on a required use whose model use cannot be read', async () => {
    const check = checkOver({ choices: { 'ask.similar_work': 'e-qwen' } });
    const unreadable = new FakeModelUses();
    unreadable.beforeGet = () => Promise.reject(new Error('relation "model_uses" does not exist'));
    registerModelUses(unreadable);
    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'required ask.similar_work resolves to nothing — the use could not be read (relation "model_uses" does not exist)',
    );
  });

  it(`fails on a required purpose whose last ${String(HISTORY_WINDOW)} questions never succeeded, with the count and since when — and the deploy's verify does not read that as unresolved`, async () => {
    const log = new FakeAskLog();
    await asked(log, 'similar_work', 'ok', 1, new Date('2026-10-01T00:00:00Z'));
    await asked(log, 'similar_work', 'timeout', 3, new Date('2026-10-08T00:00:00Z'));
    await asked(log, 'similar_work', 'failed', 2, new Date('2026-10-11T00:00:00Z'));
    const outcome = await checkOver({
      askLog: log,
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'required ask.similar_work never succeeded — its last 5 questions ended failed ×2, timeout ×3, since 2026-10-08T00:00:00.000Z; ' +
        'ask.similar_work: answers on splash/incoai/Qwen3.8-27B-Splash',
    );
    expect(unresolvedRequiredUses(outcome)).toEqual([]);
  });

  it(`gives no verdict from fewer than ${String(HISTORY_WINDOW)} questions, or from a window with one ok`, async () => {
    const few = new FakeAskLog();
    await asked(
      few,
      'similar_work',
      'no_model',
      HISTORY_WINDOW - 1,
      new Date('2026-10-08T00:00:00Z'),
    );
    const fewOutcome = await checkOver({
      askLog: few,
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(fewOutcome.passed).toBe(true);

    const oneOk = new FakeAskLog();
    await asked(
      oneOk,
      'similar_work',
      'no_model',
      HISTORY_WINDOW - 1,
      new Date('2026-10-08T00:00:00Z'),
    );
    await asked(oneOk, 'similar_work', 'ok', 1, new Date('2026-10-20T00:00:00Z'));
    const okOutcome = await checkOver({
      askLog: oneOk,
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(okOutcome.passed).toBe(true);
  });

  it('does not fail a route that resolves now on the no_model questions from before it did', async () => {
    const log = new FakeAskLog();
    await asked(log, 'similar_work', 'no_model', HISTORY_WINDOW, new Date('2026-10-09T00:00:00Z'));
    const outcome = await checkOver({
      askLog: log,
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toBe('ask.similar_work: answers on splash/incoai/Qwen3.8-27B-Splash');
  });

  it(`counts only the questions after the newest no_model: ${String(HISTORY_WINDOW)} failures since it still fail`, async () => {
    const log = new FakeAskLog();
    await asked(log, 'similar_work', 'no_model', 2, new Date('2026-10-01T00:00:00Z'));
    await asked(log, 'similar_work', 'failed', HISTORY_WINDOW, new Date('2026-10-10T00:00:00Z'));
    const outcome = await checkOver({
      askLog: log,
      choices: { 'ask.similar_work': 'e-qwen' },
    }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain(
      `required ask.similar_work never succeeded — its last ${String(HISTORY_WINDOW)} questions ended failed ×${String(HISTORY_WINDOW)}, since 2026-10-10T00:00:00.000Z`,
    );
  });

  it('lists a Decide use with no route as informational and fails nothing', async () => {
    const outcome = await checkOver({
      providers: [SPLASH, TYPESAFE_NO_URL],
      choices: { 'ask.similar_work': 'e-qwen', 'decide.park_triage': 'e-jev' },
      uses: [CONFIGURED_ASK, PARK_TRIAGE],
    }).run();
    expect(outcome).toEqual({
      passed: true,
      detail:
        'ask.similar_work: answers on splash/incoai/Qwen3.8-27B-Splash; ' +
        'decide.park_triage (not required): resolves to nothing — typesafe/jev-1.13.0: no URL on this box — set it on the Providers page',
    });
  });

  it('a Decide use with nothing chosen fails nothing either', async () => {
    const outcome = await checkOver({
      choices: { 'ask.similar_work': 'e-qwen' },
      uses: [CONFIGURED_ASK, PARK_TRIAGE],
    }).run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toContain(
      'decide.park_triage (not required): resolves to nothing — no entry on the Model uses page',
    );
  });

  it('falls through to ROGO_ASK_MODEL and names a missing provider row', async () => {
    configureAsk({ defaultModel: 'vllm/some-model', timeoutMs: 1000, captureContent: false });
    const outcome = await checkOver({ uses: [UNSET] }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      "required ask.review_follow_up_summary resolves to nothing — vllm/some-model: no provider row 'vllm'",
    );
  });

  it('does not degrade readiness on failures of the retired overlap model', async () => {
    const log = new FakeAskLog();
    await asked(
      log,
      'evidence_summary',
      'failed',
      HISTORY_WINDOW,
      new Date('2026-11-12T00:35:09.900Z'),
    );
    const outcome = await checkOver({
      uses: [declared('ask.evidence_summary')],
      askLog: log,
      hostsTools: () => false,
    }).run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).not.toContain('never succeeded');
    expect(unresolvedRequiredUses(outcome)).toEqual([]);
  });

  it('uses resolved assignment capabilities regardless of provider readiness', async () => {
    const use = declared('ask.change_impact');
    configureAsk({ defaultModel: 'splash/provider', timeoutMs: 1000, captureContent: false });
    const missingTools = await checkOver({ uses: [use], hostsTools: () => false }).run();
    expect(missingTools.passed).toBe(false);
    expect(missingTools.detail).toContain('needs evidence tools');
    expect(unresolvedRequiredUses(missingTools)).toEqual(['ask.change_impact']);
    const check = new ModelUsesReadinessCheck({
      askResolution: () => Promise.resolve({ from: 'use', refs: ['splash/provider'] }),
      askExecution: eligibility(() => false),
      modelUses: new FakeModelUses(),
      providerReady: () => Promise.resolve({ ready: true }),
      askLog: new FakeAskLog(),
      uses: [use],
    });
    expect((await check.run()).detail).toContain('provider models cannot be selected');
    const served = new ModelUsesReadinessCheck({
      askResolution,
      askExecution: eligibility(),
      modelUses: new FakeModelUses(),
      providerReady: () => Promise.resolve({ ready: true }),
      askLog: new FakeAskLog(),
      uses: [use],
    });
    expect(await served.run()).toMatchObject({
      passed: true,
      detail: expect.stringContaining('ask.change_impact: answers on agent/ask'),
    });
  });

  it('reports unread execution capabilities through the unresolved-use contract', async () => {
    const check = new ModelUsesReadinessCheck({
      askResolution: () => Promise.resolve({ from: 'assigned', refs: ['agent/ask'] }),
      askExecution: () => Promise.reject(new Error('assignment unread')),
      modelUses: new FakeModelUses(),
      providerReady: () => Promise.resolve({ ready: true }),
      askLog: new FakeAskLog(),
      uses: [declared('ask.change_impact')],
    });
    const outcome = await check.run();
    expect(unresolvedRequiredUses(outcome)).toEqual(['ask.change_impact']);
    expect(outcome.detail).toContain('assignment unread');
  });

  it('resolves migrated impact through the Ask assignment despite retained provider choices', async () => {
    const modelUses = new FakeModelUses([QWEN]);
    await modelUses.set('ask.change_impact', { entryId: QWEN.id, fallbackEntryIds: [] }, 'owner');
    registerModelUses(modelUses);
    const check = new ModelUsesReadinessCheck({
      askResolution,
      askExecution: eligibility(),
      modelUses,
      askLog: new FakeAskLog(),
      providerReady: (id) => {
        expect(id).toBe('agent');
        return Promise.resolve({ ready: true });
      },
      uses: [declared('ask.change_impact')],
    });
    const outcome = await check.run();
    expect(outcome).toMatchObject({ passed: true });
    expect(outcome.detail).toContain('ask.change_impact: answers on agent/ask');
    expect(outcome.detail).not.toContain('splash/');
  });

  it('reports a migrated impact assignment whose retained configuration cannot be read', async () => {
    const check = checkOver({ uses: [declared('ask.change_impact')] });
    const unread = new FakeModelUses();
    unread.beforeGet = () => Promise.reject(new Error('configuration unread'));
    registerModelUses(unread);
    expect(unresolvedRequiredUses(await check.run())).toEqual(['ask.change_impact']);
  });

  it('covers every use in the catalog by default', async () => {
    registerModelUses(new FakeModelUses());
    const check = new ModelUsesReadinessCheck({
      askResolution,
      askExecution: eligibility(),
      modelUses: new FakeModelUses(),
      providerReady: () => Promise.resolve({ ready: true }),
      askLog: new FakeAskLog(),
    });
    // With nothing named, the three required Ask purposes go to the `ask` assignment's agent.
    expect(unresolvedRequiredUses(await check.run())).toEqual([]);
    const noLogin = new ModelUsesReadinessCheck({
      askResolution,
      askExecution: eligibility(),
      modelUses: new FakeModelUses(),
      providerReady: (id) =>
        Promise.resolve(
          id === 'agent'
            ? {
                ready: false,
                why: 'no_row',
                says: 'no model agent is assigned to `ask`',
              }
            : { ready: true },
        ),
      askLog: new FakeAskLog(),
    });
    expect(
      unresolvedRequiredUses(await noLogin.run()).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['ask.change_impact', 'ask.similar_work', 'ask.suggest_functional_areas']);
  });
});
