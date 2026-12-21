import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { configureAsk } from '../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses, resetModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import {
  AskTicketTriageJudge,
  TRIAGE_EVIDENCE_LIMITS,
} from '../../src/product/infrastructure/models/AskTicketTriageJudge.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../src/work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { describeTicketTriageJudgeContract, triageQuestion } from './TicketTriageJudge.contract.js';

const PROMPT_ROOT = path.join(import.meta.dirname, '../../../../_docs/prompts');
const REPAIR_TURNS = 4;

function wired(areas: ReadonlyMap<string, RepositoryAreasRead> = new Map()) {
  const model = new FakeModelCompletion();
  registerModelCompletion(model);
  registerModelUses(new FakeModelUses());
  registerAskLog(new FakeAskLog());
  configureAsk({ defaultModel: 'fake/model', timeoutMs: 2000, captureContent: false });
  const asked: string[] = [];
  const reader: RepositoryFunctionalAreas = {
    of: (repositoryId) => {
      asked.push(repositoryId);
      return Promise.resolve(areas.get(repositoryId) ?? null);
    },
  };
  return {
    model,
    asked,
    port: new AskTicketTriageJudge({ promptRoot: PROMPT_ROOT, areas: reader }),
  };
}

afterEach(() => {
  resetModelCompletion();
  resetModelUses();
  resetAskLog();
});

describeTicketTriageJudgeContract('Ask adapter on a scripted model', () => {
  const { model, port } = wired();
  return {
    port,
    reply: (raw) => {
      model.reply(...Array.from({ length: REPAIR_TURNS }, () => JSON.stringify(raw)));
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
    headSha: 'abc',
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

describe('AskTicketTriageJudge evidence', () => {
  it('sends the instructions, the ticket, the modules, the types and the open items', async () => {
    const { model, port } = wired();
    model.reply(JSON.stringify(VERDICT));
    const question = triageQuestion({
      conversation: [
        { fromRogo: true, at: new Date('2026-12-19T09:30:00.000Z'), text: 'Which browser?' },
        { fromRogo: false, at: new Date('2026-12-19T09:40:00.000Z'), text: 'Firefox.' },
      ],
    });
    expect(await port.judge(question, () => null)).toMatchObject({ ok: true });
    const sent = JSON.stringify(model.requests[0]);
    expect(sent).toContain('# Triage a ticket');
    expect(sent).toContain('The ticket 501: Statement export fails');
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
    expect(sent).toContain('Portal');
    expect(sent).toContain('The customer portal');
    expect(sent).toContain('Bug');
    expect(sent).toContain('601');
    expect(sent).toContain('Export rewrite');
    expect(sent).not.toContain('Your last answer was refused');
  });

  it('reads each mapped repository once and says how its code map stands', async () => {
    const { model, port, asked } = wired(
      new Map([
        ['repo-ok', areasRead()],
        ['repo-none', areasRead({ status: 'none', areas: [] })],
        ['repo-unreadable', areasRead({ status: 'unreadable', areas: [] })],
        [
          'repo-invalid',
          areasRead({
            status: 'invalid',
            areas: [{ id: 'payments', name: 'Payments', purpose: 'Pays.', parent: 'billing' }],
          }),
        ],
      ]),
    );
    model.reply(JSON.stringify(VERDICT));
    await port.judge(
      triageQuestion({
        modules: [
          { ...project('Inactive', 'repo-ignored'), used: false },
          project('Portal', 'repo-ok'),
          project('Portal API', 'repo-ok'),
          project('Docs', 'repo-none'),
          project('Mobile', 'repo-unreadable'),
          project('Billing', 'repo-invalid'),
          project('Design', null),
          project('Ops', 'repo-unknown'),
        ],
      }),
      () => null,
    );
    expect(asked.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'repo-invalid',
      'repo-none',
      'repo-ok',
      'repo-unknown',
      'repo-unreadable',
    ]);
    const sent = JSON.stringify(model.requests[0]);
    expect(sent).not.toContain('Inactive');
    expect(sent).toContain('statements.export');
    expect(sent).toContain('the repository has no code map');
    expect(sent).toContain('the code map could not be read');
    expect(sent).toContain('the code map has errors; these are the areas that could be read');
    expect(sent).toContain('payments');
    expect(sent).toContain('(in billing)');
    expect(sent).toContain('no repository is mapped to this module');
    expect(sent).toContain('the repository is not registered');
  });

  it('bounds every part of the evidence', async () => {
    const limits = TRIAGE_EVIDENCE_LIMITS;
    const { model, port } = wired(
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
    model.reply(JSON.stringify(VERDICT));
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
    const prompt = model.requests[0]?.messages.map((message) => message.content).join('\n') ?? '';
    expect(prompt).not.toContain('d'.repeat(limits.description + 1));
    expect(prompt).not.toContain('f'.repeat(limits.field + 1));
    expect(prompt).not.toContain('u'.repeat(limits.update + 1));
    expect(prompt).not.toContain('p'.repeat(limits.areaPurpose + 1));
    expect(prompt).toContain('(5 more fields not shown)');
    expect(prompt).toContain('(30 more areas not shown)');
    expect(prompt).toContain('(40 more items not shown)');
    expect(prompt).not.toContain('update-0 ');
    expect(prompt).toContain(`update-${String(limits.updates + 4)} `);
    expect(prompt).not.toContain(`area-${String(limits.areas)}"`);
    expect(prompt.length).toBeLessThan(120_000);
  });

  it('carries the refusal of the last answer into the next question', async () => {
    const { model, port } = wired();
    model.reply(JSON.stringify(VERDICT));
    await port.judge(
      triageQuestion({ refused: '"Web" is not a development module of this board' }),
      () => null,
    );
    const sent = JSON.stringify(model.requests[0]);
    expect(sent).toContain('## Your last answer was refused');
    expect(sent).toContain('is not a development module of this board');
  });
});
