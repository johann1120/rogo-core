// The Ask framework's starts (_plans/intake-reruns-and-ask-about-intake.md, 4.1–4.4), over fakes,
// with a stand-in kind beside the `cr` one — what Phase 6's `intake` and `ask` starts lean on:
//
// - a kind is one registry entry: a second of the same kind is refused; a start of a kind not
//   registered, or with no subject where its kind needs one, is BAD_START; a start whose customer is
//   refused by its kind (plain Ask with none) says so, and a subject that is not there is NOT_FOUND;
// - the row is written with the kind's `type`, the start in its ref (kind, subject, name, title) and
//   the prompt the kind's lines head; plain Ask (no subject) is one per person and customer;
// - a `firstAsk` is the person's message, through the base's one inbound path, after the open;
// - who reads and joins is the kind's permission, read off the conversation's type.

import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import {
  AskService,
  askSystemPromptOf,
} from '../../../src/agent-execution/core/assist/AskService.js';
import { AskRefusedError } from '../../../src/agent-execution/core/assist/errors.js';
import { assistAccess } from '../../../src/agent-execution/core/assist/purpose.js';
import type { AskStartKind } from '../../../src/agent-execution/core/assist/starts.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { PermissionRule } from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { registerSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { crAskStarts } from '../../_helpers/ask-cr.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const AGENT = '00000000-0000-4000-8000-000000000101';
const ADA = 'auth0|ada';

function claudeAgent(): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id: AGENT,
    description: 'auto-session-claude-sonnet-5-5-medium',
    type: 'model',
    family: 'anthropic',
    ...agentProfileFields('auto-session-claude-sonnet-5-5-medium'),
    modelEntryId: null,
    modelEntry: null,
    configuration: { parameters: {} },
    isActive: true,
    createdAt: created,
    updatedAt: created,
  });
}

// Plain Ask as Phase 6 will add it: no subject, the person's only customer, none refused.
function plainAsk(customers: () => string[]): AskStartKind {
  return {
    kind: 'ask',
    hasSubject: false,
    type: 'ask',
    read: 'work.view',
    customerOf: (start) => {
      const mine = customers();
      if (start.customerId !== undefined) {
        return Promise.resolve(mine.includes(start.customerId) ? start.customerId : null);
      }
      if (mine.length === 0) {
        return Promise.reject(new AskRefusedError('NO_CUSTOMER', 'You have no customer.'));
      }
      return Promise.resolve(mine.length === 1 ? (mine[0] ?? null) : null);
    },
    subjectOf: () =>
      Promise.resolve({
        name: 'Ask',
        title: 'Ask',
        promptLines: 'You help a person with their work in Rogo.',
        intro: 'The person opened you. Wait: they ask.',
      }),
    codeOf: () => Promise.resolve([]),
  };
}

// A purpose rule read for a conversation of this type.
const ruleOf = (rule: unknown, type: string | null) =>
  (rule as Extract<PermissionRule, (scope: never) => unknown>)({ type, customerId: CUSTOMER });

withSessionTestGrants();

