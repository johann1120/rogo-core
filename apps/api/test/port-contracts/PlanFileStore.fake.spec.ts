import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';

import { describePortContract } from './PlanFileStore.contract.js';

describePortContract('FakePlanFileStore', () => {
  const retained = new Map<string, string>();
  const store = new FakePlanFileStore(() => ({
    write: (input) => {
      retained.set(input.path, input.content);
      return Promise.resolve();
    },
  }));
  const worktreePath = '/fake/worktree';
  const crDocsDir = '/fake/worktree/_rogo/change-requests/CR-1-x';
  return Promise.resolve({
    port: store,
    worktreePath,
    crDocsDir,
    changeRequestId: 'cr-plan-contract',
    readRetained: () =>
      Promise.resolve(retained.get('_rogo/change-requests/CR-1-x/plan.yaml') ?? null),
    seedInvalid: () => {
      store.seedInvalid(crDocsDir);
      return Promise.resolve();
    },
    reset: () => {
      store.clear();
      retained.clear();
      return Promise.resolve();
    },
  });
});
