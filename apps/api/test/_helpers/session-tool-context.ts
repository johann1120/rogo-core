// A session tool handler's context for a spec that calls a read-only tool directly: it emits
// nothing worth reading and never waits on an owner's answer.

import type { SessionToolContext } from '../../src/agent-execution/core/ports/session-tools.js';

export function readOnlyToolContext(callId = 'spec'): SessionToolContext {
  return {
    callId,
    emitEvent: () => {
      // a read-only tool's events are not what the spec checks
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('a read-only tool asks no owner')),
  };
}
