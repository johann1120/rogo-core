// The System One adapter on a `typesafe` route (TypeSafe direct), against a stub System One server
// on 127.0.0.1 (_plans/jev/jev-pilots-implementation.md 2.4, 2.9): the request it sends, the answer
// it reads and prices, every refusal (429, malformed JSON, a wrong question id, a probability out
// of range, no answer in time), the routes it will not take — and `decide()` over it falling back
// from a primary whose key is broken to the next model, the path `pnpm decide:try` shows. The
// cost is the provider's `usage.cost` when the answer carries it, else the rate in code
// (_plans/jev/jev-openrouter-and-fallback.md 1.3).

import type { ServerResponse } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configureDecide, decide } from '../../../src/change-requests/core/decide/decide.js';
import { FakeDecisionLog } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type { DecisionQuestion } from '../../../src/change-requests/core/decide/types.js';
import type { WireRequest } from '../../../src/change-requests/core/decide/wire.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../src/models/core/ports/ModelUses.port.js';
import { SystemOneDecisionModel } from '../../../src/models/infrastructure/providers/system-one/SystemOneDecisionModel.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  type FakeModelEntry,
  type FakeProvider,
  FakeProviderRegistry,
  fakeEntry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { closeLoopbackServers } from '../../_helpers/loopback.js';
import {
  type Answerer,
  type SystemOneStub,
  systemOneStub,
} from '../../_helpers/system-one-stub.js';

const QUESTIONS: DecisionQuestion[] = [
  {
    id: 'cause',
    kind: 'choice',
    instructions: 'What caused it?',
    options: [
      { key: 'provider', criterion: 'The provider.' },
      { key: 'unknown', criterion: 'Cannot tell.' },
    ],
  },
  { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?' },
];

interface Usage {
  input_tokens: number;
  output_tokens: number;
  cost?: number;
}

const USAGE: Usage = { input_tokens: 1000, output_tokens: 20 };

// A well-formed answer to whatever was asked: the first option 0.9, P(yes) 0.75.
function answered(
  request: WireRequest,
  res: ServerResponse,
  model = 'jev-1.13.0',
  usage: Usage = USAGE,
): void {
  const answers = Object.fromEntries(
    Object.entries(request.questions).map(([id, q]) => {
      if (q.type === 'noul') return [id, { type: 'noul', noul: 0.75 }];
      if (q.type === 'choice') {
        const keys = Object.keys(q.criteria);
        const probabilities = Object.fromEntries(
          keys.map((k, i) => [k, i === 0 ? 0.9 : 0.1 / (keys.length - 1)]),
        );
        return [id, { type: 'choice', choice: keys[0], probabilities, confidence: 0.8 }];
      }
      return [
        id,
        { type: 'score', score: 0, legend: {}, probabilities: { '0': 1 }, confidence: 1 },
      ];
    }),
  );
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ model, answers, usage }));
}

const stub = (): SystemOneStub => systemOneStub('ts-key', answered);

const JEV: FakeModelEntry = {
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
};

const KEYED: NodeJS.ProcessEnv = { ROGO_PROVIDER_TYPESAFE_KEY: 'ts-key' };

function adapterOver(
  provider: Partial<FakeProvider>,
  env: NodeJS.ProcessEnv = KEYED,
  entries: FakeModelEntry[] = [JEV],
) {
  const registry = new FakeProviderRegistry({
    providers: [
      {
        id: 'typesafe',
        kind: 'typesafe',
        baseURL: null,
        wire: 'system_one',
        keyed: true,
        ...provider,
      },
    ],
    entries,
  });
  return new SystemOneDecisionModel({ registry, env });
}

const call = (adapter: SystemOneDecisionModel, signal = AbortSignal.timeout(2000)) =>
  adapter.decide({
    model: fakeEntry(JEV),
    state: { reason: 'push failed' },
    questions: QUESTIONS,
    signal,
  });

