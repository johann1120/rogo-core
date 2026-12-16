// The decision model where none is wired (_plans/jev/jev-pilots-implementation.md 2.4): no route,
// so `decide()` abstains `no_route` and writes no row. What a process gets when it has no System
// One adapter, and what a spec registers to prove a pilot changes nothing without one.

import type {
  DecisionModelReply,
  IDecisionModel,
} from '../../../change-requests/core/decide/ports/DecisionModel.port.js';

export class NullDecisionModel implements IDecisionModel {
  hasRoute(): Promise<boolean> {
    return Promise.resolve(false);
  }

  decide(): Promise<DecisionModelReply> {
    return Promise.resolve({ ok: false, reason: 'no_route', detail: 'no decision model is wired' });
  }
}
