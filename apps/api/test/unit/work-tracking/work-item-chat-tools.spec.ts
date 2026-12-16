// The `work_item` chat target's read tools (_plans/target-chat-and-attachments.md, 4.2, 4.3), over
// the work items fakes: similar work asks over the stored customer's open work from the draft as
// the latest message carried it, the search reads the stored customer's work items only, and the
// functional areas follow the draft's projects — a project of another customer is ignored. Every
// tool reads the state when it runs. What its chat mounts read-only (chats-read-code 2.1): the
// repositories of the draft's projects that are the customer's, each at its default branch.

import { randomUUID } from 'node:crypto';

import { type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../../src/dispatch/core/ports/WorkSignal.port.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
} from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import {
  workItemChatTools,
  workItemRepositoriesOf,
} from '../../../src/work-tracking/core/work-items/chat-target.js';
import { displayNumber } from '../../../src/work-tracking/core/work-items/kinds.js';
import { FakeWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  type FunctionalAreaCatalogPage,
  type IFunctionalAreaCatalog,
  registerFunctionalAreaCatalog,
  resetFunctionalAreaCatalog,
} from '../../../src/work-tracking/core/work-items/ports/FunctionalAreaCatalog.port.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemReaderService } from '../../../src/work-tracking/core/work-items/work-item-reader.js';
import { createWorkItem } from '../../../src/work-tracking/core/work-items/work-item-service.js';

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const OTHER = randomUUID();
const PRODUCT = randomUUID();
const OTHER_PRODUCT = randomUUID();
const PROJECT_A = randomUUID();
const PROJECT_B = randomUUID();
const OTHER_PROJECT = randomUUID();
const REPO_A = randomUUID();
const REPO_B = randomUUID();
const OTHER_REPO = randomUUID();

// The functional area catalog, answering one area per repository and keeping what it was asked.
class RecordingCatalog implements IFunctionalAreaCatalog {
  readonly asked: string[][] = [];

  functionalAreas(repositoryIds: readonly string[]): Promise<FunctionalAreaCatalogPage> {
    this.asked.push([...repositoryIds]);
    return Promise.resolve({
      areas: repositoryIds.map((repositoryId) => ({
        repositoryId,
        functionalAreaId: `area-of-${repositoryId}`,
        name: 'Auth',
        purpose: 'Login.',
        parent: null,
        depth: 0,
        crossCutting: false,
        formerly: [],
        refreshedAt: new Date(0),
      })),
      withoutCodeMap: [],
    });
  }
}

type Values = Record<string, string | string[] | null>;

const toolCtx: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    // a read emits nothing
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner here')),
};

function request(overrides: Record<string, unknown>): WorkItemInput {
  return workItemInputSchema.parse({
    clientId: CLIENT,
    customerId: CUSTOMER,
    kind: 'request',
    title: 'A request',
    description: 'Something.',
    acceptanceCriteria: 'It works',
    projectIds: [PROJECT_A],
    ...overrides,
  });
}

// What the chat mounts for the draft as `state` has it.
function mounts(state: Values) {
  return workItemRepositoriesOf({
    ref: { customerId: CUSTOMER, formId: 'new-bug' },
    customerId: CUSTOMER,
    state,
    descriptor: null,
  });
}