describe('AskService — its starts', () => {
  let host: RecordingSessionHost;
  let store: FakeConversationStore;
  let customers: string[];
  let delivered: { key: string; text: string; by: string; queue?: boolean }[];
  let service: AskService;
  let n: number;

  beforeEach(async () => {
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    host = new RecordingSessionHost();
    store = new FakeConversationStore();
    customers = [CUSTOMER];
    delivered = [];
    n = 0;
    const starts = crAskStarts({
      customerOf: () => Promise.resolve(null),
      subjectOf: () => Promise.resolve(null),
      crOf: () => Promise.resolve(null),
      customerOfRepository: () => Promise.resolve(null),
    }).add(plainAsk(() => customers));
    service = new AskService({
      store: () => store,
      host: () => host,
      access: () =>
        ({ canOpen: () => Promise.resolve({ ok: true }) }) as unknown as IConversationAccess,
      starts,
      agentFor: () => Promise.resolve(AGENT),
      agentOf: (id) => Promise.resolve(id === AGENT ? claudeAgent() : null),
      folderOf: (id) => Promise.resolve(`/data/assist/${id}`),
      deliver: (key, input) => {
        delivered.push({
          key,
          text: input.text,
          by: input.by,
          ...(input.queue !== undefined && { queue: input.queue }),
        });
        return Promise.resolve('sent');
      },
      logger: pino({ level: 'silent' }),
      newId: () => {
        n += 1;
        return `conv-${String(n)}`;
      },
    });
  });

  it('a kind is one entry: a second of the same kind is refused', () => {
    expect(() => service.starts.add(plainAsk(() => customers))).toThrow(/already registered/);
    expect(service.starts.kinds()).toEqual(['cr', 'ask']);
  });

  it('refuses a kind not registered, and a subject its kind needs and was not given', async () => {
    await expect(service.open({ kind: 'intake', subjectId: 'x' }, ADA)).rejects.toMatchObject({
      code: 'BAD_START',
      status: 400,
    });
    await expect(service.open({ kind: 'cr' }, ADA)).rejects.toMatchObject({ code: 'BAD_START' });
  });

  it('a subject that is not there is NOT_FOUND; plain Ask with no customer is NO_CUSTOMER', async () => {
    await expect(
      service.open({ kind: 'cr', subjectId: '00000000-0000-4000-8000-0000000000a1' }, ADA),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    customers = [];
    await expect(service.open({ kind: 'ask' }, ADA)).rejects.toMatchObject({
      code: 'NO_CUSTOMER',
      status: 422,
    });
  });

  it('writes the kind’s type and the start, and heads the prompt with the kind’s lines', async () => {
    const view = await service.open({ kind: 'ask' }, ADA);
    expect(view).toMatchObject({
      purpose: 'assist',
      type: 'ask',
      customerId: CUSTOMER,
      sessionKey: 'assist:conv-1',
      ref: { kind: 'ask', name: 'Ask', title: 'Ask' },
    });
    expect(view.ref).not.toHaveProperty('subjectId');
    const { params } = host.lastOpen('assist:conv-1');
    expect(params.systemPromptAppend).toBe(
      askSystemPromptOf({ promptLines: 'You help a person with their work in Rogo.' }, false, true),
    );
    expect(params.initialPrompt).toMatch(/The person opened you\. Wait: they ask\.$/);
  });

  it('plain Ask is one per person and customer', async () => {
    const first = await service.open({ kind: 'ask' }, ADA);
    expect((await service.open({ kind: 'ask' }, ADA)).id).toBe(first.id);
    const OTHER = '00000000-0000-4000-8000-0000000000c2';
    customers = [CUSTOMER, OTHER];
    const other = await service.open({ kind: 'ask', customerId: OTHER }, ADA);
    expect(other.id).not.toBe(first.id);
    expect(other.customerId).toBe(OTHER);
    expect(store.rows.size).toBe(2);
  });

  it('a firstAsk is the person’s first message, after the open, through the base', async () => {
    const open = vi.spyOn(host, 'open');
    const view = await service.open({ kind: 'ask', firstAsk: '  What is waiting on me?  ' }, ADA);
    expect(open).toHaveBeenCalledTimes(1);
    expect(delivered).toEqual([
      { key: view.sessionKey, text: 'What is waiting on me?', by: ADA, queue: true },
    ]);
    // On the open one too: it is a message, not an opening.
    await service.open({ kind: 'ask', firstAsk: 'And now?' }, ADA);
    expect(delivered.at(-1)).toMatchObject({ key: view.sessionKey, text: 'And now?' });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('who reads and joins is the kind’s permission, by the conversation’s type', () => {
    const access = assistAccess(service.starts);
    expect(access.open).toBe('work.edit');
    expect(access.write).toBe('work.edit');
    expect(ruleOf(access.read, 'change_request')).toBe('cr.view');
    expect(ruleOf(access.read, 'ask')).toBe('work.view');
    expect(ruleOf(access.join, 'ask')).toBe('work.view');
    // A type no kind claims reads as the CR assistant always did.
    expect(ruleOf(access.read, null)).toBe('cr.view');
  });
});

// An Ask conversation's view for one customer.
const view = (customerId: string | null) =>
  ({ id: 'conv-1', customerId, ref: { kind: 'ask' } }) as unknown as Parameters<
    AskService['workspaceOf']
  >[0];

// The Ask service with one kind of its own and, given one, the composition root's customerCode.
function serviceWith(customerCode?: (customerId: string) => Promise<unknown[]>): AskService {
  const own: AskStartKind = {
    ...plainAsk(() => [CUSTOMER]),
    codeOf: () => Promise.resolve([{ repositoryId: 'repo-own', branch: 'feature' }]),
  };
  return new AskService({
    store: () => new FakeConversationStore(),
    host: () => new RecordingSessionHost(),
    access: () => ({}) as unknown as IConversationAccess,
    starts: crAskStarts({
      customerOf: () => Promise.resolve(null),
      subjectOf: () => Promise.resolve(null),
      crOf: () => Promise.resolve(null),
      customerOfRepository: () => Promise.resolve(null),
    }).add(own),
    ...(customerCode === undefined ? {} : { customerCode: customerCode as AskServiceDepsCode }),
    agentFor: () => Promise.resolve(AGENT),
    agentOf: () => Promise.resolve(null),
    folderOf: (id) => Promise.resolve(`/data/assist/${id}`),
    logger: pino({ level: 'silent' }),
  });
}

// Every Ask reads the customer's code besides its kind's (the composition root's `customerCode`):
// the kind's first, so its branch wins for its repository; nothing for another customer's.
describe('AskService — the code an Ask reads', () => {
  it("reads the kind's code, then the customer's repositories and live worktrees", async () => {
    const seen: string[] = [];
    const service = serviceWith((customerId) => {
      seen.push(customerId);
      return Promise.resolve([
        { repositoryId: 'repo-own' },
        { kind: 'folder', name: 'repo worktrees', path: '/src/repo/_worktrees' },
      ]);
    });
    expect(await service.workspaceOf(view(CUSTOMER), EVERYONE)).toEqual([
      { repositoryId: 'repo-own', branch: 'feature' },
      { repositoryId: 'repo-own' },
      { kind: 'folder', name: 'repo worktrees', path: '/src/repo/_worktrees' },
    ]);
    expect(seen).toEqual([CUSTOMER]);
  });

  it("reads the kind's code alone without it, and nothing with no customer", async () => {
    expect(await serviceWith().workspaceOf(view(CUSTOMER), EVERYONE)).toEqual([
      { repositoryId: 'repo-own', branch: 'feature' },
    ]);
    expect(
      await serviceWith(() => Promise.resolve([{ repositoryId: 'x' }])).workspaceOf(
        view(null),
        EVERYONE,
      ),
    ).toEqual([]);
  });
});

type AskServiceDepsCode = NonNullable<ConstructorParameters<typeof AskService>[0]['customerCode']>;
