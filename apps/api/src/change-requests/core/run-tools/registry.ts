// The change requests' run tool table, as the composition root filled it (model-step-tools 1.1):
// the entries each domain's `features/agent-tools/` builds, registered once per process in
// `wireSharedPorts`. The engine never reads this registry (`structured-contract-not-to-port-
// getters`): `core/engine-ports.ts` hands it to every engine with `runToolsPorts()`, beside the review
// protocol's ports.

import type { IRogoTools } from '../../../agent-execution/core/ports/RogoTools.port.js';
import type { IRunTools } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import type { CrRunFacts } from './run-facts.js';

let table: IRunTools<CrRunFacts> | undefined;

export function registerCrRunTools(tools: IRunTools<CrRunFacts>): void {
  table = tools;
}

// Test-only.
export function resetCrRunTools(): void {
  table = undefined;
}

/** `{ runTools }` for `createEngine({...})`; empty while no table is registered (a unit spec). */
export function runToolsPorts(): { runTools?: IRunTools<CrRunFacts> } {
  return table === undefined ? {} : { runTools: table };
}

export interface RogoToolsEnginePort {
  readonly tools: IRogoTools;
  readonly readOnly: boolean;
}
