import { randomUUID } from 'node:crypto';
import { type SessionEvent, sessionEventSchema } from '@rogo/api-schemas';
import { siteConversationFilesReplySchema, siteFileReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { filesOf } from '../../src/agent-execution/core/assist/site-files.js';
import { siteEventsOf } from '../../src/agent-execution/core/assist/site-filter.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { MOCKUP_GUIDE } from '../../src/work-tracking/core/domain/mockup.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { customerId, productId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const place = `/site/v1/products/${productId}`;
const keyOf = (id: string) => `assist:${id}`;
const AT = '2026-12-15T10:00:00.000Z';
const FILE = '3f1c2f0e-6a57-4b0c-9a57-0a1d6f6f9c11';

type Headers = Record<string, string>;

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function setup(): Promise<SiteFixture> {
  const f = await siteFixture();
  fixture = f;
  const assigned = await request(f.h.app).put('/api/activity-assignments').set(OPERATOR).send({
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: HOSTED_AGENT,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return f;
}

async function current(f: SiteFixture, headers: Headers): Promise<string> {
  const reply = await request(f.app).get(`${place}/conversation`).set(headers).expect(200);
  return (reply.body as { data: { id: string } }).data.id;
}

function stable(text: string, ids: readonly string[] = []): string {
  let out = text;
  for (const [index, id] of ids.entries()) out = out.replaceAll(id, `<id-${index}>`);
  return out
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<uuid>')
    .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, '<time>')
    .replaceAll(/^\[[^\]]+\] /gmu, '[<time>] ');
}

let seq = 0;
function stored(event: Record<string, unknown>): SessionEvent {
  seq += 1;
  return sessionEventSchema.parse({
    id: `ev-${seq}`,
    seq,
    ticketId: 'conv-1',
    turnId: 'turn-1',
    ts: AT,
    ...event,
  });
}
const agent = (event: Record<string, unknown>) => stored({ actor: 'agent', ...event });
const purpose = (name: string, payload: Record<string, unknown>) =>
  agent({ kind: 'purpose.event', purpose: 'assist', name, payload });

function transcript(): SessionEvent[] {
  seq = 0;
  return [
    stored({ actor: 'owner', kind: 'owner.text', text: 'What changed?', clientId: 'c-1' }),
    agent({ kind: 'agent.text', refId: 'msg-1', state: 'done', text: 'Two **things** changed.' }),
    purpose('site.comparison', {
      title: 'Orders list',
      before: { label: 'Today', blocks: [{ kind: 'text', text: 'Orders' }] },
      after: { label: 'Proposed', blocks: [{ kind: 'text', text: 'Orders and totals' }] },
    }),
    purpose('site.image', { fileId: FILE, label: 'Orders page', path: 'docs/orders.png' }),
    purpose('site.file', {
      fileId: FILE,
      key: 'k-1',
      name: 'Plan',
      format: 'markdown',
      version: 2,
      bytes: 12,
      versions: [{ fileId: FILE, version: 1, bytes: 8 }],
    }),
    purpose('site.activity', {
      title: 'This week',
      since: '2026-12-14T00:00:00.000+01:00',
      until: '2026-12-15T00:00:00.000+01:00',
      rows: [{ person: 'Ana', at: '2026-12-14T09:00:00.000+01:00', what: 'Fix totals', size: 'S' }],
      totals: [{ person: 'Ana', changes: 1, S: 1, M: 0, L: 0 }],
      cut: 0,
    }),
    purpose('site.diagram', {
      title: 'How a request moves',
      kind: 'flowchart',
      source: 'flowchart LR\n  A --> B',
    }),
    agent({
      kind: 'agent.questions',
      refId: 'batch-1',
      status: 'asked',
      questions: [{ id: 'q1', question: 'Which page?', options: [{ id: 'o1', label: 'Orders' }] }],
    }),
    agent({
      kind: 'approval.requested',
      refId: 'req-1',
      requestId: 'req-1',
      toolset: 'product',
      tool: 'product_work_create',
      toolSays: 'product.product_work_create {}',
      args: { draft: { kind: 'bug', title: 'Export fails' } },
      reason: 'You asked for it.',
      policy: 'needs approval: work.edit',
    }),
  ];
}

async function makeTool(id: string, sub: string) {
  const conversation = await getAskService().conversationOf(id);
  if (conversation === null) throw new Error('no conversation');
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: sub });
  const tool = mounted.toolsets
    .flatMap((server) => server.tools)
    .find((one) => one.name === 'site_make_file');
  if (tool === undefined) throw new Error('site_make_file not mounted');
  return (input: Record<string, unknown>) =>
    tool.handler(input, undefined as never) as Promise<{ key: string; version: number }>;
}

