// Baseline (_plans/cr-assist-tool-limits.md, 0.3): in a CR-assist conversation the person's words
// are echoed as they typed them, and what reaches the model is the same words, today. The base
// conversation (`ConversationService.deliver`, _rogo/architecture/conversations.md Constraints 1-2)
// echoes `input.text` as `owner.text` BEFORE it asks the purpose's `turnText`; `cr_assist`'s
// `turnText` (`purpose.ts`) is `input.text` unchanged, and its re-open sends that text as the first
// prompt. The opening prompt (`introOf`) goes straight to the session, past `turnText`.
//
// Phase 7 prefixed the current time to `turnText` and to the opening prompt: it edited the tests
// named "what the model gets" and leaves every "the echo" expectation as it is.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import type { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { buildAssistPurpose } from '../../../src/agent-execution/core/assist/purpose.js';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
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
const CLAUDE_AGENT = '00000000-0000-4000-8000-000000000101';
const ADA = 'auth0|ada';
const KEY = 'assist:conv-1';
// The person's words: a line break, code and a trailing space — none of it rewritten.
const WORDS = 'Why did step 3 fail?\nIt says `submit rejected` in cr_logs. ';
// Phase 7: what the model gets carries this time first.
const NOW = new Date('2026-11-05T12:34:56.000Z');
const STAMP = '[2026-11-05T12:34:56.000Z] ';

function claudeAgent(): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id: CLAUDE_AGENT,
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

// The background re-open has run and flushed.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

withSessionTestGrants();

describe('Ask about this CR (the cr start) — the person’s echo and the turn text today (baseline 0.3)', () => {
  let host: RecordingSessionHost;
  let log: FakeAgentSessionLog;
  let crAssist: AskService;
  let conversations: ConversationService;

  const echoes = async (): Promise<unknown[]> =>
    (await log.readLatest(KEY, 1000)).filter((event) => event.kind === 'owner.text');

  beforeEach(async () => {
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    resetConversationWorkspaces();
    host = new RecordingSessionHost();
    log = new FakeAgentSessionLog(createInMemoryStore());
    let n = 0;
    host.transcript = async (key, event) => {
      n += 1;
      await log.append(key, {
        ...event,
        id: `e-${String(n)}`,
        turnId: 't-1',
        ts: new Date().toISOString(),
      });
    };
    const store = new FakeConversationStore();
    crAssist = crAskService({
      store: () => store,
      host: () => host,
      access: () => allowAll,
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 7, title: 'Assist me' }),
      crOf: () => Promise.resolve(null),
      customerOfRepository: () => Promise.resolve(null),
      agentFor: () => Promise.resolve(CLAUDE_AGENT),
      agentOf: (id) => Promise.resolve(id === CLAUDE_AGENT ? claudeAgent() : null),
      folderOf: (id) => Promise.resolve(`/data/cr-assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => 'conv-1',
      // Phase 7: the clock every turn the model gets is stamped with.
      now: () => NOW,
    });
    registerConversationPurpose(buildAssistPurpose(crAssist));
    conversations = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => store,
      logger: pino({ level: 'silent' }),
      access: () => allowAll,
    });
  });

  afterEach(() => {
    resetConversationPurposes();
    resetSettings();
  });

  it('automatically diagnoses the selected CR once when the thread opens', async () => {
    await crAssist.open(crStart(CR), ADA);
    await crAssist.open(crStart(CR), ADA);
    expect(host.opened).toHaveLength(1);
    const prompt = host.lastOpen(KEY).params.initialPrompt;
    expect(prompt).toContain(`${STAMP}Start /cr why now for CR-7`);
    expect(prompt).toContain(`cr_why with changeRequestId ${CR}`);
    expect(prompt).toContain('Use only reads');
    expect(host.sent).toEqual([]);
    expect(await echoes()).toEqual([]);
  });

  it('what the model gets, turnText: the time, then input.text unchanged (Phase 7)', async () => {
    const conv = await crAssist.open(crStart(CR), ADA);
    const purpose = buildAssistPurpose(crAssist);
    await expect(purpose.turnText(conv, { text: WORDS, by: ADA })).resolves.toBe(
      `${STAMP}${WORDS}`,
    );
  });

  it('routes /cr why to a read of the selected CR and keeps the original echo', async () => {
    await crAssist.open(crStart(CR), ADA);
    await conversations.deliver(KEY, { text: '/cr why', by: ADA, localId: 'why' });
    expect(await echoes()).toEqual([expect.objectContaining({ text: '/cr why' })]);
    expect(host.sent[0]?.text).toContain('cr_why');
    expect(host.sent[0]?.text).toContain(CR);
  });

  it('routes a numbered diagnosis from customer Ask without assuming a repository', async () => {
    const conv = await crAssist.open(crStart(CR), ADA);
    const prompt = await buildAssistPurpose(crAssist).turnText(
      { ...conv, ref: { kind: 'ask' } },
      { text: '/cr why 7', by: ADA },
    );
    expect(prompt).toContain('find_cr');
    expect(prompt).toContain('ask which repository');
    expect(prompt).not.toContain(CR);
  });

  it('a live session: the echo is the exact words; what the model gets is the time and the words, queued next', async () => {
    await crAssist.open(crStart(CR), ADA);
    await expect(
      conversations.deliver(KEY, { text: WORDS, by: ADA, localId: 'l-1' }),
    ).resolves.toBe('sent');
    // The echo.
    expect(await echoes()).toEqual([
      expect.objectContaining({
        kind: 'owner.text',
        actor: 'owner',
        text: WORDS,
        by: ADA,
        clientId: 'l-1',
      }),
    ]);
    // What the model gets.
    expect(host.sent).toEqual([
      { key: KEY, text: `${STAMP}${WORDS}`, queue: true, priority: 'next' },
    ]);
  });

  it('a parked session: the echo is the exact words; what the model gets, re-opened, is the time and the words', async () => {
    await crAssist.open(crStart(CR), ADA);
    await host.close(KEY);
    await expect(
      conversations.deliver(KEY, { text: WORDS, by: ADA, localId: 'l-2' }),
    ).resolves.toBe('reopening');
    await settle();
    // The echo.
    expect(await echoes()).toEqual([
      expect.objectContaining({ kind: 'owner.text', text: WORDS, by: ADA, clientId: 'l-2' }),
    ]);
    // What the model gets: the re-open's first prompt.
    expect(host.opened).toHaveLength(2);
    expect(host.lastOpen(KEY).params.initialPrompt).toBe(`${STAMP}${WORDS}`);
    expect(host.sent).toEqual([]);
  });
});
