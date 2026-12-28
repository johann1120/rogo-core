import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type SessionToolContext,
  SessionToolImage,
} from '../../src/agent-execution/core/ports/session-tools.js';
import { markdownBlocks } from '../../src/agent-execution/infrastructure/documents/markdown-blocks.js';
import { pdfDocument } from '../../src/agent-execution/infrastructure/documents/pdf-document.js';
import { configureAsk } from '../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../src/models/core/ask/ports/AskLog.port.js';
import {
  type CompletionRequest,
  registerModelCompletion,
  resetModelCompletion,
} from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses, resetModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import type {
  RepositoryFinding,
  RepositoryInvestigation,
  RepositoryQuestion,
  RepositoryQuestions,
} from '../../src/models/core/ports/RepositoryQuestions.port.js';
import { ReadEvidence } from '../../src/models/core/repository-questions/evidence.js';
import { resolveQuestionScope } from '../../src/models/core/repository-questions/scope.js';
import { RepositoryQuestionService } from '../../src/models/core/repository-questions/service.js';
import { FakeTicketPreviews } from '../../src/product/core/ports/__fakes__/FakeTicketPreviews.js';
import { TicketTriagePreview } from '../../src/product/core/tickets/TicketTriagePreview.js';
import { TicketTriageService } from '../../src/product/core/tickets/TicketTriageService.js';
import {
  AskTicketTriageJudge,
  TRIAGE_EVIDENCE_LIMITS,
} from '../../src/product/infrastructure/models/AskTicketTriageJudge.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { FakeSweepLeases } from '../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import { FakeRepositoryFunctionalAreas } from '../../src/work-tracking/core/ports/__fakes__/FakeRepositoryFunctionalAreas.js';
import { TRIAGE_FROM, triageHarness } from '../unit/product/ticket-triage.fixture.js';
import { describeTicketTriageJudgeContract, triageQuestion } from './TicketTriageJudge.contract.js';

const PROMPT_ROOT = path.join(import.meta.dirname, '../../../../_docs/prompts');
const REPAIR_TURNS = 4;
const HEAD = 'head-of-portal';
function finding(repositoryId: string, aliases: readonly string[]): RepositoryFinding {
  return {
    repositoryId,
    revision: HEAD,
    aliases,
    responsibilities: 'statements.export Statement export',
    status: 'supported',
    sessionId: repositoryId,
    finding: 'Export queries the full range.',
    uncertainty: '',
    evidence: [{ path: 'src/export.ts', fromLine: 1, toLine: 3 }],
  };
}

const context = {
  callId: 'read',
  emitEvent: vi.fn(),
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
} satisfies SessionToolContext;

function toolOf(request: CompletionRequest, name: string) {
  const tool = request.sessionTools?.tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`No ${name} tool`);
  return (input: Record<string, unknown>) => tool.handler(input, context);
}

async function evidenceOf(request: CompletionRequest): Promise<string> {
  const read = toolOf(request, 'evidence_read');
  let offset: number | null = 0;
  let text = '';
  while (offset !== null) {
    const page = (await read({ name: 'ticket', offset })) as {
      content: string;
      nextOffset: number | null;
    };
    text += page.content;
    offset = page.nextOffset;
  }
  return text;
}

