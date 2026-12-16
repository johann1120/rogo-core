// The boot warning of the act switches (_plans/jev/jev-pilots-implementation.md 7.1): a purpose
// ROGO_DECIDE_ACT lists acts only on an answer from a model `purposes.ts` holds a threshold for
// (`resolveMode`). Listing one whose primary model — the model its use names on the Model uses
// page — has none switches nothing on, so it is said once at boot, where the operator looks:
//
//   decide.act.unknown_purpose — the name is no purpose
//   decide.act.purpose_off     — the purpose is `off`, so it is never asked
//   decide.act.no_model        — its model use names no model
//   decide.act.no_threshold    — no threshold for its primary model: its answers never act
//
// A fallback with no threshold of its own needs no warning: its answers stay as declared, which
// is the rule, not a mistake. Never throws, and reads nothing when ROGO_DECIDE_ACT is empty.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { getModelUses, type ModelUse } from '../../../../models/core/ports/ModelUses.port.js';
import { actList, decideTimeoutMs } from '../decide.js';
import { decidePurpose, decideUseId, isDecidePurposeName } from '../purposes.js';

import { bounded } from './bounded.js';

export type ActWarning =
  | { readonly kind: 'unknown_purpose'; readonly name: string }
  | { readonly kind: 'purpose_off'; readonly name: string }
  | { readonly kind: 'no_model'; readonly name: string }
  | {
      readonly kind: 'no_threshold';
      readonly name: string;
      // The primary model, `<provider>/<served name>`, and the models a threshold is held for.
      readonly model: string;
      readonly thresholdModels: readonly string[];
    }
  | { readonly kind: 'unread'; readonly name: string; readonly detail: string };

const EVENT: Readonly<Record<ActWarning['kind'], string>> = {
  unknown_purpose: 'decide.act.unknown_purpose',
  purpose_off: 'decide.act.purpose_off',
  no_model: 'decide.act.no_model',
  no_threshold: 'decide.act.no_threshold',
  unread: 'decide.act.unread',
};

async function warningFor(name: string): Promise<ActWarning | null> {
  if (!isDecidePurposeName(name)) return { kind: 'unknown_purpose', name };
  const purpose = decidePurpose(name);
  if (purpose.mode === 'off') return { kind: 'purpose_off', name };
  let use: ModelUse;
  try {
    use = await bounded(getModelUses().get(decideUseId(name)), decideTimeoutMs());
  } catch (error) {
    return { kind: 'unread', name, detail: errorMessage(error) };
  }
  const { entry } = use;
  if (entry === null) return { kind: 'no_model', name };
  const model = `${entry.providerId}/${entry.servedName}`;
  const thresholdModels = Object.keys(purpose.actThreshold).toSorted((a, b) => a.localeCompare(b));
  if (thresholdModels.includes(model)) return null;
  return { kind: 'no_threshold', name, model, thresholdModels };
}

// Every listed purpose that cannot act as listed, each logged at warn. Called once per process at
// boot, off the boot path.
export async function warnActWithoutThreshold(logger: Logger): Promise<ActWarning[]> {
  const warnings: ActWarning[] = [];
  for (const name of new Set(actList())) {
    const warning = await warningFor(name);
    if (warning === null) continue;
    warnings.push(warning);
    logger.warn({ ...warning, purpose: name }, EVENT[warning.kind]);
  }
  return warnings;
}
