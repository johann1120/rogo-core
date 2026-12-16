import { FakeAccessAllowList } from '../../src/organization/core/ports/__fakes__/FakeAccessAllowList.js';
import { describeAccessAllowList } from './AccessAllowList.contract.js';

describeAccessAllowList('FakeAccessAllowList', () => {
  const list = new FakeAccessAllowList();
  return {
    list,
    revoked: () => list.revoked.map((entry) => entry.email),
    fail: (kind) => {
      list.clearFailures();
      if (!kind) return;
      for (const call of ['add', 'remove', 'revokeSessions'] as const) list.failNext(call, kind);
    },
  };
});