describe('SystemOneDecisionModel', () => {
  let server: SystemOneStub;

  beforeEach(() => {
    server = stub();
  });
  afterEach(() => {
    closeLoopbackServers();
  });

  it('posts the questions to <url>/systemone with the bearer key, and reads and prices the answer', async () => {
    const adapter = adapterOver({
      baseURL: `${server.base}/v1/`,
      settings: { headers: { 'X-Title': 'rogo' } },
    });
    expect(await call(adapter)).toEqual({
      ok: true,
      modelVersion: 'jev-1.13.0',
      answers: {
        cause: {
          kind: 'choice',
          choice: 'provider',
          probabilities: { provider: 0.9, unknown: 0.1 },
          confidence: 0.8,
        },
        resume: { kind: 'noul', pYes: 0.75 },
      },
      inputTokens: 1000,
      outputTokens: 20,
      // 1,000 input tokens at $0.042 a million; output is free.
      costUsd: 0.000_042,
    });
    expect(server.received).toHaveLength(1);
    const [sent] = server.received;
    expect(sent?.url).toBe('/v1/systemone');
    expect(sent?.headers).toMatchObject({
      authorization: 'Bearer ts-key',
      'content-type': 'application/json',
      'x-title': 'rogo',
    });
    expect(sent?.body).toEqual({
      model: 'jev-1.13.0',
      state: { reason: 'push failed' },
      questions: {
        cause: {
          type: 'choice',
          instructions: 'What caused it?',
          criteria: { provider: 'The provider.', unknown: 'Cannot tell.' },
        },
        resume: { type: 'noul', instructions: 'Would Resume pass?' },
      },
    });
  });

  it('leaves an answering model it has no rate for unpriced', async () => {
    server.answer = (request, res) => {
      answered(request, res, 'jev-1.14.0');
    };
    expect(await call(adapterOver({ baseURL: `${server.base}/v1` }))).toMatchObject({
      ok: true,
      modelVersion: 'jev-1.14.0',
      costUsd: null,
    });
  });

  it('prices an answer without `usage.cost` from the rate in code', async () => {
    server.answer = (request, res) => {
      answered(request, res, 'jev-1.13.0', { input_tokens: 1000, output_tokens: 20 });
    };
    expect(await call(adapterOver({ baseURL: `${server.base}/v1` }))).toMatchObject({
      ok: true,
      modelVersion: 'jev-1.13.0',
      inputTokens: 1000,
      outputTokens: 20,
      // 1,000 input tokens at $0.042 a million.
      costUsd: 0.000_042,
    });
  });

  it("takes the answer's `usage.cost` over the rate in code, a model with no rate and a 0 included", async () => {
    const adapter = adapterOver({ baseURL: `${server.base}/v1` });
    const priced: [string, number][] = [
      ['jev-1.13.0', 0.000_05],
      ['jev-1.14.0', 0.000_05],
      ['jev-1.13.0', 0],
    ];
    for (const [model, cost] of priced) {
      server.answer = (request, res) => {
        answered(request, res, model, { input_tokens: 1000, output_tokens: 20, cost });
      };
      expect(await call(adapter)).toMatchObject({ ok: true, modelVersion: model, costUsd: cost });
    }
  });

  const refusals: [string, Answerer, RegExp][] = [
    [
      'a 429',
      (_, res) => {
        res.statusCode = 429;
        res.end('Too Many Requests');
      },
      /answered 429: Too Many Requests$/,
    ],
    [
      'malformed JSON',
      (_, res) => {
        res.end('{"model": "jev-1.13.0", "answers":');
      },
      /did not answer with JSON$/,
    ],
    [
      'a wrong question id',
      (_, res) => {
        res.end(
          JSON.stringify({
            model: 'jev-1.13.0',
            answers: {
              cause: {
                type: 'choice',
                choice: 'provider',
                probabilities: { provider: 1, unknown: 0 },
                confidence: 1,
              },
              resumed: { type: 'noul', noul: 0.5 },
            },
          }),
        );
      },
      /the answers name questions other than those asked/,
    ],
    [
      'a non-finite probability',
      (_, res) => {
        // Raw text: JSON.parse reads 1e999 as Infinity.
        res.end(
          '{"model":"jev-1.13.0","answers":{"cause":{"type":"choice","choice":"provider","probabilities":{"provider":1,"unknown":0},"confidence":1},"resume":{"type":"noul","noul":1e999}}}',
        );
      },
      /^malformed response: answers.resume.noul/,
    ],
    [
      'a probability over 1',
      (_, res) => {
        res.end(
          JSON.stringify({
            model: 'jev-1.13.0',
            answers: {
              cause: {
                type: 'choice',
                choice: 'provider',
                probabilities: { provider: 1, unknown: 0 },
                confidence: 1,
              },
              resume: { type: 'noul', noul: 1.5 },
            },
          }),
        );
      },
      /^malformed response: answers.resume.noul/,
    ],
  ];
  for (const [what, answer, detail] of refusals) {
    it(`fails on ${what}`, async () => {
      server.answer = answer;
      const reply = await call(adapterOver({ baseURL: `${server.base}/v1` }));
      expect(reply).toMatchObject({ ok: false, reason: 'failed' });
      if (!reply.ok) expect(reply.detail).toMatch(detail);
    });
  }

  it('gives up when its signal is aborted: no answer in time', async () => {
    server.answer = () => {
      // Never answers.
    };
    await expect(
      call(adapterOver({ baseURL: `${server.base}/v1` }), AbortSignal.timeout(50)),
    ).rejects.toThrow();
  });

  it('has no route without a URL, without its key, or off System One — and sends nothing', async () => {
    const noUrl = adapterOver({ baseURL: null });
    const noKey = adapterOver({ baseURL: `${server.base}/v1` }, {});
    const chat = adapterOver({
      baseURL: `${server.base}/v1`,
      kind: 'openai_compatible',
      wire: 'chat_completions',
    });
    for (const adapter of [noUrl, noKey, chat]) {
      expect(await adapter.hasRoute(fakeEntry(JEV))).toBe(false);
      expect(await call(adapter)).toMatchObject({ ok: false, reason: 'no_route' });
    }
    expect(await adapterOver({ baseURL: `${server.base}/v1` }).hasRoute(fakeEntry(JEV))).toBe(true);
    expect(server.received).toEqual([]);
  });
});