function wired(questions?: RepositoryQuestions) {
  const model = new FakeModelCompletion(
    new Map([
      ['agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } }],
    ]),
  );
  registerModelCompletion(model);
  registerModelUses(new FakeModelUses());
  registerAskLog(new FakeAskLog());
  configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
  const investigate = vi.fn((request: RepositoryQuestion): Promise<RepositoryInvestigation> => {
    const repos = new Set(request.repositories.map((r) => r.repositoryId));
    const answers = Array.from(repos, (id) =>
      finding(
        id,
        request.repositories.filter((entry) => entry.repositoryId === id).map((e) => e.alias ?? ''),
      ),
    );
    return Promise.resolve({ questionId: request.questionId, answers });
  });
  const seen: string[] = [];
  const answering =
    (raw: unknown, work?: (request: CompletionRequest) => Promise<void>) =>
    async (request: CompletionRequest) => {
      seen.push(await evidenceOf(request));
      await work?.(request);
      return JSON.stringify(raw);
    };
  return {
    model,
    investigate,
    seen,
    answering,
    port: new AskTicketTriageJudge({
      promptRoot: PROMPT_ROOT,
      questions: questions ?? {
        investigate,
        ask: () => Promise.reject(new Error('unexpected synthesis')),
      },
    }),
  };
}

afterEach(() => {
  resetModelCompletion();
  resetModelUses();
  resetAskLog();
});

describeTicketTriageJudgeContract('Ask adapter on a scripted model', () => {
  const { model, port, answering } = wired();
  return {
    port,
    reply: (raw) => {
      model.reply(
        answering(raw),
        ...Array.from({ length: REPAIR_TURNS }, () => JSON.stringify(raw)),
      );
    },
    fail: () => {
      model.reply(new Error('the model is down'));
    },
  };
});

const VERDICT = { unsorted: 'A test entry.' };

function project(label: string, repositoryId: string | null) {
  return {
    name: label,
    itemId: '23',
    used: true,
    productItemId: '31',
    parentItemId: '601',
    description: `${label} project`,
    projectId: `project-${label}`,
    repositoryId,
    ownerId: null,
    builtByRogo: false,
  };
}

const PLACED = {
  module: 'Portal',
  title: 'Fix export',
  kind: 'bug',
  codeChange: true,
  whatNeedsDoing: 'Support long ranges.',
};

describe('AskTicketTriageJudge evidence', () => {
  it('serves the instructions, and the ticket, modules, types and open items as evidence', async () => {
    const { model, port, seen, answering } = wired();
    model.reply(answering(VERDICT));
    const question = triageQuestion({
      ticket: { ...triageQuestion().ticket, parent: { id: '490', name: 'Visuals' } },
      conversation: [
        { fromRogo: true, at: new Date('2026-12-19T09:30:00.000Z'), text: 'Which browser?' },
        { fromRogo: false, at: new Date('2026-12-19T09:40:00.000Z'), text: 'Firefox.' },
      ],
    });
    expect(await port.judge(question, () => null)).toMatchObject({ ok: true });
    expect(JSON.stringify(model.requests[0]?.messages)).toContain('# Triage a ticket');
    const sent = seen[0] ?? '';
    expect(sent).toContain('The ticket 501: Statement export fails');
    expect(sent).toContain('Parent ticket: 490 "Visuals"');
    expect(sent).toContain('Exporting thirteen months of statements');
    expect(sent).toContain('Modules: 23');
    expect(sent).toContain('Type: Bug');
    expect(sent).toContain('Severity: Critical');
    expect(sent).toContain('Summary limit: 80');
    expect(sent).toContain('Available severity labels: Critical, Minor');
    expect(sent).toContain('Open top-level IDs: 601');
    expect(sent).toContain('Bank: Northwind');
    expect(sent).toContain('error.png');
    expect(sent).toContain('Rogo asked: Which browser?');
    expect(sent).toContain('A person wrote: Firefox.');
    expect(sent).toContain('The customer portal');
    expect(sent).toContain('Export rewrite');
    expect(sent).not.toContain('Your last answer was refused');
    const tools = model.requests[0]?.sessionTools?.tools.map((tool) => tool.name);
    for (const tool of ['code_search', 'code_files', 'code_read'])
      expect(tools).not.toContain(tool);
  });

  it('keeps aliases and only sends the report and safe context into each investigation', async () => {
    const { model, port, seen, answering, investigate } = wired();
    const linked = { ...looked()[0], module: 'Portal API' };
    model.reply(answering({ ...VERDICT, investigation: [...looked(), linked] }));
    const base = triageQuestion();
    const ticket = { ...base.ticket, parent: { id: '490', name: 'Parent name' } };
    const question = triageQuestion({
      ticket,
      conversation: [{ fromRogo: false, at: new Date(), text: 'Only on Firefox.' }],
      siblings: [{ ...base.ticket, id: '502', name: 'Other report' }],
      modules: [
        { ...project('Inactive', 'repo-ignored'), used: false },
        project('Portal', 'repo-ok'),
        project('Portal API', 'repo-ok'),
        project('Design', null),
      ],
    });
    expect(await port.judge(question, () => null)).toMatchObject({ ok: true });
    expect(investigate).toHaveBeenCalledTimes(1);
    const request = investigate.mock.calls[0]?.[0];
    expect(request?.repositories.map((r) => r.alias)).toEqual(['Portal', 'Portal API']);
    expect(request?.question).toBe(ticket.name);
    expect(request?.context).toContain(ticket.description);
    expect(request?.context).toContain('Parent name');
    expect(request?.context).toContain('Only on Firefox.');
    expect(request?.context).not.toContain('Other report');
    expect(request?.context).not.toContain('Export rewrite');
    expect(request?.context).not.toContain('Development');
    expect(await request?.authorize('repo-ignored')).toBe(false);
    const sent = seen[0] ?? '';
    expect(sent).not.toContain('Inactive');
    expect(sent).toContain('no repository is mapped; decide from the description only');
    expect(sent).toContain('statements.export');
    expect(sent).toContain('Portal API');
    expect(sent.match(/Export queries the full range/g)).toHaveLength(1);
    expect(sent).toContain(`Code: repository repo-ok at ${HEAD}`);
  });

  it.each([
    'forbidden',
    'unavailable',
    'stopped',
    'failed',
    'timeout',
    'invalid',
    'no_model',
  ] as const)('prevents placement after %s', async (failure) => {
    const { model, port, investigate } = wired();
    investigate.mockResolvedValueOnce({ questionId: 'q', answers: [], failure });
    const reply = await port.judge(portal(), () => null);
    expect(reply).toEqual(
      failure === 'unavailable' || failure === 'forbidden'
        ? { ok: false, cause: 'code_unreadable', repositoryIds: ['repo-portal'] }
        : { ok: false, cause: failure },
    );
    expect(model.requests).toHaveLength(0);
  });

  it('reports only missing or unreadable repositories and never judges partial findings', async () => {
    const { port, model, investigate } = wired();
    investigate.mockResolvedValueOnce({
      questionId: 'q',
      answers: [
        finding('repo-ok', ['Portal']),
        { ...finding('repo-bad', ['Mobile']), status: 'unavailable' },
      ],
      failure: 'unavailable',
    });
    const result = await port.judge(
      triageQuestion({
        modules: [
          project('Portal', 'repo-ok'),
          project('Mobile', 'repo-bad'),
          project('Ops', 'repo-unknown'),
        ],
      }),
      () => null,
    );
    expect(result).toEqual({
      ok: false,
      cause: 'code_unreadable',
      repositoryIds: ['repo-bad', 'repo-unknown'],
    });
    expect(model.requests).toHaveLength(0);
  });

  it('bounds every part of the report', async () => {
    const limits = TRIAGE_EVIDENCE_LIMITS;
    const { model, port, seen, answering } = wired();
    model.reply(answering(VERDICT));
    const base = triageQuestion();
    const openItem = base.openDevItems[0];
    if (openItem === undefined) throw new Error('the question has an open item');
    await port.judge(
      triageQuestion({
        ticket: {
          ...base.ticket,
          description: 'd'.repeat(limits.description * 2),
          reporter: Array.from({ length: limits.fields + 5 }, (_, index) => ({
            title: `Field ${String(index)}`,
            text: 'f'.repeat(limits.field * 2),
          })),
        },
        conversation: Array.from({ length: limits.updates + 5 }, (_, index) => ({
          fromRogo: false,
          at: new Date(Date.UTC(2026, 11, 19, 10, index)),
          text: `update-${String(index)} ${'u'.repeat(limits.update * 2)}`,
        })),
        modules: [project('Portal', 'repo-big')],
        openDevItems: Array.from({ length: limits.devItems + 40 }, (_, index) => ({
          ...openItem,
          id: String(1000 + index),
        })),
      }),
      () => null,
    );
    const sent = seen[0] ?? '';
    expect(sent).not.toContain('d'.repeat(limits.description + 1));
    expect(sent).not.toContain('f'.repeat(limits.field + 1));
    expect(sent).not.toContain('u'.repeat(limits.update + 1));
    expect(sent).toContain('(5 more fields not shown)');
    expect(sent).toContain('(40 more items not shown)');
    expect(sent).not.toContain('update-0 ');
    expect(sent).toContain(`update-${String(limits.updates + 4)} `);
    expect(sent.length).toBeLessThan(800_000);
  });

  it('shows where the other tickets under the same parent went', async () => {
    const { model, port, seen, answering } = wired();
    model.reply(answering(VERDICT));
    const base = triageQuestion();
    await port.judge(
      triageQuestion({
        ticket: { ...base.ticket, parent: { id: '490', name: 'Visuals' } },
        siblings: [
          {
            ...base.ticket,
            id: '502',
            name: 'Chart colours',
            description: 'The comparison chart uses the wrong colours.',
            status: 'Triaged',
            moduleItemIds: ['23'],
            devItemIds: ['601'],
          },
        ],
      }),
      () => null,
    );
    expect(seen[0]).toContain('Other tickets under the parent ticket "Visuals"');
    expect(seen[0]).toContain(
      '502 "Chart colours" — status Triaged, modules Portal, Development 601 "Export rewrite"',
    );
    expect(seen[0]).toContain('The comparison chart uses the wrong colours.');
  });

  it('carries the refusal of the last answer into the next question', async () => {
    const { model, port, seen, answering } = wired();
    model.reply(answering(VERDICT));
    await port.judge(
      triageQuestion({ refused: '"Web" is not a development module of this board' }),
      () => null,
    );
    expect(seen[0]).toContain('## Your last answer was refused');
    expect(seen[0]).toContain('is not a development module of this board');
  });
});

function portal() {
  return triageQuestion({ modules: [project('Portal', 'repo-portal'), project('Design', null)] });
}
function looked(read = ['src/export.ts']) {
  return [{ module: 'Portal', searched: [], read, finding: 'Export lives here.' }];
}

describe('AskTicketTriageJudge requires repository-specific evidence', () => {
  it.each([
    [[], 'has no entry for Portal'],
    [
      [{ module: 'Portal', searched: ['guessed'], read: [], finding: 'Here.' }],
      'Leave searched empty',
    ],
    [looked(['src/login.ts']), 'unverified path'],
  ] as const)('refuses incomplete or invented investigations', async (investigation, why) => {
    const { model, port, answering } = wired();
    model.reply(answering({ investigation, unsorted: 'Unclear.' }));
    const reply = await port.judge(portal(), () => null);
    expect(reply).toMatchObject({ ok: false, cause: 'invalid' });
    expect(!reply.ok && reply.refused).toContain(why);
  });

  it.each([
    [[], 'cites no code'],
    [[{ path: 'src/login.ts', why: 'Guess.' }], 'not verified for Portal'],
  ] as const)('refuses missing or invented placement evidence', async (codeEvidence, why) => {
    const { model, port, answering } = wired();
    model.reply(answering({ investigation: looked(), placements: [{ ...PLACED, codeEvidence }] }));
    const reply = await port.judge(portal(), () => null);
    expect(!reply.ok && reply.refused).toContain(why);
  });

  it('rejects a placement in a repository with a supported negative finding', async () => {
    const { model, port, answering, investigate } = wired();
    investigate.mockResolvedValueOnce({
      questionId: 'q',
      answers: [{ ...finding('repo-portal', ['Portal']), status: 'negative' }],
    });
    const codeEvidence = [{ path: 'src/export.ts', why: 'Export.' }];
    model.reply(answering({ investigation: looked(), placements: [{ ...PLACED, codeEvidence }] }));
    const reply = await port.judge(portal(), () => null);
    expect(!reply.ok && reply.refused).toContain('No positive evidence');
  });

  it('asks the caller to approve a grounded placement', async () => {
    const { model, port, answering } = wired();
    const cited = { ...PLACED, codeEvidence: [{ path: 'src/export.ts', why: 'Export.' }] };
    model.reply(answering({ investigation: looked(), placements: [cited] }));
    const accept = vi.fn(() => null);
    expect(await port.judge(portal(), accept)).toMatchObject({ ok: true });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ placements: [cited] }));
  });

  it('can place a module without code from its description alone', async () => {
    const { model, port, answering } = wired();
    model.reply(
      answering({ investigation: looked(), placements: [{ ...PLACED, module: 'Design' }] }),
    );
    expect(await port.judge(portal(), () => null)).toMatchObject({ ok: true });
  });
});

