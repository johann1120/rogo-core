// The decide ports on fakes for the agent-loop checks' specs (_plans/jev/jev-pilots-
// implementation.md 6.6): a decision model, a decision log and the model uses, every purpose's use
// on Jev — a route from this box — unless a spec takes it away; and a scope resolver that counts.

import type { RunDecisionContext } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  configureDecide,
  type DecideSettings,
} from '../../src/change-requests/core/decide/decide.js';
import { FakeDecisionLog } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import { FakeDecisionModel } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  DECIDE_PURPOSE_NAMES,
  decideUseId,
} from '../../src/change-requests/core/decide/purposes.js';
import type { ScopeContext } from '../../src/change-requests/core/domain/workflow.js';
import {
  registerScopeContextResolver,
  resetScopeContextResolver,
} from '../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { registerModelUses, resetModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

export const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});

export const JEV_KEY = 'typesafe/jev-1.13.0';

export const DECIDE_SPEC_SETTINGS: DecideSettings = {
  timeoutMs: 200,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};

// A developer's run inside a phase, as `model-agent.ts` fills it.
export const RUN_CONTEXT: RunDecisionContext = {
  runKey: 'rec-1',
  activityRecordId: 'rec-1',
  activityType: 'developer',
  phaseGoal: 'Bound the retry at three attempts and prove it with a test.',
  changeRequestId: 'cr-7',
  repositoryId: 'repo-1',
  customerId: null,
  clientId: null,
};

export interface DecideFakes {
  readonly model: FakeDecisionModel;
  readonly log: FakeDecisionLog;
  readonly uses: FakeModelUses;
  // How often the model uses were read: once per route check.
  readonly useReads: () => number;
}

export function wireDecideFakes(settings: Partial<DecideSettings> = {}): DecideFakes {
  const model = new FakeDecisionModel();
  const log = new FakeDecisionLog();
  const uses = new FakeModelUses([JEV]);
  for (const name of DECIDE_PURPOSE_NAMES) {
    void uses.set(decideUseId(name), { entryId: JEV.id, fallbackEntryIds: [] }, 'test');
  }
  let reads = 0;
  uses.beforeGet = () => {
    reads += 1;
    return Promise.resolve();
  };
  registerDecisionModel(model);
  registerDecisionLog(log);
  registerModelUses(uses);
  configureDecide({ ...DECIDE_SPEC_SETTINGS, ...settings });
  return { model, log, uses, useReads: () => reads };
}

export function resetDecideFakes(): void {
  resetDecisionModel();
  resetDecisionLog();
  resetModelUses();
  resetScopeContextResolver();
  configureDecide(DECIDE_SPEC_SETTINGS);
}

// The change request's scope, counted per resolve.
export function countingScope(): () => number {
  let resolves = 0;
  registerScopeContextResolver({
    resolve: (crId: string) => {
      resolves += 1;
      return Promise.resolve({
        changeRequestId: crId,
        repositoryId: 'repo-1',
        customerId: 'cust-1',
        clientId: 'client-1',
      } as ScopeContext);
    },
  });
  return () => resolves;
}

export const never = (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles.
  });
