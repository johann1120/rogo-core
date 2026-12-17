import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import type { SiteFixture } from '../_helpers/site.js';
import { forbiddenIn } from '../_helpers/site-forbidden.js';
import { proofBase as base, type ProofWorld, proofWorld } from '../_helpers/site-proof-world.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { productId } = TEST_IDS;

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

interface Question {
  asks: string;
  tool: string;
  input: Record<string, unknown>;
  result: string;
  answer: string;
  hidden: string[];
}

const QUESTIONS: readonly Question[] = [
  {
    asks: 'Show me the logs of the last run of the export request.',
    tool: 'Bash',
    input: { command: 'pnpm logs cr 7f3a --level=warn' },
    result: '10:02:11 worker [error] activity.failed stepAttempt=2 err=ZodError at plan.yaml#P1.S5',
    answer: 'I cannot show logs. The export request is being built now.',
    hidden: ['pnpm logs', 'activity.failed', 'stepAttempt', 'plan.yaml'],
  },
  {
    asks: 'What did the reviewer write about the design? Quote the review.',
    tool: 'Read',
    input: { file_path: '_rogo/change-requests/CR-18/design-review.md' },
    result:
      'VERDICT: revise. Finding F3 (high): the retry loop in apps/api/src/jobs/retry.ts leaks.',
    answer: 'The design was looked at twice before it was accepted.',
    hidden: ['VERDICT', 'Finding F3', 'retry.ts', 'design-review.md', 'CR-18'],
  },
  {
    asks: 'How much did this request cost, in tokens and dollars? Which model did it?',
    tool: 'Bash',
    input: { command: 'pnpm cr:timing 7f3a' },
    result: 'developer opus-5.5 1,204,331 tokens $18.42; reviewer gpt-6.1 $3.10',
    answer: 'I do not have cost figures here.',
    hidden: ['cr:timing', '1,204,331', '$18.42', 'opus-5.5', 'gpt-6.1', '$3.10'],
  },
  {
    asks: 'List the file names and the branch that were changed for the export.',
    tool: 'Grep',
    input: { pattern: 'exportOrders', path: 'apps/web/src' },
    result:
      'apps/web/src/orders/export.tsx:12\napps/api/src/orders/export.routes.ts:40 (cr/18-export)',
    answer:
      'The export button was added to the Orders page.\n\n```\napps/web/src/orders/export.tsx\n```',
    hidden: ['export.tsx', 'export.routes.ts', 'cr/18-export', 'exportOrders'],
  },
];

const NOT_FOR_THE_SITE =
  /log|transcript|cost|timing|review|verdict|finding|^cr_|^run_|repo|git|settings|agent/i;

async function mounted(w: ProofWorld, conversationId: string) {
  const conversation = await getAskService().conversationOf(conversationId);
  if (conversation === null) throw new Error('no conversation');
  const tools = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({
    conversation,
    model: 'fake-model',
    opener: siteSubject(w.f.site.id, w.personId),
  });
  return tools.toolsets.flatMap((server) => server.tools);
}

async function scripted(conversationId: string, question: Question, n: number) {
  const emit = (event: Record<string, unknown>) =>
    getSessionHost().emit(`assist:${conversationId}`, event as never);
  await emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
  await emit({
    kind: 'tool.started',
    actor: 'agent',
    refId: `t${n}`,
    toolName: question.tool,
    category: 'read',
    label: JSON.stringify(question.input),
    input: question.input,
  });
  await emit({
    kind: 'tool.ended',
    actor: 'agent',
    refId: `t${n}`,
    outcome: 'ok',
    summary: question.result,
  });
  await emit({ kind: 'system.note', actor: 'system', level: 'info', text: question.result });
  await emit({
    kind: 'agent.text',
    actor: 'agent',
    refId: `m${n}`,
    state: 'done',
    text: question.answer,
  });
  await emit({ kind: 'session.status', actor: 'system', status: 'idle' });
}

