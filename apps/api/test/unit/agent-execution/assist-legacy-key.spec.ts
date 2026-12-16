// A CR assistant conversation from before the Ask framework (_plans/intake-reruns-and-ask-about-
// intake.md, 4.4, decision 1): its row as the migration leaves it (`..._assist_replaces_cr_assist`:
// purpose `assist`, its ref gaining the start, its `session_key` still `cr-assist:<id>`) keeps
// working after the upgrade, on the base and through the Ask service:
//
// - its key resolves to the `assist` purpose, claimed (not `plain`), and the base finds it by id
//   and by key; a second purpose claiming `cr-assist` is refused at registration;
// - the person's open one on the CR is found again by a new open (no second conversation);
// - a parked one re-opens on the next message: under its old key, its old folder root (the
//   harness transcript, the hosted resume anchor, lives under it) and its old owner feature;
// - its transcript is read by its key, which did not change.
// A row the migration did not reach (a ref of the CR alone) is still read as a `cr` start.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import type { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { buildAssistPurpose } from '../../../src/agent-execution/core/assist/purpose.js';
import { askRefOf } from '../../../src/agent-execution/core/assist/starts.js';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  purposeOfKey,
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { resetConversationWorkspaces } from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { crAskService, crStart } from '../../_helpers/ask-cr.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const CR = '00000000-0000-4000-8000-0000000000a1';
const AGENT = '00000000-0000-4000-8000-000000000101';
const ADA = 'auth0|ada';
const OLD = '00000000-0000-4000-8000-0000000000d1';
const OLD_KEY = `cr-assist:${OLD}`;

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

const allowAll = {
  canOpen: () => Promise.resolve({ ok: true }),
  canWrite: () => Promise.resolve({ ok: true }),
} as unknown as IConversationAccess;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

withSessionTestGrants();

describe('a CR assistant conversation after the upgrade (4.4, decision 1)', () => {
  let host: RecordingSessionHost;
  let store: FakeConversationStore;
  let log: FakeAgentSessionLog;
  let ask: AskService;
  let base: ConversationService;

  beforeEach(async () => {
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    resetConversationWorkspaces();
    host = new RecordingSessionHost();
    log = new FakeAgentSessionLog(createInMemoryStore());
    let n = 0;
    // The base's echo lands in the transcript through the host, as in production.
    host.transcript = async (key, event) => {
      n += 1;
      await log.append(key, {
        ...event,
        id: `e-${String(n)}`,
        turnId: 't-1',
        ts: new Date().toISOString(),
      });
    };
    store = new FakeConversationStore();
    ask = crAskService({
      store: () => store,
      host: () => host,
      access: () => allowAll,
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 7, title: 'Assist me' }),
      crOf: () => Promise.resolve(null),
      customerOfRepository: () => Promise.resolve(null),
      agentFor: () => Promise.resolve(AGENT),
      agentOf: (id) => Promise.resolve(id === AGENT ? claudeAgent() : null),
      // As wiring picks the root: by the key's prefix.
      folderOf: (id, key) => {
        const root = key.startsWith('cr-assist:') ? 'cr-assist' : 'assist';
        return Promise.resolve(`/data/${root}/${id}`);
      },
      logger: pino({ level: 'silent' }),
      newId: () => '00000000-0000-4000-8000-0000000000d2',
    });
    registerConversationPurpose(buildAssistPurpose(ask));
    base = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => store,
      logger: pino({ level: 'silent' }),
      access: () => allowAll,
    });
    // The row as the migration leaves it.
    await store.create({
      id: OLD,
      purpose: 'assist',
      type: 'change_request',
      ref: {
        changeRequestId: CR,
        changeRequestNumber: 7,
        kind: 'cr',
        subjectId: CR,
        title: 'Ask about CR-7',
      },
      customerId: CUSTOMER,
      openedBy: ADA,
      activityType: 'assist',
      agentId: AGENT,
      sessionKey: OLD_KEY,
    });
    // Its transcript, under its key, from before.
    await log.append(OLD_KEY, {
      kind: 'owner.text',
      actor: 'owner',
      text: 'What is going on?',
      by: ADA,
      id: 'e-0',
      turnId: 't-0',
      ts: '2026-11-01T00:00:00.000Z',
    } as never);
  });

  afterEach(() => {
    resetConversationPurposes();
    resetSettings();
  });

  it('its key resolves to assist, claimed; the base finds it by id and by key', async () => {
    expect(purposeOfKey(OLD_KEY)).toMatchObject({
      purpose: { id: 'assist' },
      id: OLD,
      claimed: true,
    });
    expect(purposeOfKey('assist:x')).toMatchObject({ purpose: { id: 'assist' }, claimed: true });
    // eslint-disable-next-line unicorn/no-array-callback-reference -- `ConversationService.find` by id, not an array's.
    await expect(base.find(OLD)).resolves.toMatchObject({
      id: OLD,
      purpose: 'assist',
      sessionKey: OLD_KEY,
      state: 'open',
    });
    await expect(base.isConversationOpen(OLD_KEY)).resolves.toBe(true);
  });

  it('no other purpose may claim the legacy prefix', () => {
    expect(() => {
      registerConversationPurpose({
        id: 'other',
        keyPrefix: 'cr-assist',
        find: () => Promise.resolve(null),
        access: buildAssistPurpose(ask).access,
        turnText: () => Promise.resolve('x'),
      });
    }).toThrow(/claim one key prefix \(cr-assist\)/);
  });

  it('a new open on the CR finds it again: no second conversation, no new session', async () => {
    const view = await ask.open(crStart(CR), ADA);
    expect(view).toMatchObject({ id: OLD, sessionKey: OLD_KEY });
    expect(store.rows.size).toBe(1);
    expect(host.opened).toEqual([]);
  });

  it('parked, it re-opens on the next message under its old key, folder root and owner', async () => {
    await expect(
      base.deliver(OLD_KEY, { text: 'And now?', by: ADA, localId: 'l-1' }),
    ).resolves.toBe('reopening');
    await settle();
    expect(host.opened).toHaveLength(1);
    const open = host.lastOpen(OLD_KEY);
    expect(open.params.cwd).toBe(`/data/cr-assist/${OLD}`);
    expect(open.owner).toMatchObject({ kind: 'feature', feature: 'cr-assist', id: OLD });
    expect(open.params.initialPrompt).toMatch(/And now\?$/);
    // The transcript is the key's: the old turn and the new echo, one after the other.
    const texts = (await log.readLatest(OLD_KEY, 100))
      .filter((event) => event.kind === 'owner.text')
      .map((event) => (event as { text?: string }).text);
    expect(texts).toEqual(['What is going on?', 'And now?']);
  });

  it('a ref the migration did not reach is still a cr start', () => {
    expect(askRefOf({ changeRequestId: CR, changeRequestNumber: 7 })).toMatchObject({
      kind: 'cr',
      subjectId: CR,
    });
    expect(askRefOf({ kind: 'cr', subjectId: CR })).toMatchObject({ kind: 'cr', subjectId: CR });
    expect(askRefOf(null)).toBeNull();
  });

  it('a new conversation gets the assist prefix and the assist folder root', async () => {
    await store.close(OLD, new Date());
    const view = await ask.open(crStart(CR), ADA);
    expect(view.sessionKey).toBe('assist:00000000-0000-4000-8000-0000000000d2');
    expect(host.lastOpen(view.sessionKey).params.cwd).toBe(
      '/data/assist/00000000-0000-4000-8000-0000000000d2',
    );
  });
});
