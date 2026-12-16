import { describe, expect, it, vi } from 'vitest';
import { resolveEvidenceBudget } from '../../../src/agent-execution/core/domain/execution-budget.js';
import { AskPolicyService, askPolicyView } from '../../../src/models/core/ask/AskPolicyService.js';
import { ASK_DECLARATIONS } from '../../../src/models/core/ask/declarations.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { CompletionCapabilities } from '../../../src/models/core/ask/ports/CompletionResolver.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

function fixture(capabilities: Partial<CompletionCapabilities> = {}) {
  const entry = fakeEntry({
    id: 'primary',
    providerId: 'provider',
    servedName: 'first',
    label: 'first',
    family: null,
    contextWindow: null,
  });
  const fallback = fakeEntry({
    id: 'fallback',
    providerId: 'provider',
    servedName: 'next',
    label: 'next',
    family: null,
    contextWindow: null,
  });
  const uses = new FakeModelUses([entry, fallback]);
  const completion = new FakeModelCompletion(
    new Map([
      ['provider', { billed: true, capabilities: { wire: 'chat_completions' } }],
      ['agent', { billed: false, tools: true, capabilities }],
    ]),
  );
  const policy = new AskPolicyService({
    uses,
    resolver: completion,
    defaultModel: () => 'provider/default',
  });
  return { uses, completion, policy };
}

describe('Ask purpose policy', () => {
  it.each(
    ASK_DECLARATIONS,
  )('$name has the same provider choice at configuration and execution', async (declaration) => {
    const { policy } = fixture();
    const configured = policy.providerChoiceProblem(declaration.name, true);
    const runtime = await policy.execution(declaration.name, 'provider/first');
    expect(configured === null).toBe(runtime.ok);
    expect(askPolicyView(declaration.name)).toEqual({
      selection: declaration.selection,
      evidenceTools: declaration.requirements.evidenceTools,
    });
    expect((await policy.selection(declaration.name)).refs).toEqual([
      declaration.selection === 'assigned' ? 'agent/ask' : 'provider/default',
    ]);
  });

  it('migrates a provider-configured impact question to its capable assignment without using provider choices', async () => {
    const { policy, uses, completion } = fixture();
    await uses.set(
      'ask.change_impact',
      { entryId: 'primary', fallbackEntryIds: ['fallback'] },
      'owner',
    );
    expect(await policy.selection('change_impact')).toEqual({
      from: 'assigned',
      refs: ['agent/ask'],
    });
    expect(await policy.configurationView('change_impact')).toMatchObject({
      selection: 'assigned',
      evidenceTools: true,
    });
    expect(await policy.execution('change_impact', 'provider/first')).toMatchObject({
      ok: false,
      failure: 'evidence_unservable',
    });
    expect(await policy.execution('change_impact', 'agent/ask')).toMatchObject({ ok: true });
    expect((await uses.read('ask.change_impact'))?.fallbackEntryIds).toEqual(['fallback']);
    expect(completion.requests).toEqual([]);
  });

  it('refuses a migrated assignment when retained configuration is unread or aborted', async () => {
    const { policy, uses, completion } = fixture();
    const prepare = vi.spyOn(completion, 'prepare');
    uses.beforeGet = () => Promise.reject(new Error('private database failure'));
    const selected = await policy.selection('change_impact');
    expect(selected).toMatchObject({ from: 'unread', refs: [] });
    expect(policy.forQuestion('change_impact', selected)).toBe(selected);
    expect(await policy.configurationView('change_impact')).toMatchObject({
      refusal: 'The retained model-use configuration could not be read; no execution is selected.',
    });
    expect(await policy.selection('change_impact', AbortSignal.abort())).toMatchObject({
      from: 'unread',
      refs: [],
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('pins configured fallback ordering and never appends a default to that chain', async () => {
    const { policy, uses } = fixture();
    await uses.set(
      'ask.similar_work',
      { entryId: 'primary', fallbackEntryIds: ['fallback'] },
      'person',
    );
    expect(await policy.selection('similar_work')).toEqual({
      from: 'use',
      refs: ['provider/first', 'provider/next'],
    });
  });

  it('unread or aborted configuration cannot silently fall back', async () => {
    const { policy, uses } = fixture();
    uses.beforeGet = () => Promise.reject(new Error('configuration down'));
    const unread = await policy.selection('similar_work');
    expect(unread).toMatchObject({ from: 'unread', refs: [] });
    expect(policy.forQuestion('evidence_summary', unread)).toBe(unread);
    const signal = AbortSignal.abort();
    expect(await policy.selection('similar_work', signal)).toMatchObject({
      from: 'unread',
      refs: [],
    });
    expect(await policy.selection('evidence_summary', signal)).toEqual({
      from: 'assigned',
      refs: ['agent/ask'],
    });
  });

  it.each([
    { evidenceTools: false },
    { restrictedTools: false },
    { disabledProjectSettings: false },
    { dataOnlyTools: false },
  ])('refuses an assigned route whose actual execution lacks %j', async (capabilities) => {
    const { policy, completion } = fixture(capabilities);
    expect(await policy.execution('evidence_summary', 'agent/ask')).toMatchObject({
      ok: false,
      failure: 'evidence_unservable',
    });
    expect(completion.requests).toEqual([]);
  });

  it('allows trusted in-memory evidence on a checked harness and refuses read-capable tools without a copy', async () => {
    const { policy } = fixture({ readOnly: 'checked' });
    expect(
      await policy.execution('evidence_summary', 'agent/ask', { evidence: true, dataOnly: true }),
    ).toMatchObject({ ok: true });
    expect(
      await policy.execution('evidence_summary', 'agent/ask', { evidence: true, dataOnly: false }),
    ).toMatchObject({ ok: false, failure: 'evidence_unservable' });
  });

  it('validates explicit overrides by capability and accepted protocol', async () => {
    const { policy } = fixture();
    expect(await policy.execution('similar_work', 'provider/override')).toMatchObject({ ok: true });
    expect(await policy.execution('evidence_summary', 'provider/override')).toMatchObject({
      ok: false,
      failure: 'evidence_unservable',
    });
    const unsupported = new AskPolicyService({
      uses: new FakeModelUses(),
      defaultModel: () => null,
      resolver: new FakeModelCompletion(
        new Map([['decision', { billed: false, capabilities: { wire: 'system_one' } }]]),
      ),
    });
    expect(await unsupported.execution('similar_work', 'decision/model')).toMatchObject({
      ok: false,
      failure: 'route_unsupported',
    });
  });
  it('describes the same effective ceiling/context in configuration and runtime without loading evidence', async () => {
    const { policy, completion } = fixture();
    const config = await policy.configurationView('evidence_summary');
    const resolved = await policy.execution('evidence_summary', 'agent/ask');
    if (!resolved.ok) throw new Error(resolved.why);
    const budget = resolveEvidenceBudget(
      {
        requiredReadTurns: 2,
        requiredWireBytes: 500,
        toolDefinitionBytes: 300,
        initialPromptBytes: 1000,
        maxOutputTokens: 600,
      },
      resolved.execution.limits ?? [],
      {
        unit: resolved.execution.capabilities.turnCapUnit,
        contextWindow: resolved.execution.capabilities.contextWindow,
      },
    );
    if (!budget.ok) throw new Error(budget.detail);
    expect(config?.supportPolicy).toEqual(resolved.supportPolicy);
    expect(resolved.supportPolicy).toMatchObject({
      id: budget.budget.policy,
      maxTurns: budget.budget.hardLimit,
      contextTokens: budget.budget.contextTokens,
    });
    expect(completion.requests).toEqual([]);
  });
});
