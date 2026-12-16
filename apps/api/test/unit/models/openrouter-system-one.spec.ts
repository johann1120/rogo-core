// The System One adapter on an `openrouter` route, against a stub OpenRouter on 127.0.0.1
// (_plans/jev/jev-openrouter-and-fallback.md 1.3, 1.7). An entry on wire `system_one` under the
// provider's `/api/v1` URL posts to `/api/v1/systemone` with the OpenRouter key as a bearer and its
// served name (`typesafe/jev-1.13`) as the model. Every OpenRouter answer kept in
// `test/fixtures/decide/system-one/openrouter.*.json` — the TypeSafe SDK guide's documented one, and
// the operator's recorded one once Final verification 2 adds it — is read back with the dated model
// as the version and what OpenRouter billed (`usage.cost`) as the cost. A 429, malformed JSON and
// a wrong question id fail as on TypeSafe.

import { readdirSync, readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { DecisionQuestion } from '../../../src/change-requests/core/decide/types.js';
import type { WireQuestion } from '../../../src/change-requests/core/decide/wire.js';
import { SystemOneDecisionModel } from '../../../src/models/infrastructure/providers/system-one/SystemOneDecisionModel.js';
import {
  type FakeModelEntry,
  FakeProviderRegistry,
  fakeEntry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { closeLoopbackServers } from '../../_helpers/loopback.js';
import {
  type Answerer,
  type SystemOneStub,
  systemOneStub,
} from '../../_helpers/system-one-stub.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/decide/system-one',
);

// One OpenRouter answer kept: where it came from, the request it answered, and the answer as sent.
interface Fixture {
  readonly source: string;
  readonly request: { readonly questions: Record<string, WireQuestion> };
  readonly response: {
    readonly model: string;
    readonly answers: Record<string, unknown>;
    readonly usage: {
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly cost: number;
    };
  };
}

function fixture(name: string): Fixture {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Fixture;
}

const ANSWERS_KEPT = readdirSync(FIXTURES)
  .filter((name) => name.startsWith('openrouter.') && name.endsWith('.json'))
  .toSorted((a, b) => a.localeCompare(b));

const GUIDE = fixture('openrouter.typesafe-sdk-guide.json');

// A question as Decide states it, from the wire question a fixture's request sent.
function questionOf(id: string, wire: WireQuestion): DecisionQuestion {
  switch (wire.type) {
    case 'choice': {
      const options = Object.entries(wire.criteria).map(([key, criterion]) => ({ key, criterion }));
      return { id, kind: 'choice', instructions: wire.instructions, options };
    }
    case 'score': {
      return { id, kind: 'score', instructions: wire.instructions, levels: wire.criteria };
    }
    case 'noul': {
      if (wire.criteria === undefined) return { id, kind: 'noul', instructions: wire.instructions };
      const { true: yes, false: no } = wire.criteria;
      return {
        id,
        kind: 'noul',
        instructions: wire.instructions,
        criteria: { yes, ...(no !== undefined && { no }) },
      };
    }
  }
}

function questionsOf(kept: Fixture): DecisionQuestion[] {
  return Object.entries(kept.request.questions).map(([id, wire]) => questionOf(id, wire));
}

// `body` sent as OpenRouter sends it.
function serving(body: unknown): Answerer {
  return (_, res: ServerResponse) => {
    res.setHeader('content-type', 'application/json');
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
}

const KEY = 'or-key';
const KEYED: NodeJS.ProcessEnv = { ROGO_PROVIDER_OPENROUTER_KEY: KEY };

// OpenRouter's Jev as plan 2.1 seeds it: the alias, on wire `system_one` under a chat provider.
const JEV: FakeModelEntry = {
  id: 'e-or-jev',
  providerId: 'openrouter',
  servedName: 'typesafe/jev-1.13',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 32_000,
  wire: 'system_one',
};

function adapterOver(base: string, env: NodeJS.ProcessEnv = KEYED, entry: FakeModelEntry = JEV) {
  const registry = new FakeProviderRegistry({
    providers: [
      {
        id: 'openrouter',
        kind: 'openrouter',
        baseURL: `${base}/api/v1`,
        wire: 'chat_completions',
        keyed: true,
      },
    ],
    entries: [entry],
  });
  return new SystemOneDecisionModel({ registry, env });
}

const call = (
  adapter: SystemOneDecisionModel,
  questions: DecisionQuestion[] = questionsOf(GUIDE),
  entry: FakeModelEntry = JEV,
) =>
  adapter.decide({
    model: fakeEntry(entry),
    state: { ticket: 'I was charged twice for my subscription.' },
    questions,
    signal: AbortSignal.timeout(2000),
  });

describe('System One on OpenRouter', () => {
  let server: SystemOneStub;

  beforeEach(() => {
    server = systemOneStub(KEY, serving(GUIDE.response));
  });
  afterEach(() => {
    closeLoopbackServers();
  });

  it('posts to /api/v1/systemone with the OpenRouter key as a bearer and the served name as the model', async () => {
    await call(adapterOver(server.base));
    expect(server.received).toHaveLength(1);
    const [sent] = server.received;
    expect(sent?.url).toBe('/api/v1/systemone');
    expect(sent?.headers).toMatchObject({
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      accept: 'application/json',
    });
    expect(sent?.body).toEqual({
      model: 'typesafe/jev-1.13',
      state: { ticket: 'I was charged twice for my subscription.' },
      questions: {
        refund: { type: 'noul', instructions: 'Is the customer asking for money back?' },
      },
    });
  });

  it("reads the guide's answer: the dated snapshot as the version, OpenRouter's cost, the Noul's P(yes)", async () => {
    expect(await call(adapterOver(server.base))).toEqual({
      ok: true,
      modelVersion: 'typesafe/jev-1.13-20260917',
      answers: { refund: { kind: 'noul', pYes: 0.98 } },
      inputTokens: 275,
      outputTokens: 20,
      costUsd: 0.000_03,
    });
  });

  it("leaves the answer unpriced without `usage.cost`: the rate in code is for TypeSafe's own name only", async () => {
    server.answer = serving({ ...GUIDE.response, usage: { input_tokens: 275, output_tokens: 20 } });
    expect(await call(adapterOver(server.base))).toMatchObject({
      ok: true,
      modelVersion: 'typesafe/jev-1.13-20260917',
      costUsd: null,
    });
  });

  for (const name of ANSWERS_KEPT) {
    it(`reads ${name}, sending the questions it answered as they were sent`, async () => {
      const kept = fixture(name);
      const questions = questionsOf(kept);
      server.answer = serving(kept.response);
      const reply = await call(adapterOver(server.base), questions);
      expect(reply).toMatchObject({
        ok: true,
        modelVersion: kept.response.model,
        inputTokens: kept.response.usage.input_tokens,
        outputTokens: kept.response.usage.output_tokens,
        costUsd: kept.response.usage.cost,
      });
      if (reply.ok) {
        expect(new Set(Object.keys(reply.answers))).toEqual(
          new Set(Object.keys(kept.response.answers)),
        );
      }
      expect(server.received.map((r) => [r.url, r.body.questions])).toEqual([
        ['/api/v1/systemone', kept.request.questions],
      ]);
    });
  }

  const refusals: [string, Answerer, RegExp][] = [
    [
      'a 429',
      (_, res) => {
        res.statusCode = 429;
        res.end('{"error":{"message":"Rate limit exceeded","code":429}}');
      },
      /^POST http:\/\/127\.0\.0\.1:\d+\/api\/v1\/systemone answered 429: \{"error"/,
    ],
    [
      'malformed JSON',
      serving(JSON.stringify(GUIDE.response).slice(0, 80)),
      /^POST http:\/\/127\.0\.0\.1:\d+\/api\/v1\/systemone did not answer with JSON$/,
    ],
    [
      'a wrong question id',
      serving({ ...GUIDE.response, answers: { refunds: { type: 'noul', noul: 0.98 } } }),
      /the answers name questions other than those asked/,
    ],
  ];
  for (const [what, answer, detail] of refusals) {
    it(`fails on ${what}`, async () => {
      server.answer = answer;
      const reply = await call(adapterOver(server.base));
      expect(reply).toMatchObject({ ok: false, reason: 'failed' });
      if (!reply.ok) expect(reply.detail).toMatch(detail);
    });
  }

  it("has no route for an entry on the provider's chat wire, or without the OpenRouter key — and sends nothing", async () => {
    const chat: FakeModelEntry = { ...JEV, id: 'e-or-chat', wire: null };
    const cases: [SystemOneDecisionModel, FakeModelEntry, string][] = [
      [
        adapterOver(server.base, KEYED, chat),
        chat,
        "model entry 'openrouter/typesafe/jev-1.13' speaks 'chat_completions', not System One",
      ],
      [adapterOver(server.base, {}), JEV, 'ROGO_PROVIDER_OPENROUTER_KEY is not set on this box'],
    ];
    for (const [adapter, entry, detail] of cases) {
      expect(await adapter.hasRoute(fakeEntry(entry))).toBe(false);
      expect(await call(adapter, questionsOf(GUIDE), entry)).toEqual({
        ok: false,
        reason: 'no_route',
        detail,
      });
    }
    expect(server.received).toEqual([]);
  });
});