describe('decide() over TypeSafe, falling back', () => {
  let server: SystemOneStub;
  let log: FakeDecisionLog;

  const GATEWAY: FakeModelEntry = {
    ...JEV,
    id: 'e-gw',
    providerId: 'backup',
    servedName: 'jev-1.13.0',
  };

  async function over(env: NodeJS.ProcessEnv) {
    const registry = new FakeProviderRegistry({
      providers: [
        {
          id: 'typesafe',
          kind: 'typesafe',
          baseURL: `${server.base}/v1`,
          wire: 'system_one',
          keyed: true,
        },
        {
          id: 'backup',
          kind: 'typesafe',
          baseURL: `${server.base}/backup/v1`,
          wire: 'system_one',
          keyed: true,
        },
      ],
      entries: [JEV, GATEWAY],
    });
    registerDecisionModel(new SystemOneDecisionModel({ registry, env }));
    const uses = new FakeModelUses([fakeEntry(JEV), fakeEntry(GATEWAY)]);
    await uses.set(
      'decide.provider_error_text',
      { entryId: 'e-jev', fallbackEntryIds: ['e-gw'] },
      'test',
    );
    registerModelUses(uses);
    return await decide('provider_error_text', {
      state: { text: 'Error: 529 Overloaded' },
      questions: [
        { id: 'provider_error', kind: 'noul', instructions: 'Is this a provider error?' },
      ],
      subject: { kind: 'provider_error', key: 'a:1' },
      scope: {},
    });
  }

  beforeEach(() => {
    server = stub();
    log = new FakeDecisionLog();
    registerDecisionLog(log);
    configureDecide({ timeoutMs: 2000, maxInFlight: 8, act: [], captureContent: false });
  });
  afterEach(() => {
    closeLoopbackServers();
    resetDecisionModel();
    resetDecisionLog();
    resetModelUses();
  });

  it("a wrong key on the primary: a failed attempt, then the fallback's answer", async () => {
    const result = await over({
      ROGO_PROVIDER_TYPESAFE_KEY: 'wrong',
      ROGO_PROVIDER_BACKUP_KEY: 'ts-key',
    });
    expect(result).toMatchObject({
      status: 'answered',
      model: 'backup/jev-1.13.0',
      modelVersion: 'jev-1.13.0',
      answers: { provider_error: { kind: 'noul', pYes: 0.75 } },
    });
    const row = log.rows.get(result.decisionId ?? '');
    expect(row?.attempts.map((a) => [a.model, a.outcome])).toEqual([
      ['typesafe/jev-1.13.0', 'failed'],
      ['backup/jev-1.13.0', 'ok'],
    ]);
    expect(row?.attempts[0]?.detail).toMatch(/answered 401/);
    expect(server.received.map((r) => r.url)).toEqual(['/v1/systemone', '/backup/v1/systemone']);
  });

  it('no key for the primary: recorded as no_route and never called, the fallback answers', async () => {
    const result = await over({ ROGO_PROVIDER_BACKUP_KEY: 'ts-key' });
    expect(result).toMatchObject({ status: 'answered', model: 'backup/jev-1.13.0' });
    expect(log.rows.get(result.decisionId ?? '')?.attempts.map((a) => a.outcome)).toEqual([
      'no_route',
      'ok',
    ]);
    expect(server.received.map((r) => r.url)).toEqual(['/backup/v1/systemone']);
  });

  it('no key at all: no_route, no row, nothing sent', async () => {
    const result = await over({});
    expect(result).toMatchObject({ status: 'abstained', reason: 'no_route', decisionId: null });
    expect(log.rows.size).toBe(0);
    expect(server.received).toEqual([]);
  });
});