describe('site conversation baselines', () => {
  it('turns a stored transcript of every kind into the same site events', () => {
    const events = siteEventsOf(transcript());
    expect(events.map((event) => event.type)).toMatchSnapshot();
    expect(events).toMatchSnapshot();
  });

  it('folds agent files and their versions into the same list', () => {
    expect(filesOf(siteEventsOf(transcript()))).toMatchSnapshot();
  });

  it('lists the same files of a conversation with versions', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    const first = await make({ name: 'Plan', format: 'markdown', content: '# Plan\n' });
    await make({ name: 'Plan', format: 'markdown', content: '# Plan v2\n', revises: first.key });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await make({ name: 'Rows', format: 'csv', content: 'a,b\n1,2\n' });
    const reply = await request(f.app)
      .get(`${place}/conversation/files`)
      .set(ada.headers)
      .expect(200);
    const files = siteConversationFilesReplySchema.parse(reply.body).data.files;
    expect(JSON.parse(stable(JSON.stringify(files), [id]))).toMatchSnapshot();
  });

  it('lists conversations in the same pages', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const first = await current(f, ada.headers);
    await request(f.app)
      .post(`${place}/conversation/next`)
      .set(ada.headers)
      .send({ clientId: randomUUID() });
    const reply = await request(f.app).get(`${place}/conversations`).set(ada.headers).expect(200);
    expect(JSON.parse(stable(JSON.stringify(reply.body), [first]))).toMatchSnapshot();
  });

  it('frames a site message with viewing and files the same way', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const parent = await f.area('Payments', {
      repositoryId: await f.repository(TEST_IDS.projectId),
    });
    const id = await current(f, ada.headers);
    const upload = await request(f.app)
      .post(`${place}/conversation/files?name=notes.md&contentType=text%2Fmarkdown`)
      .set(ada.headers)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('# notes\n'));
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    const file = siteFileReplySchema.parse(upload.body).data;
    await request(f.app)
      .post(`${place}/conversations/${id}/messages`)
      .set(ada.headers)
      .send({
        clientId: 'c-1',
        text: 'Look at this',
        viewing: [{ kind: 'area', id: parent.id }],
        fileIds: [file.id],
      })
      .expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(id));
    const sent = f.h.intake.sessions.given(keyOf(id)).at(-1) ?? '';
    expect(stable(sent, [id, file.id, file.id.slice(0, 8)])).toMatchSnapshot();
  });

  it('assembles the same site prompt', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    await request(f.app)
      .post(`${place}/conversations/${id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-1', text: 'Hello' })
      .expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(id));
    const prompt = f.h.intake.sessions.lastOpen(keyOf(id)).params.systemPromptAppend ?? '';
    expect(stable(prompt, [id])).toMatchSnapshot();
  });

  it('keeps the mockup guide text', () => {
    expect(MOCKUP_GUIDE).toBe(MOCKUP_GUIDE_AT_BASELINE);
  });
});

const MOCKUP_GUIDE_AT_BASELINE = [
  'When asked for a wireframe or a UI change, draw one realistic HTML screen mockup in the `mockup` field, as { title, html }, instead of a wireframe fence in a markdown field.',
  'Read the real screen first. Use its actual labels and layout, in Rogo’s look: show only the part that changes plus enough surrounding UI to place it. Show before and after, side by side or with a working toggle, and mark what changed, moved, was added or removed.',
  'Write one complete <!doctype html><html> document. Mark the current screen data-mockup="before" and the proposed screen data-mockup="after". Keep it self-contained: no external src, href, srcset, CSS @import or url() loads. Inline CSS and scripts for toggles and tabs are allowed; the page isolates them.',
  'Use the CSS variables supplied by the frame: var(--background), var(--foreground), var(--card), var(--card-foreground), var(--border), var(--muted), var(--muted-foreground), var(--primary), var(--primary-foreground), var(--accent), var(--success), var(--warning), var(--destructive), var(--info). These are actual CSS colors and follow the app’s light/dark theme. Avoid fixed light backgrounds and raw palette colors.',
  'Keep HTML under 307200 UTF-8 bytes. Call mockup_check({ title, html }), repair any refusals, then propose({ changes: { mockup: { title, html } }, rationale }). The person previews it and accepts or dismisses it; Accept uploads the HTML and inserts its attachment into the description. Do not upload or invent attachment ids yourself.',
].join('\n');
