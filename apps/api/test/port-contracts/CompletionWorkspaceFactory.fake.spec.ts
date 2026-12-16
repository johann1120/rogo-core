import { CompletionWorkspaceFactory } from '../../src/change-requests/infrastructure/agents/execution/CompletionWorkspaceFactory.js';
import { FakeCompletionWorkspaceFactory } from '../../src/shared/core/ports/__fakes__/FakeCompletionWorkspaceFactory.js';
import { describeCompletionWorkspaceFactory } from './CompletionWorkspaceFactory.contract.js';

describeCompletionWorkspaceFactory('fake', (build) => new FakeCompletionWorkspaceFactory(build));
describeCompletionWorkspaceFactory(
  'runtime adapter',
  (build) => new CompletionWorkspaceFactory(build),
);
