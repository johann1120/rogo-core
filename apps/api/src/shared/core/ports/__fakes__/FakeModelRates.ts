// A scripted IModelRates for the pricer's specs: `ratesFor` answers what `answer` says — a rate
// table, a failure, or a promise a spec resolves late — and records every call, so a spec can say
// how many reads one price call made and with which models and time bound. The Providers page's
// calls are not scripted here; the routes run the real service over FakeModelRateOverrides.

import type { ModelTokenRates } from '@rogo/api-schemas';

import { frozenRates } from '../../../../models/core/domain/model-rates.js';
import type { TokenRates } from '../../../../models/core/domain/request-cost.js';
import type {
  IModelRates,
  ModelRateChange,
  ModelRateList,
  ModelRatesAnswer,
} from '../../../../models/core/ports/ModelRates.port.js';

export interface ModelRatesCall {
  readonly models: readonly string[];
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
}

export class FakeModelRates implements IModelRates {
  readonly calls: ModelRatesCall[] = [];
  answer: (call: ModelRatesCall) => Promise<ModelRatesAnswer>;

  constructor(rates: Readonly<Record<string, TokenRates>> = {}) {
    this.answer = () => Promise.resolve({ ok: true, byModel: frozenRates(Object.entries(rates)) });
  }

  ratesFor(
    models: readonly string[],
    options: { readonly signal?: AbortSignal; readonly timeoutMs: number },
  ): Promise<ModelRatesAnswer> {
    const call = { models: [...models], timeoutMs: options.timeoutMs, signal: options.signal };
    this.calls.push(call);
    return this.answer(call);
  }

  list(): Promise<ModelRateList> {
    return Promise.reject(new Error('FakeModelRates: list is not scripted'));
  }

  set(_model: string, _rates: ModelTokenRates, _by: string): Promise<ModelRateChange> {
    return Promise.reject(new Error('FakeModelRates: set is not scripted'));
  }

  clear(_model: string): Promise<ModelRateChange> {
    return Promise.reject(new Error('FakeModelRates: clear is not scripted'));
  }
}