const SCREENSHOT = Buffer.from('89504e470d0a1a0a070707', 'hex');
function withAttachments() {
  const base = triageQuestion();
  const files = new Map([
    ['9101', SCREENSHOT],
    ['9102', Buffer.from('ERROR export failed at row 1001\n'.repeat(3))],
  ]);
  return triageQuestion({
    ticket: {
      ...base.ticket,
      attachments: [
        { id: '9101', name: 'error.png', extension: 'png', size: SCREENSHOT.length },
        { id: '9102', name: 'server.log', extension: 'log', size: 96 },
        { id: '9103', name: 'deck.pptx', extension: 'pptx', size: 5000 },
      ],
    },
    readAttachment: (id) =>
      Promise.resolve(
        files.has(id)
          ? {
              name: id,
              extension: id === '9101' ? 'png' : 'log',
              content: files.get(id) ?? Buffer.alloc(0),
            }
          : null,
      ),
  });
}

describe('AskTicketTriageJudge opens the ticket’s attachments', () => {
  it('lists each attachment and says which can be opened', async () => {
    const { model, port, seen, answering } = wired();
    model.reply(answering(VERDICT));
    await port.judge(triageQuestion(), () => null);
    expect(seen[0]).toContain('9101 "error.png" (png): image, open it');
    const { model: again, port: second, seen: shown, answering: answer } = wired();
    again.reply(answer(VERDICT));
    await second.judge(withAttachments(), () => null);
    expect(shown[0]).toContain('9103 "deck.pptx" (pptx): cannot be opened here');
  });

  it('shows an image to the model and pages a text file', async () => {
    const { model, port, answering } = wired();
    const results: unknown[] = [];
    model.reply(
      answering(VERDICT, async (request) => {
        const open = toolOf(request, 'ticket_attachment');
        results.push(await open({ id: '9101' }), await open({ id: '9102' }));
      }),
    );
    const reply = await port.judge(withAttachments(), () => null);
    expect(reply.ok).toBe(true);
    expect(results[0]).toBeInstanceOf(SessionToolImage);
    expect(results[0]).toMatchObject({
      mimeType: 'image/png',
      data: SCREENSHOT.toString('base64'),
    });
    expect(results[1]).toMatchObject({ name: 'server.log', nextOffset: null });
    expect((results[1] as { content: string }).content).toContain('ERROR export failed');
  });

  it('reads a PDF attachment as text', async () => {
    const pdf = await pdfDocument(markdownBlocks('Export stops with error E-4471.'), 'Report');
    const base = triageQuestion();
    const question = triageQuestion({
      ticket: {
        ...base.ticket,
        attachments: [{ id: '9104', name: 'report.pdf', extension: 'pdf', size: pdf.length }],
      },
      readAttachment: () => Promise.resolve({ name: 'report.pdf', extension: 'pdf', content: pdf }),
    });
    const { model, port, answering } = wired();
    let page: unknown;
    model.reply(
      answering(VERDICT, async (request) => {
        page = await toolOf(request, 'ticket_attachment')({ id: '9104' });
      }),
    );
    expect((await port.judge(question, () => null)).ok).toBe(true);
    expect(page).toMatchObject({ name: 'report.pdf', nextOffset: null });
    expect((page as { content: string }).content).toContain('E-4471');
  });

  it('refuses an answer given before every readable attachment was opened', async () => {
    const { model, port, answering } = wired();
    model.reply(
      answering(VERDICT, async (request) => {
        await toolOf(request, 'ticket_attachment')({ id: '9101' });
      }),
    );
    const reply = await port.judge(withAttachments(), () => null);
    expect(reply).toMatchObject({ ok: false, cause: 'invalid' });
    expect(!reply.ok && reply.refused).toContain('did not open the attachment 9102');
  });

  it('refuses to open an attachment that cannot be read here', async () => {
    const { model, port, answering } = wired();
    let refusal: unknown;
    model.reply(
      answering(VERDICT, async (request) => {
        refusal = await toolOf(
          request,
          'ticket_attachment',
        )({ id: '9103' }).catch((error: unknown) => error);
      }),
    );
    await port.judge(withAttachments(), () => null);
    expect(String(refusal)).toContain('No readable attachment 9103');
  });
});

