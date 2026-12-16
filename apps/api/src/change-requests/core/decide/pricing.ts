// What a decision model's call costs (_plans/jev/jev-pilots-implementation.md 2.4) when its answer
// does not say what it was billed — OpenRouter's does (`usage.cost`, read first by the adapter;
// _plans/jev/jev-openrouter-and-fallback.md 1.3), TypeSafe direct's does not. A model entry has no
// rate column and no route catalogue prices TypeSafe, so the rate is code, with its source, keyed
// by the model as it names itself in its answer (`jev-1.13.0`). An unknown model is unpriced
// (null), never free.

interface Rate {
  // USD per million tokens.
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
  readonly source: string;
}

const RATES: ReadonlyMap<string, Rate> = new Map([
  [
    'jev-1.13.0',
    {
      inputPerMillion: 0.042,
      outputPerMillion: 0,
      source: 'https://docs.typesafe.ai/models, read 2026-10-08: $0.042/M input, output free',
    },
  ],
]);

export function decisionCostUsd(
  modelVersion: string,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const rate = RATES.get(modelVersion);
  if (rate === undefined) return null;
  return (inputTokens * rate.inputPerMillion + outputTokens * rate.outputPerMillion) / 1_000_000;
}
