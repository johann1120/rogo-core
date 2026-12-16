// The System One API (_plans/jev/jev-pilots-implementation.md 2.4;
// https://docs.typesafe.ai/api), on any provider whose kind declares it a decision wire
// (`kinds.ts` `decisionWires`): TypeSafe direct (`…/v1`) and OpenRouter (`…/api/v1`, its
// `POST /api/v1/systemone`, with the OpenRouter key; _plans/jev/jev-openrouter-and-fallback.md).
// It is no one kind's: one `POST <url>/systemone` per call, under the provider row's URL. Plain
// `fetch` and no retry — TypeSafe's SDK retries twice on its own, which would hide latency and
// cost from the log; `decide()` owns the timeout and the fallbacks.
//
// The route is the registry's (`route.ts`): the URL on this box, the headers, and the key's
// variable, `ROGO_PROVIDER_<ID>_KEY`, read from the env per call, sent only to that URL as a
// bearer token and never logged. A route with no URL, a keyed one without its key, or one whose
// wire is not System One, is no route. The answer is checked against the questions asked
// (`core/decide/wire.ts`) and priced by what the provider billed when it says (OpenRouter's
// `usage.cost`, jev-openrouter-and-fallback.md 1.3), else from the rate in code
// (`core/decide/pricing.ts`).

import type {
  DecisionModelReply,
  DecisionModelRequest,
  IDecisionModel,
} from '../../../../change-requests/core/decide/ports/DecisionModel.port.js';
import { decisionCostUsd } from '../../../../change-requests/core/decide/pricing.js';
import { parseWireResponse, toWireRequest } from '../../../../change-requests/core/decide/wire.js';
import { getLogger } from '../../../../logger.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import { type ModelEntryRecord, modelRefOf } from '../../../core/domain/providers/provider.js';
import { type ModelRoute, ProviderRouteError } from '../../../core/domain/providers/route.js';
import type { IProviderRegistry } from '../../../core/ports/ProviderRegistry.port.js';

// What an error may quote of a provider's answer.
const BODY_EXCERPT = 300;

export interface SystemOneDecisionModelOptions {
  readonly registry: Pick<IProviderRegistry, 'route'>;
  // Where the credential is read, by the variable the registry derives; per call.
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
}

function trimmed(base: string): string {
  let out = base;
  while (out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

export class SystemOneDecisionModel implements IDecisionModel {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: SystemOneDecisionModelOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  private key(route: Pick<ModelRoute, 'keyEnv'>): string | null {
    const value = new Map(Object.entries(this.options.env)).get(route.keyEnv);
    return value === undefined || value === '' ? null : value;
  }

  // The route a call would take, or why it has none.
  private async routeOf(model: ModelEntryRecord): Promise<ModelRoute | string> {
    let route: ModelRoute;
    try {
      route = await this.options.registry.route(modelRefOf(model));
    } catch (error) {
      if (error instanceof ProviderRouteError) return error.message;
      throw error;
    }
    if (route.wire !== 'system_one') {
      return `model entry '${modelRefOf(model)}' speaks '${route.wire}', not System One`;
    }
    if (route.keyed && this.key(route) === null) return `${route.keyEnv} is not set on this box`;
    return route;
  }

  async hasRoute(model: ModelEntryRecord): Promise<boolean> {
    return typeof (await this.routeOf(model)) !== 'string';
  }

  async decide(request: DecisionModelRequest): Promise<DecisionModelReply> {
    const route = await this.routeOf(request.model);
    if (typeof route === 'string') return { ok: false, reason: 'no_route', detail: route };
    const key = route.keyed ? this.key(route) : null;
    const url = `${trimmed(route.baseURL)}/systemone`;
    const startedAt = Date.now();
    const res = await this.fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...route.headers,
        // Last: the credential is always the env's.
        ...(key !== null && { authorization: `Bearer ${key}` }),
      },
      body: JSON.stringify(toWireRequest(route.servedName, request.state, request.questions)),
      signal: request.signal,
    });
    const text = await res.text();
    const call = {
      model: route.servedName,
      status: res.status,
      questions: request.questions.length,
    };
    // A reply that cannot be used keeps its body (run-logging 2.9): on the line and the reply.
    const failed = (detail: string): DecisionModelReply => {
      const evidence = failureEvidence(text);
      getLogger().warn(
        {
          ...call,
          detail,
          ...(evidence !== undefined && { evidence }),
          durationMs: Date.now() - startedAt,
        },
        'system_one.reply.invalid',
      );
      return { ok: false, reason: 'failed', detail, ...(evidence !== undefined && { evidence }) };
    };
    if (!res.ok) {
      const excerpt = text.trim().slice(0, BODY_EXCERPT);
      const quoted = excerpt === '' ? '' : `: ${excerpt}`;
      return failed(`POST ${url} answered ${String(res.status)}${quoted}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      // silent-catch-ok: `failed` carries the body it answered as the failure's evidence
      return failed(`POST ${url} did not answer with JSON`);
    }
    const parsed = parseWireResponse(request.questions, body);
    if (!parsed.ok) return failed(parsed.error);
    const costUsd =
      parsed.cost ?? decisionCostUsd(parsed.model, parsed.inputTokens, parsed.outputTokens);
    getLogger().info(
      {
        ...call,
        modelVersion: parsed.model,
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        costUsd,
        durationMs: Date.now() - startedAt,
      },
      'system_one.decided',
    );
    return {
      ok: true,
      modelVersion: parsed.model,
      answers: parsed.answers,
      inputTokens: parsed.inputTokens,
      outputTokens: parsed.outputTokens,
      costUsd,
    };
  }
}