it('shares an attachment-only clue with independent investigations and the decision while fetching the file once', async () => {
  const { model, port, investigate, answering } = wired();
  const base = withAttachments();
  if (!base.readAttachment) throw new Error('missing attachment reader');
  const readAttachment = vi.fn(base.readAttachment);
  const question = triageQuestion({ ...base, modules: portal().modules, readAttachment });
  const seen: unknown[] = [];
  investigate.mockImplementationOnce(async (request) => {
    const tool = request.attachments?.at(0);
    expect(tool?.name).toBe('read_attachment');
    expect(request.context).toContain('9102');
    expect(request.context).not.toContain('row 1001');
    seen.push(...(await Promise.all([tool?.read({ id: '9102' }), tool?.read({ id: '9102' })])));
    return { questionId: request.questionId, answers: [finding('repo-portal', ['Portal'])] };
  });
  model.reply(
    answering({ ...VERDICT, investigation: looked() }, async (request) => {
      const read = toolOf(request, 'ticket_attachment');
      await read({ id: '9101' });
      seen.push(await read({ id: '9102' }));
    }),
  );
  expect(await port.judge(question, () => null)).toMatchObject({ ok: true });
  expect(seen).toHaveLength(3);
  for (const page of seen)
    expect(page).toMatchObject({ content: expect.stringContaining('row 1001') });
  expect(readAttachment).toHaveBeenCalledTimes(2);
});
const sources = [
  {
    id: 'kiosk',
    role: 'Kiosk App',
    path: 'funnel.ts',
    finding: 'The Back handler displays the prior step without withdrawing its answer.',
    code: 'function back() { show(prior); }',
  },
  {
    id: 'pipeline',
    role: 'Pipeline',
    path: 'answers.ts',
    finding: 'Pipeline already supports withdrawing an answer.',
    code: 'function withdraw(id) { answers.delete(id); }',
  },
  {
    id: 'visuals',
    role: 'Visuals',
    path: 'qr.ts',
    finding: 'The QR overlay loses the previous screen by replacing history.',
    code: 'function qr() { history.replaceState(null, "", "/qr"); }',
  },
  {
    id: 'reports',
    role: 'Reports',
    path: 'report.ts',
    finding: 'The reporting module only reads aggregate counts.',
    code: 'function report() { return count(); }',
  },
];