describe('the work item chat tools', () => {
  let model: FakeModelCompletion;
  let catalog: RecordingCatalog;
  let state: Values;
  let tools: SessionToolDefinition[];

  const call = (name: string, input: Record<string, unknown> = {}) => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.handler(input, toolCtx);
  };

  beforeEach(() => {
    registerWorkItemStore(new FakeWorkItemStore());
    registerWorkItemReader(new WorkItemReaderService());
    registerWorkSignal(new FakeWorkSignal());
    registerOrgDirectory(
      new FakeOrgDirectory({
        clients: [{ id: CLIENT, name: 'Shyfox' }],
        customers: [
          { id: CUSTOMER, clientId: CLIENT, name: 'Rogo' },
          { id: OTHER, clientId: CLIENT, name: 'Ledgerly' },
        ],
        products: [
          {
            id: PRODUCT,
            customerId: CUSTOMER,
            name: 'Rogo',
            projects: [
              { id: PROJECT_A, productId: PRODUCT, name: 'api' },
              { id: PROJECT_B, productId: PRODUCT, name: 'web' },
            ],
          },
          {
            id: OTHER_PRODUCT,
            customerId: OTHER,
            name: 'Ledgerly',
            projects: [{ id: OTHER_PROJECT, productId: OTHER_PRODUCT, name: 'payments' }],
          },
        ],
        repositories: [
          { id: REPO_A, projectId: PROJECT_A, name: 'api', defaultBranch: 'main' },
          { id: REPO_B, projectId: PROJECT_B, name: 'web', defaultBranch: 'main' },
          { id: OTHER_REPO, projectId: OTHER_PROJECT, name: 'payments', defaultBranch: 'main' },
        ],
      }),
    );
    catalog = new RecordingCatalog();
    registerFunctionalAreaCatalog(catalog);
    model = new FakeModelCompletion();
    registerModelCompletion(model);
    registerModelUses(new FakeModelUses());
    registerAskLog(new FakeAskLog());
    configureAsk({ defaultModel: 'fake/qwen', timeoutMs: 1000, captureContent: false });
    state = {
      kind: 'bug',
      clientId: CLIENT,
      title: 'Login loops after SSO',
      description: 'The browser bounces.',
      projectIds: [PROJECT_A],
    };
    tools = workItemChatTools({
      ref: { customerId: CUSTOMER, formId: 'new-bug' },
      customerId: CUSTOMER,
      state: () => state,
      descriptor: () => null,
    });
  });

  afterEach(() => {
    resetWorkItemStore();
    resetWorkItemReader();
    resetWorkSignal();
    resetOrgDirectory();
    resetFunctionalAreaCatalog();
    resetModelCompletion();
    resetAskLog();
    configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
  });

  it('offers only reads and nothing that writes', () => {
    expect(tools.map((t) => t.name)).toEqual([
      'mockup_check',
      'similar_work',
      'work_items_search',
      'functional_areas',
    ]);
  });

  describe('similar_work', () => {
    it("asks over the stored customer's open work, from the draft as it is when called", async () => {
      const mine = await createWorkItem(request({ title: 'SSO redirect fails' }), null);
      await createWorkItem(
        request({ customerId: OTHER, title: 'Ledgerly SSO broken', projectIds: [OTHER_PROJECT] }),
        null,
      );
      model.reply(
        JSON.stringify({
          items: [{ workItem: displayNumber(mine.kind, mine.number), reason: 'The same loop.' }],
        }),
      );
      await expect(call('similar_work')).resolves.toEqual({
        suggestions: [
          {
            workItem: displayNumber(mine.kind, mine.number),
            title: 'SSO redirect fails',
            status: 'todo',
            reason: 'The same loop.',
          },
        ],
      });
      const first = model.requests[0]?.messages[1]?.content ?? '';
      expect(first).toContain('Title: Login loops after SSO');
      expect(first).toContain('SSO redirect fails');
      expect(first).not.toContain('Ledgerly SSO broken');

      state = { ...state, title: 'Sign-in bounces twice' };
      model.reply(JSON.stringify({ items: [] }));
      await expect(call('similar_work')).resolves.toEqual({ suggestions: [] });
      expect(model.requests[1]?.messages[1]?.content).toContain('Title: Sign-in bounces twice');
    });

    it('leaves out the stored work item the draft is', async () => {
      const self = await createWorkItem(request({ title: 'Login loops after SSO' }), null);
      await createWorkItem(request({ title: 'Another one' }), null);
      state = { ...state, workItemId: self.id };
      model.reply(JSON.stringify({ items: [] }));
      await call('similar_work');
      const prompt = model.requests[0]?.messages[1]?.content ?? '';
      expect(prompt).toContain('Another one');
      expect(prompt).not.toContain(`${displayNumber(self.kind, self.number)} (`);
    });

    it('asks nothing while the draft says too little', async () => {
      await createWorkItem(request({ title: 'SSO redirect fails' }), null);
      state = { ...state, kind: null };
      await expect(call('similar_work')).resolves.toEqual({
        suggestions: [],
        note: 'The draft says too little yet.',
      });
      state = { ...state, kind: 'bug', clientId: null };
      await expect(call('similar_work')).resolves.toMatchObject({ suggestions: [] });
      expect(model.requests).toEqual([]);
    });
  });

  describe('work_items_search', () => {
    it("finds the stored customer's work items only, at most the limit", async () => {
      const one = await createWorkItem(request({ title: 'SSO redirect fails' }), null);
      const two = await createWorkItem(request({ title: 'SSO logout' }), null);
      await createWorkItem(
        request({ customerId: OTHER, title: 'SSO for Ledgerly', projectIds: [OTHER_PROJECT] }),
        null,
      );
      const found = (await call('work_items_search', { q: 'SSO' })) as {
        workItems: { workItem: string; title: string }[];
      };
      expect(found.workItems.map((w) => w.title).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'SSO logout',
        'SSO redirect fails',
      ]);
      expect(found.workItems[0]).toEqual({
        workItem: expect.any(String),
        kind: 'request',
        title: expect.any(String),
        status: 'todo',
      });
      expect(found.workItems.map((w) => w.workItem).toSorted((a, b) => a.localeCompare(b))).toEqual(
        [displayNumber(one.kind, one.number), displayNumber(two.kind, two.number)].toSorted(
          (a, b) => a.localeCompare(b),
        ),
      );
      const limited = (await call('work_items_search', { q: 'SSO', limit: 1 })) as {
        workItems: unknown[];
      };
      expect(limited.workItems).toHaveLength(1);
    });
  });

  describe('functional_areas', () => {
    it("follows a project change in the state, and ignores a project not of the customer's", async () => {
      const areas = (await call('functional_areas')) as { areas: { repositoryId: string }[] };
      expect(areas.areas.map((a) => a.repositoryId)).toEqual([REPO_A]);

      state = { ...state, projectIds: [PROJECT_B] };
      await call('functional_areas');
      state = { ...state, projectIds: [PROJECT_A, OTHER_PROJECT] };
      await call('functional_areas');
      state = { ...state, projectIds: [OTHER_PROJECT] };
      const foreign = (await call('functional_areas')) as { areas: unknown[] };
      expect(foreign.areas).toEqual([]);

      expect(catalog.asked).toEqual([[REPO_A], [REPO_B], [REPO_A], []]);
    });

    it('asks nothing while the draft names no project', async () => {
      state = { ...state, projectIds: [] };
      await expect(call('functional_areas')).resolves.toEqual({
        areas: [],
        note: 'The draft names no project yet.',
      });
      expect(catalog.asked).toEqual([]);
    });
  });

  describe('what its chat mounts (chats-read-code 2.1)', () => {
    it('the repositories of the customer’s projects, each at its default branch', async () => {
      state = { ...state, projectIds: [PROJECT_A, PROJECT_B] };
      expect(await mounts(state)).toEqual([{ repositoryId: REPO_A }, { repositoryId: REPO_B }]);
    });

    it('a project of another customer’s in the state mounts nothing', async () => {
      state = { ...state, projectIds: [OTHER_PROJECT] };
      expect(await mounts(state)).toEqual([]);
      state = { ...state, projectIds: [PROJECT_A, OTHER_PROJECT] };
      expect(await mounts(state)).toEqual([{ repositoryId: REPO_A }]);
    });

    it('no projects, or no project list at all, mounts nothing', async () => {
      state = { ...state, projectIds: [] };
      expect(await mounts(state)).toEqual([]);
      state = { kind: 'bug', clientId: CLIENT };
      expect(await mounts(state)).toEqual([]);
    });
  });
});
