import { FakeWorkspace } from '../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import { describeWorkspaceContract } from './Workspace.contract.js';

describeWorkspaceContract('FakeWorkspace', () =>
  Promise.resolve({
    port: new FakeWorkspace(),
    cr: { worktreePath: '/fake/worktree', crDocsDir: '_rogo/change-requests/CR-1-x' },
  }),
);