async function boardScenario(name: string) {
  const h = await triageHarness();
  const directory = h.scope.directory;
  const product = directory.tree.products[0];
  if (!product) throw new Error('missing test product');
  directory.tree.products.push({
    id: 'other-product',
    customerId: product.customerId,
    name: 'Other product',
    projects: [{ id: 'other-project', productId: 'other-product', name: 'Other project' }],
  });
  directory.tree.repositories.push({
    id: 'other-repo',
    projectId: 'other-project',
    name: 'Other repo',
    defaultBranch: 'main',
  });
  const areas = new FakeRepositoryFunctionalAreas();
  const revision = 'a'.repeat(40);
  const roles = sources.map((source) => ({ ...source, name: source.role }));
  const kiosk = roles[0];
  if (!kiosk) throw new Error('missing kiosk');
  roles.push({ ...kiosk, name: 'User Interface' });
  const modules = roles.map((source, index) => {
    const projectId = randomUUID();
    product.projects.push({ id: projectId, productId: product.id, name: source.name });
    if (source.name === source.role) {
      directory.tree.repositories.push({
        id: source.id,
        projectId,
        name: source.role,
        defaultBranch: 'main',
      });
      areas.withAreas(source.id, ['navigation'], revision);
    }
    return {
      ...project(source.name, source.id),
      projectId,
      itemId: String(100 + index),
      ownerId: '41',
      builtByRogo: true,
      parentItemId: null,
    };
  });
  const connection = h.connections.put({ ...h.connection, modules });
  const sessions: string[] = [];
  let bytes = 0;
  const questions = new RepositoryQuestionService({
    resolve: (request) =>
      resolveQuestionScope(request, {
        directory,
        areas,
        refresh: () => Promise.resolve(revision),
        repository: (id) => {
          const own = directory.tree.repositories.find((r) => r.id === id);
          return Promise.resolve(
            own ? { isActive: true, projectId: own.projectId, description: own.name } : null,
          );
        },
        git: {
          listFilesAtSha: () =>
            Promise.resolve(['_rogo/functional-area-list.yaml', ...sources.map((s) => s.path)]),
          readFileAtSha: () =>
            Promise.resolve(
              JSON.stringify({
                functionalAreas: [
                  { id: 'navigation', name: 'navigation', purpose: 'The navigation area.' },
                ],
              }),
            ),
        },
      }),
    run: (_request, repo) => {
      const source = sources.find((s) => s.id === repo.repositoryId);
      if (!source) throw new Error('missing source');
      sessions.push(repo.repositoryId);
      const reads = new ReadEvidence('/assigned');
      for (let i = 0; i < 10; i++) {
        const refId = String(i);
        const summary = `1: ${source.code}\n2: ${'x'.repeat(8000)}`;
        bytes += Buffer.byteLength(summary);
        reads.observe({
          kind: 'tool.started',
          actor: 'agent',
          category: 'read',
          label: 'read',
          toolName: 'read_file',
          refId,
          input: { path: source.path },
        });
        reads.observe({ kind: 'tool.ended', actor: 'agent', outcome: 'ok', refId, summary });
      }
      const citation = { path: source.path, fromLine: 1, toLine: 1 };
      if (!reads.matches(citation, source.code)) throw new Error('missing evidence');
      return Promise.resolve({
        ...repo,
        sessionId: randomUUID(),
        status:
          source.id === 'reports' || source.id === 'pipeline'
            ? ('negative' as const)
            : ('supported' as const),
        finding: source.finding,
        uncertainty: '',
        evidence: [citation],
      });
    },
    synthesize: () => Promise.reject(new Error('Product makes the decision')),
  });
  const wiredAsk = wired(questions);
  const currentEvidence = vi.fn((id: string, sha: string, paths: readonly string[]) =>
    Promise.resolve(sha === revision && sources.some((s) => s.id === id && paths.includes(s.path))),
  );
  const deps = { ...h.service.deps, judge: wiredAsk.port, currentEvidence };
  const service = new TicketTriageService(deps);
  const preview = new TicketTriagePreview(
    deps,
    h.mirror,
    new FakeTicketPreviews(),
    new FakeSweepLeases(),
  );
  const id = name === 'QR' ? '13875759165' : '13875738020';
  h.boards.addTicket({
    id,
    name,
    description:
      name === 'QR'
        ? 'Closing QR no longer returns to the prior screen.'
        : 'Going Back must remove the previous answer.',
    reporterId: '77',
    createdAt: new Date(TRIAGE_FROM.getTime() + 1000),
  });
  const investigation = roles.map((s) => ({
    module: s.name,
    searched: [],
    read: [s.path],
    finding: s.finding,
  }));
  const placement = (role: string) => {
    const source = roles.find((s) => s.name === role);
    if (!source) throw new Error('missing fixture');
    return {
      ...PLACED,
      module: source.name,
      title: `Fix ${name} in ${role}`,
      whatNeedsDoing: source.finding,
      codeEvidence: [{ path: source.path, why: source.finding }],
    };
  };
  const reply = (data: Record<string, unknown>) =>
    wiredAsk.model.reply(wiredAsk.answering({ ...data, investigation }));
  const pass = () => service.pass(connection.id, new AbortController().signal);
  return {
    ...h,
    ...wiredAsk,
    connection,
    id,
    pass,
    sessions,
    bytes: () => bytes,
    preview,
    placement,
    reply,
    currentEvidence,
  };
}

