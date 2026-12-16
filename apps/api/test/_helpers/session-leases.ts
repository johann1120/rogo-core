// The session lease store a spec's hosted sessions take their leases from
// (_plans/mvp-rework/01-session-resume.md, Decision 1): the api and the worker wire the Prisma
// store, and nothing wired is an error — so a spec that opens a hosted session registers the
// in-memory one. Call at a file's top level (or inside a `describe`): it registers a fresh store
// before each test and resets after it.

import { afterEach, beforeEach } from 'vitest';

import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerSessionLeaseStore,
  resetSessionLeaseStore,
} from '../../src/agent-execution/core/ports/SessionLease.port.js';

export function withInMemorySessionLeases(): { store: () => InMemorySessionLeaseStore } {
  let current = new InMemorySessionLeaseStore();
  beforeEach(() => {
    current = new InMemorySessionLeaseStore();
    registerSessionLeaseStore(current);
  });
  afterEach(() => {
    resetSessionLeaseStore();
  });
  return { store: () => current };
}