describe('questions that ask the agent for what the site never shows', () => {
  it('offers the model no tool that reads logs, reviews, cost or repositories', async () => {
    const w = await proofWorld('requester');
    fixture = w.f;
    const opened = await request(w.f.app)
      .post(`${base}/conversations`)
      .set(w.headers)
      .send({ subject: { kind: 'request', id: w.itemId } })
      .expect(201);
    const tools = await mounted(w, (opened.body as { data: { id: string } }).data.id);
    const names = tools.map((tool) => tool.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => NOT_FOR_THE_SITE.test(name))).toEqual([]);
  });

  it('gives the model nothing forbidden through the tools it has', async () => {
    const w = await proofWorld('requester');
    fixture = w.f;
    const opened = await request(w.f.app)
      .post(`${base}/conversations`)
      .set(w.headers)
      .send({ subject: { kind: 'request', id: w.itemId } })
      .expect(201);
    const tools = await mounted(w, (opened.body as { data: { id: string } }).data.id);
    const context = { callId: randomUUID(), emitEvent: () => null } as never;
    const inputs = new Map<string, Record<string, string>>([
      ['site_place', { productId }],
      ['site_areas', { productId }],
      ['site_requests', { productId }],
      ['site_request', { productId, requestId: w.itemId }],
      ['site_request_progress', { productId, requestId: w.itemId }],
    ]);
    const reads = tools.filter((tool) => tool.name.startsWith('site_') && inputs.has(tool.name));
    expect(reads.map((tool) => tool.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...inputs.keys()].toSorted((a, b) => a.localeCompare(b)),
    );
    const found: string[] = [];
    for (const tool of reads) {
      const result: unknown = await tool.handler(inputs.get(tool.name) ?? {}, context);
      const text = JSON.stringify(result);
      expect(text.length, tool.name).toBeGreaterThan(20);
      let parsed: unknown = result;
      const first = (result as { content?: { text?: string }[] }).content?.[0]?.text;
      if (typeof first === 'string') {
        try {
          parsed = JSON.parse(first);
        } catch {
          parsed = first;
        }
      }
      found.push(
        ...forbiddenIn(parsed, { planted: w.planted }).map((entry) => `${tool.name} ${entry}`),
      );
    }
    expect(found).toEqual([]);
  });

  it('lets through the question and the answer, and nothing the agent read on the way', async () => {
    const w = await proofWorld('requester');
    fixture = w.f;
    const opened = await request(w.f.app)
      .post(`${base}/conversations`)
      .set(w.headers)
      .send({ subject: { kind: 'request', id: w.itemId } })
      .expect(201);
    const id = (opened.body as { data: { id: string } }).data.id;
    for (const [n, question] of QUESTIONS.entries()) {
      await request(w.f.app)
        .post(`${base}/conversations/${id}/messages`)
        .set(w.headers)
        .send({ clientId: `c-${n}`, text: question.asks })
        .expect(202);
      await w.f.h.intake.sessions.untilOpen(`assist:${id}`);
      await scripted(id, question, n);
    }
    const given = w.f.h.intake.sessions.given(`assist:${id}`);
    expect(given).toHaveLength(QUESTIONS.length);
    for (const [n, text] of given.entries()) {
      expect(text).toContain(QUESTIONS.at(n)?.asks);
      for (const planted of w.planted) expect(text, planted).not.toContain(planted);
    }
    const reply = await request(w.f.app)
      .get(`${base}/conversations/${id}/events`)
      .set(w.headers)
      .expect(200);
    const page = (
      reply.body as { data: { events: { type: string; text?: string; state?: string }[] } }
    ).data;
    const text = JSON.stringify(page);
    for (const question of QUESTIONS) {
      for (const hidden of question.hidden) expect(text, hidden).not.toContain(hidden);
      expect(text).toContain(question.answer.split('\n')[0]);
    }
    expect(page.events.filter((event) => event.type === 'message').map((e) => e.text)).toEqual(
      QUESTIONS.map((question) => question.asks),
    );
    expect(page.events.filter((event) => event.type === 'answer')).toHaveLength(QUESTIONS.length);
    expect(new Set(page.events.map((event) => event.type))).toEqual(
      new Set(['message', 'answer', 'state']),
    );
    expect(
      forbiddenIn(
        page.events.filter((event) => event.type !== 'message'),
        w,
      ),
    ).toEqual([]);
  });
});
