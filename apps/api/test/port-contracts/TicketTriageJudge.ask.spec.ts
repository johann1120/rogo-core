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
import {
  AskTicketTriageJudge,
  TRIAGE_CODE_LIMITS,
  TRIAGE_EVIDENCE_LIMITS,
} from '../../src/product/infrastructure/models/AskTicketTriageJudge.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../src/work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { describeTicketTriageJudgeContract, triageQuestion } from './TicketTriageJudge.contract.js';

const PROMPT_ROOT = path.join(import.meta.dirname, '../../../../_docs/prompts');
const REPAIR_TURNS = 4;
const HEAD = 'head-of-portal';
const CODE = new Map([
  ['src/export.ts', 'export function exportStatements(range) {\n  return readAll(range);\n}\n'],
  ['src/login.ts', 'export function login() {}\n'],
]);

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

function wired(areas: ReadonlyMap<string, RepositoryAreasRead> = new Map()) {
  const model = new FakeModelCompletion(
    new Map([
      ['agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } }],
    ]),
  );
  registerModelCompletion(model);
  registerModelUses(new FakeModelUses());
  registerAskLog(new FakeAskLog());
  configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
  const store = createInMemoryStore();
  store.shaTrees.set(HEAD, new Map(CODE));
  const asked: string[] = [];
  const reader: RepositoryFunctionalAreas = {
    of: (repositoryId) => {
      asked.push(repositoryId);
      return Promise.resolve(areas.get(repositoryId) ?? null);
    },
  };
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
    asked,
    seen,
    answering,
    port: new AskTicketTriageJudge({
      promptRoot: PROMPT_ROOT,
      areas: reader,
      git: new FakeGitService(store),
      codeHead: () => Promise.resolve(null),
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

function areasRead(over: Partial<RepositoryAreasRead> = {}): RepositoryAreasRead {
  return {
    status: 'ok',
    headSha: HEAD,
    messages: [],
    areas: [
      { id: 'statements.export', name: 'Statement export', purpose: 'Exports.', parent: null },
    ],
    ...over,
  };
}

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
    expect(tools).toEqual(expect.arrayContaining(['code_search', 'code_files', 'code_read']));
  });

  it('reads each mapped repository once and says how its code map and code stand', async () => {
    const { model, port, asked, seen, answering } = wired(
      new Map([
        ['repo-ok', areasRead()],
        ['repo-none', areasRead({ status: 'none', areas: [] })],
        [
          'repo-invalid',
          areasRead({
            status: 'invalid',
            areas: [{ id: 'payments', name: 'Payments', purpose: 'Pays.', parent: 'billing' }],
          }),
        ],
      ]),
    );
    model.reply(answering(VERDICT));
    await port.judge(
      triageQuestion({
        modules: [
          { ...project('Inactive', 'repo-ignored'), used: false },
          project('Portal', 'repo-ok'),
          project('Portal API', 'repo-ok'),
          project('Docs', 'repo-none'),
          project('Billing', 'repo-invalid'),
          project('Design', null),
        ],
      }),
      () => null,
    );
    expect(asked.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'repo-invalid',
      'repo-none',
      'repo-ok',
    ]);
    const sent = seen[0] ?? '';
    expect(sent).not.toContain('Inactive');
    expect(sent).toContain('statements.export');
    expect(sent).toContain('the repository has no code map');
    expect(sent).toContain('the code map has errors; these are the areas that could be read');
    expect(sent).toContain('payments');
    expect(sent).toContain('(in billing)');
    expect(sent).toContain('no repository is mapped; decide from the description only');
    expect(sent).toContain(`Code: repository repo-ok at ${HEAD.slice(0, 12)}`);
  });

  it.each([
    ['its code map cannot be read', areasRead({ status: 'unreadable', areas: [] })],
    ['its code has no head', areasRead({ headSha: null })],
  ])('stops before the model when a mapped repository cannot be read: %s', async (_why, read) => {
    const { model, port, asked } = wired(
      new Map([
        ['repo-ok', areasRead()],
        ['repo-bad', read],
      ]),
    );
    const reply = await port.judge(
      triageQuestion({
        modules: [
          project('Portal', 'repo-ok'),
          project('Mobile', 'repo-bad'),
          project('Ops', 'repo-unknown'),
        ],
      }),
      () => null,
    );
    expect(reply).toEqual({
      ok: false,
      cause: 'code_unreadable',
      repositoryIds: ['repo-bad', 'repo-unknown'],
    });
    expect(asked).toHaveLength(3);
    expect(model.requests).toHaveLength(0);
  });

  it('bounds every part of the evidence', async () => {
    const limits = TRIAGE_EVIDENCE_LIMITS;
    const { model, port, seen, answering } = wired(
      new Map([
        [
          'repo-big',
          areasRead({
            areas: Array.from({ length: limits.areas + 30 }, (_, index) => ({
              id: `area-${String(index)}`,
              name: `Area ${String(index)}`,
              purpose: 'p'.repeat(limits.areaPurpose * 3),
              parent: null,
            })),
          }),
        ],
      ]),
    );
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
    expect(sent).not.toContain('p'.repeat(limits.areaPurpose + 1));
    expect(sent).toContain('(5 more fields not shown)');
    expect(sent).toContain('area-0');
    expect(sent).toContain('(40 more items not shown)');
    expect(sent).not.toContain('update-0 ');
    expect(sent).toContain(`update-${String(limits.updates + 4)} `);
    expect(sent).not.toContain(`area-${String(limits.areas)}"`);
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
function withCode() {
  return wired(new Map([['repo-portal', areasRead()]]));
}
function looked(read: string[] = []) {
  return [{ module: 'Portal', searched: ['Export'], read, finding: 'The export lives here.' }];
}
async function search(request: CompletionRequest) {
  await toolOf(request, 'code_search')({ module: 'Portal', text: 'export' });
}

describe('AskTicketTriageJudge reads the code before it places work', () => {
  it("searches, lists and reads a module's code at the code map's head", async () => {
    const { model, port, answering } = withCode();
    const results: unknown[] = [];
    const investigation = [
      { module: 'Portal', searched: ['readall'], read: ['src/export.ts'], finding: 'Export.' },
    ];
    model.reply(
      answering({ ...VERDICT, investigation }, async (request) => {
        results.push(
          await toolOf(request, 'code_search')({ module: 'portal', text: 'READALL' }),
          await toolOf(request, 'code_files')({ module: 'Portal', path: 'src' }),
          await toolOf(request, 'code_read')({ module: 'Portal', path: 'src/export.ts' }),
          await toolOf(
            request,
            'code_read',
          )({
            module: 'Portal',
            path: 'src/export.ts',
            fromLine: 2,
          }),
        );
      }),
    );
    expect(await port.judge(portal(), () => null)).toMatchObject({ ok: true });
    expect(results).toEqual([
      {
        matches: [{ path: 'src/export.ts', line: 2, text: 'return readAll(range);' }],
        more: false,
      },
      { files: ['src/export.ts', 'src/login.ts'], total: 2 },
      {
        path: 'src/export.ts',
        fromLine: 1,
        toLine: 4,
        totalLines: 4,
        content: CODE.get('src/export.ts'),
      },
      expect.objectContaining({ fromLine: 2, toLine: 4 }),
    ]);
    expect(TRIAGE_CODE_LIMITS.readLines).toBeGreaterThan(0);
  });

  it.each([
    [[], 'has no entry for Portal'],
    [[{ module: 'portal', searched: [], read: [], finding: 'Nothing.' }], 'lists no searches'],
    [looked(), 'did not run there'],
    [looked(['src/login.ts']), 'did not read there'],
  ])('refuses an investigation that skips a module or lists what it did not do', async (investigation, why) => {
    const { model, port, answering } = withCode();
    const searched = why === 'did not read there';
    model.reply(answering({ investigation, unsorted: 'Unclear.' }, searched ? search : undefined));
    const reply = await port.judge(portal(), () => null);
    expect(reply).toMatchObject({ ok: false, cause: 'invalid' });
    expect(!reply.ok && reply.refused).toContain(why);
  });

  it('refuses a placement in a module with code that cites no code, and says why', async () => {
    const { model, port, answering } = withCode();
    model.reply(answering({ investigation: looked(), placements: [PLACED] }, search));
    const reply = await port.judge(portal(), () => null);
    expect(reply).toMatchObject({ ok: false, cause: 'invalid' });
    expect(!reply.ok && reply.refused).toContain('cites no code');
  });

  it('refuses a cited file the model did not read', async () => {
    const { model, port, answering } = withCode();
    const cited = { ...PLACED, codeEvidence: [{ path: 'src/export.ts', why: 'The export.' }] };
    model.reply(answering({ investigation: looked(), placements: [cited] }, search));
    const reply = await port.judge(portal(), () => null);
    expect(!reply.ok && reply.refused).toContain('did not read');
  });

  it('accepts a placement that cites the files it read, and asks the caller too', async () => {
    const { model, port, answering } = withCode();
    const cited = { ...PLACED, codeEvidence: [{ path: 'src/export.ts', why: 'The export.' }] };
    model.reply(
      answering(
        { investigation: looked(['src/export.ts']), placements: [cited] },
        async (request) => {
          await search(request);
          await toolOf(request, 'code_read')({ module: 'Portal', path: 'src/export.ts' });
        },
      ),
    );
    const callerSaw: unknown[] = [];
    const reply = await port.judge(portal(), (verdict) => {
      callerSaw.push(verdict.placements);
      return null;
    });
    expect(reply).toMatchObject({ ok: true });
    expect(callerSaw).toEqual([[{ ...cited }]]);
  });

  it('places in a module without code from its description alone', async () => {
    const { model, port, answering } = withCode();
    model.reply(
      answering({ investigation: looked(), placements: [{ ...PLACED, module: 'Design' }] }, search),
    );
    expect(await port.judge(portal(), () => null)).toMatchObject({ ok: true });
  });

  it('refuses to read a module that has no repository', async () => {
    const { model, port, answering } = withCode();
    const refusals: string[] = [];
    model.reply(
      answering(VERDICT, async (request) => {
        await toolOf(
          request,
          'code_read',
        )({ module: 'Nowhere', path: 'a.ts' }).catch((error: unknown) =>
          refusals.push(String(error)),
        );
      }),
    );
    await port.judge(portal(), () => null);
    expect(refusals).toEqual([expect.stringContaining('not a module with a repository')]);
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
