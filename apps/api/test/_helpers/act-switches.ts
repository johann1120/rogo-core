// The act switches in a spec (_plans/jev/jev-pilots-implementation.md 7.4): a purpose's
// `actThreshold` set for the spec's answering models and taken away after, as an edit to
// `purposes.ts` would set it. The table holds `{}` for every purpose in code, so a spec that sets
// none runs with every switch off — the default every earlier spec runs under.

import {
  type ActThreshold,
  type DecidePurposeName,
  decidePurpose,
} from '../../src/change-requests/core/decide/purposes.js';

const set = new Map<DecidePurposeName, string[]>();

export function setActThresholds(
  name: DecidePurposeName,
  thresholds: Readonly<Record<string, ActThreshold>>,
): void {
  const target = decidePurpose(name).actThreshold as Record<string, ActThreshold>;
  Object.assign(target, thresholds);
  set.set(name, [...(set.get(name) ?? []), ...Object.keys(thresholds)]);
}

// Every threshold a spec set, taken away: the table back to `{}`.
export function clearActThresholds(): void {
  for (const [name, models] of set) {
    const target = decidePurpose(name).actThreshold as Record<string, ActThreshold>;
    for (const model of models) Reflect.deleteProperty(target, model);
  }
  set.clear();
}
