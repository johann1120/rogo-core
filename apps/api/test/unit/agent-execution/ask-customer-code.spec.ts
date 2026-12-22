// Every Ask start reads its own code first and the customer's base repositories and live
// worktrees beside it (stuck-gates-and-ask-code-access 4.4–4.7). No host paths bypass the
// workspace needs; mount behavior is covered by conversation-workspaces.spec.ts.
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { plainAskStart } from '../../../src/agent-execution/core/assist/plain.js';
import { AskStarts } from '../../../src/agent-execution/core/assist/starts.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import type { WorkspaceNeed } from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { crAskStart } from '../../../src/change-requests/core/assist-starts/cr.js';
import { intakeAskStart } from '../../../src/change-requests/core/assist-starts/intake.js';
import { workItemAskStart } from '../../../src/work-tracking/core/assist-starts/work-item.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = 'customer-a';
const REPO = 'repo-a';
const CUSTOMER_CODE: WorkspaceNeed[] = [
  { repositoryId: REPO, branch: 'main' },
  { kind: 'folder', name: 'Repo worktrees', path: '/src/repo-worktrees' },
  { repositoryId: 'repo-b', branch: 'main' },
];

const customerOfRepository = () => Promise.resolve(CUSTOMER);

function setup(worktree: string | null = null, featureBranch: string | null = 'rogo/cr-18') {
  const starts = new AskStarts([
    plainAskStart({ customersOf: () => Promise.resolve([{ id: CUSTOMER, name: 'Customer A' }]) }),
    crAskStart({
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 18, title: 'Gate repair' }),
      crOf: () =>
        Promise.resolve({
          repositoryId: REPO,
          featureBranchName: featureBranch,
          targetBranch: 'develop',
        }),
      customerOfRepository,
      worktreeOf: () => Promise.resolve(worktree),
    }),
    intakeAskStart({
      intakeOf: () =>
        Promise.resolve({
          customerId: CUSTOMER,
          workItemId: 'work-1',
          workItemRef: 'RQ-1',
          number: 1,
          status: 'submitted',
          verdict: 'needs_epic',
          repositoryIds: [REPO],
        }),
      customerOfRepository,
    }),
    workItemAskStart({
      workItemOf: () =>
        Promise.resolve({
          customerId: CUSTOMER,
          displayNumber: 'RQ-1',
          title: 'Gate repair',
          noun: 'Request',
          status: 'todo',
          repositoryIds: [REPO],
        }),
      customerOfRepository,
    }),
  ]);
  const seen: string[] = [];
  const service = new AskService({
    starts,
    customerCode: (customerId) => {
      seen.push(customerId);
      return Promise.resolve(CUSTOMER_CODE);
    },
    store: () => new FakeConversationStore(),
    host: () => new RecordingSessionHost(),
    access: () => ({}) as IConversationAccess,
    agentFor: () => Promise.resolve(null),
    agentOf: () => Promise.resolve(null),
    folderOf: () => Promise.resolve('/data/assist/conv-1'),
    logger: pino({ level: 'silent' }),
  });
  return { service, seen };
}

function view(kind: string, customerId: string | null = CUSTOMER): ConversationView {
  return {
    id: 'conv-1',
    purpose: 'assist',
    type: 'ask',
    ref: { kind, subjectId: 'subject-1' },
    customerId,
    openedBy: 'ada',
    state: 'open',
    sessionKey: 'assist:conv-1',
    live: false,
  };
}

describe('Every Ask gets the customer’s code', () => {
  for (const kind of ['ask', 'intake', 'work_item']) {
    it(`${kind}: appends all customer repositories and live worktrees after its own needs`, async () => {
      const { service, seen } = setup();
      const own = kind === 'ask' ? [] : [{ repositoryId: REPO }];
      expect(await service.workspaceOf(view(kind), EVERYONE)).toEqual([...own, ...CUSTOMER_CODE]);
      expect(seen).toEqual([CUSTOMER]);
    });
  }

  it('CR without a live worktree retains feature, target and default branches when target differs from default', async () => {
    const { service } = setup();
    expect(await service.workspaceOf(view('cr'), EVERYONE)).toEqual([
      {
        repositoryId: REPO,
        checkoutKey: 'feature',
        branch: 'rogo/cr-18',
        fallbackBranch: 'develop',
      },
      { repositoryId: REPO, checkoutKey: 'target', branch: 'develop' },
      ...CUSTOMER_CODE,
    ]);
  });

  it('CR with a live worktree names it and the target, then the customer’s base and all live worktrees', async () => {
    const { service } = setup('/src/repo-worktrees/cr-18');
    expect(await service.workspaceOf(view('cr'), EVERYONE)).toEqual([
      {
        kind: 'folder',
        repositoryId: REPO,
        name: 'CR worktree',
        path: '/src/repo-worktrees/cr-18',
      },
      { repositoryId: REPO, checkoutKey: 'target', branch: 'develop' },
      ...CUSTOMER_CODE,
    ]);
  });

  it('a draft without a feature branch retains its target and the customer’s default branch', async () => {
    const { service } = setup(null, null);
    expect(await service.workspaceOf(view('cr'), EVERYONE)).toEqual([
      { repositoryId: REPO, checkoutKey: 'target', branch: 'develop' },
      ...CUSTOMER_CODE,
    ]);
  });

  it('does not read customer code for a conversation with no customer or an unknown kind', async () => {
    const { service, seen } = setup();
    expect(await service.workspaceOf(view('ask', null), EVERYONE)).toEqual([]);
    expect(await service.workspaceOf(view('unknown'), EVERYONE)).toEqual([]);
    expect(seen).toEqual([]);
  });
});
