import { FakeAskHotfix } from '../../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import { askHotfixContract, askHotfixFormatContract } from './contracts.js';

askHotfixContract('fake', () =>
  Promise.resolve({
    subject: new FakeAskHotfix(),
    request: {
      repositoryId: 'repo',
      repositoryUrl: 'file:///fixture',
      targetBranch: 'main',
      changeRequestId: '11111111-1111-4111-8111-111111111111',
      conversationId: '22222222-2222-4222-8222-222222222222',
      operation: 'edit',
      edits: [{ path: 'fix.ts', content: 'fixed' }],
      reason: 'Requested by the person.',
    },
  }),
);

askHotfixFormatContract('fake', ({ commands, formatter }) =>
  Promise.resolve({
    subject: new FakeAskHotfix(commands, formatter),
    request: {
      repositoryId: 'repo',
      repositoryUrl: 'file:///fixture',
      targetBranch: 'main',
      changeRequestId: '11111111-1111-4111-8111-111111111111',
      conversationId: '22222222-2222-4222-8222-222222222222',
      operation: 'edit',
      edits: [{ path: 'fix.ts', content: 'fixed' }],
      reason: 'Requested by the person.',
    },
  }),
);