describe('repository-backed ticket evaluation', () => {
  it.each([
    ['Back', 'Kiosk App', '100'],
    ['QR', 'Visuals', '102'],
  ] as const)('recovers exhausted %s only by explicit preview and run', async (name, role, moduleId) => {
    const h = await boardScenario(name);
    const connectionId = h.connection.id;
    const ticket = h.boards.tickets.get(h.id);
    if (!ticket) throw new Error('missing ticket');
    h.boards.tickets.set(h.id, { ...ticket, status: 'Not Started' });
    const at = new Date(TRIAGE_FROM.getTime() + 2000);
    const failure = {
      connectionId,
      ticketId: h.id,
      attempts: 3,
      lastFailure: 'evidence_budget',
      firstFailedAt: at,
      lastFailedAt: at,
      givenUpAt: at,
      labelWritten: false,
    };
    const other = { ...failure, ticketId: '900' };
    await h.failures.save(failure);
    await h.failures.save(other);
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.boards.devItems.size).toBe(0);
    expect(h.work.drafts).toHaveLength(0);
    expect(await h.links.open(connectionId)).toEqual([]);
    expect(await h.store.get(connectionId, h.id)).toBeNull();
    h.reply({ placements: [h.placement(role)] });
    const { previewId } = await h.preview.of(connectionId, h.id);
    expect(h.boards.calls.some((c) => c.operationId)).toBe(false);
    h.currentEvidence.mockResolvedValueOnce(false);
    await expect(h.preview.run({ connectionId, previewId })).rejects.toMatchObject({
      code: 'PREVIEW_STALE',
    });
    expect(h.boards.calls.some((c) => c.operationId)).toBe(false);
    expect(await h.failures.list(connectionId)).toHaveLength(2);
    h.reply({ placements: [h.placement(role)] });
    const fresh = await h.preview.of(connectionId, h.id);
    const request = { connectionId, previewId: fresh.previewId };
    await h.preview.run(request);
    await expect(h.preview.run(request)).rejects.toMatchObject({ code: 'PREVIEW_STALE' });
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.boards.tickets.get(h.id)?.status).toBe('Triaged');
    expect([...h.boards.devItems.values()]).toMatchObject([
      { moduleItemIds: [moduleId], ticketIds: [h.id] },
    ]);
    expect(h.work.drafts).toHaveLength(1);
    expect(h.callsOf('createItem')).toHaveLength(1);
    expect(await h.failures.list(connectionId)).toEqual([other]);
  });

  it('prevents code reads for a repository mapped outside the Monday product', async () => {
    const h = await boardScenario('Back');
    h.connections.put({
      ...h.connection,
      modules: h.connection.modules.map((m) =>
        m.name === 'Reports' ? { ...m, repositoryId: 'other-repo' } : m,
      ),
    });
    expect((await h.pass()).tickets).toMatchObject([{ outcome: 'failed' }]);
    expect(h.sessions).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
    expect(h.boards.devItems.size).toBe(0);
  });
  it('places Back after a corrected citation and replays only missing writes', async () => {
    const h = await boardScenario('Back');
    const kiosk = h.placement('Kiosk App');
    h.reply({
      placements: [{ ...kiosk, codeEvidence: [{ path: 'answers.ts', why: 'Uses answers.' }] }],
    });
    h.reply({ placements: [kiosk] });
    h.boards.loseNextResponse();
    expect((await h.pass()).tickets).toMatchObject([{ outcome: 'failed' }]);
    expect((await h.pass()).tickets).toEqual([{ ticketId: h.id, outcome: 'triaged' }]);
    expect(h.sessions).toEqual(['kiosk', 'pipeline', 'visuals', 'reports']);
    expect(h.bytes()).toBeGreaterThan(310_000);
    expect(h.model.requests).toHaveLength(2);
    expect(h.seen[1]).toContain('not verified for Kiosk App');
    expect(h.seen[1]).toContain('Pipeline already supports withdrawing');
    expect(h.seen[1]).toContain('User Interface');
    expect(h.boards.devItems.size).toBe(1);
    expect([...h.boards.devItems.values()]).toMatchObject([
      { moduleItemIds: ['100'], ticketIds: [h.id] },
    ]);
    expect(h.work.drafts).toHaveLength(1);
    expect(h.callsOf('setTicketLinks')).toHaveLength(1);
  });
  it('previews the lost QR history in Visuals, writes once and rejects replay', async () => {
    const h = await boardScenario('QR');
    h.reply({ placements: [h.placement('Visuals')] });
    const connectionId = h.connection.id;
    const { previewId } = await h.preview.of(connectionId, h.id);
    expect(h.boards.calls.some((call) => call.operationId)).toBe(false);
    expect(h.seen[0]).toContain('QR overlay loses the previous screen');
    await h.preview.run({ connectionId, previewId });
    await expect(h.preview.run({ connectionId, previewId })).rejects.toMatchObject({
      code: 'PREVIEW_STALE',
    });
    expect(h.currentEvidence).toHaveBeenCalled();
    expect(h.sessions).toHaveLength(4);
    expect(h.model.requests).toHaveLength(1);
    expect([...h.boards.devItems.values()]).toMatchObject([
      { moduleItemIds: ['102'], ticketIds: [h.id] },
    ]);
    expect(h.work.drafts).toHaveLength(1);
  });
  it('places Back once with no extra decisions even when four sessions read more than the old allowance', async () => {
    const h = await boardScenario('Back');
    h.reply({ placements: [h.placement('Kiosk App')] });
    expect((await h.pass()).tickets).toEqual([{ ticketId: h.id, outcome: 'triaged' }]);
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.sessions).toHaveLength(4);
    expect(h.model.requests).toHaveLength(1);
    expect(h.bytes()).toBeGreaterThan(310_000);
    expect(h.callsOf('createItem')).toHaveLength(1);
  });
  it('keeps two owners, links a duplicate and asks when ownership is unclear', async () => {
    const h = await boardScenario('Back and QR');
    h.reply({ placements: [h.placement('Kiosk App'), h.placement('Visuals')] });
    expect((await h.pass()).tickets).toMatchObject([{ outcome: 'triaged' }]);
    expect(h.work.drafts).toHaveLength(2);
    const [created] = h.boards.devItems.values();
    if (!created) throw new Error('Expected Development item');
    h.boards.addTicket({ id: '505', name: 'Repeated Back' });
    h.reply({ placements: [{ existingId: created.id }] });
    expect((await h.pass()).tickets).toMatchObject([{ outcome: 'duplicate' }]);
    h.boards.addTicket({ id: '506', name: 'Unclear screen' });
    h.reply({ unsorted: 'Cannot determine which screen failed.', questions: ['Which screen?'] });
    expect((await h.pass()).tickets).toMatchObject([{ outcome: 'unsorted' }]);
    expect((await h.store.get(h.connection.id, '506'))?.questionRounds).toHaveLength(1);
    expect(h.callsOf('createItem')).toHaveLength(2);
    expect(h.work.drafts).toHaveLength(2);
  });
});
