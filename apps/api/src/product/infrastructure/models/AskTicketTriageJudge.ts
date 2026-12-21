import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type TicketTriageVerdict, ticketTriageVerdictSchema } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { ask } from '../../../models/core/ask/ask.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type {
  TicketTriageJudge,
  TicketTriageQuestion,
  TicketTriageReply,
} from '../../core/ports/TicketTriageJudge.port.js';
import { summaryLength } from '../../core/tickets/summary-rule.js';

export const TICKET_TRIAGE_PURPOSE = 'ticket_triage';
const PROMPT_FILE = 'ticket_triage.md';

export const TRIAGE_EVIDENCE_LIMITS = {
  description: 6000,
  field: 300,
  fields: 20,
  fileNames: 20,
  update: 1500,
  updates: 10,
  moduleDescription: 500,
  modules: 100,
  types: 100,
  areasBudget: 45_000,
  areas: 150,
  areaPurpose: 200,
  devItems: 200,
  devItemName: 150,
} as const;

const EXAMPLE: TicketTriageVerdict = {
  questions: [],
  placements: [
    {
      module: 'Portal',
      codeChange: true,
      title: 'Statement export fails past twelve months',
      type: 'Bug',
      kind: 'bug',
      whatNeedsDoing: 'Let the export page through a range longer than twelve months.',
    },
  ],
  enrichment: {
    summary: 'Exporting a statement for a range longer than a year ends in an error page.',
    likelyCode: ['statements.export Statement export'],
    duplicates: [],
    cause: 'The export reads the whole range in one request.',
    reproduction: 'Open Statements, pick a range of thirteen months, press Export.',
  },
};

const shown = (text: string | null, max: number): string =>
  text === null || text.trim() === '' ? '(none)' : truncate(text.trim(), max, { noting: true });

function left(total: number, kept: number, what: string): string[] {
  return total > kept ? [`(${String(total - kept)} more ${what} not shown)`] : [];
}

function areaLines(read: RepositoryAreasRead | null): string[] {
  if (read === null) return ['  Functional areas: (the repository is not registered)'];
  if (read.status === 'none') return ['  Functional areas: (the repository has no code map)'];
  if (read.status === 'unreadable') return ['  Functional areas: (the code map could not be read)'];
  const kept = read.areas.slice(0, TRIAGE_EVIDENCE_LIMITS.areas);
  return [
    read.status === 'invalid'
      ? '  Functional areas (the code map has errors; these are the areas that could be read):'
      : '  Functional areas:',
    ...(kept.length === 0 ? ['  (none)'] : []),
    ...kept.map((area) => {
      const parent = area.parent === null ? '' : ` (in ${shown(area.parent, 100)})`;
      return `  - ${shown(area.id, 100)} "${shown(area.name, 100)}"${parent}: ${shown(area.purpose, TRIAGE_EVIDENCE_LIMITS.areaPurpose)}`;
    }),
    ...left(read.areas.length, kept.length, 'areas').map((line) => `  ${line}`),
  ];
}

function activeModules(question: TicketTriageQuestion) {
  return question.modules.filter((m) => m.used).slice(0, TRIAGE_EVIDENCE_LIMITS.modules);
}

function moduleEvidence(
  question: TicketTriageQuestion,
  areas: ReadonlyMap<string, RepositoryAreasRead | null>,
) {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const modules = activeModules(question);
  const devItems = question.openDevItems.slice(0, limits.devItems);
  const areaBudget = Math.floor(limits.areasBudget / Math.max(1, areas.size));
  const rendered = new Set<string>();
  return modules.flatMap((module) => {
    const parents = devItems.filter(
      (item) => item.parentId === null && item.moduleItemIds.includes(module.itemId),
    );
    const lines = [
      `- "${shown(module.name, 100)}" (module ${module.itemId}): ${shown(module.description, limits.moduleDescription)}`,
      `  Open top-level IDs: ${parents.map((item) => item.id).join(', ') || '(none)'}`,
    ];
    const repository = module.repositoryId;
    if (!repository)
      return [...lines, '  Functional areas: (no repository is mapped to this module)'];
    lines.push(`  Repository ${repository}`);
    if (!rendered.has(repository)) {
      rendered.add(repository);
      lines.push(shown(areaLines(areas.get(repository) ?? null).join('\n'), areaBudget));
    }
    return lines;
  });
}

export function triageFactsOf(
  question: TicketTriageQuestion,
  areas: ReadonlyMap<string, RepositoryAreasRead | null>,
): string {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const { ticket } = question;
  const fields = ticket.reporter.slice(0, limits.fields);
  const files = ticket.fileNames.slice(0, limits.fileNames);
  const updates = question.conversation.slice(-limits.updates);
  const devItems = question.openDevItems.slice(0, limits.devItems);
  const types =
    question.devTypeLabels.length === 0
      ? '(none given: leave type out)'
      : question.devTypeLabels
          .slice(0, limits.types)
          .map((label) => `"${shown(label, 100)}"`)
          .join(', ');
  const refused =
    question.refused === undefined
      ? []
      : [
          '',
          '## Your last answer was refused',
          '',
          `${shown(question.refused, limits.update)}. Answer again, using only the modules, types and ids given.`,
        ];
  return [
    `## The ticket ${ticket.id}: ${shown(ticket.name, limits.devItemName)}`,
    '',
    `Created ${ticket.createdAt.toISOString()}.`,
    '',
    shown(ticket.description, limits.description),
    '',
    '### Its fields',
    `Modules: ${ticket.moduleItemIds.slice(0, limits.modules).join(', ') || '(none)'}`,
    `Type: ${shown(ticket.type, limits.field)}`,
    `Summary limit: ${String(question.summaryMaxLength)} characters. Current length: ${String(summaryLength(ticket.name))}.`,
    `Severity: ${shown(ticket.severity, limits.field)}`,
    `Available severity labels: ${question.severityLabels.map((label) => shown(label, 100)).join(', ')}`,
    '',
    ...(fields.length === 0 ? ['(none)'] : []),
    ...fields.map(
      (field) => `- ${shown(field.title, limits.field)}: ${shown(field.text, limits.field)}`,
    ),
    ...left(ticket.reporter.length, fields.length, 'fields'),
    '',
    `Attached files: ${files.length === 0 ? '(none)' : files.map((file) => shown(file, limits.field)).join(', ')}`,
    '',
    '### The conversation under it, oldest first',
    '',
    ...(updates.length === 0 ? ['(none)'] : []),
    ...updates.map(
      (entry) =>
        `- ${entry.at.toISOString()} ${entry.fromRogo ? 'Rogo asked' : 'A person wrote'}: ${shown(entry.text, limits.update)}`,
    ),
    '',
    '## The modules',
    '',
    ...moduleEvidence(question, areas),
    `## The item types: ${types}`,
    '',
    '## The open Development items',
    '',
    ...(devItems.length === 0 ? ['(none)'] : []),
    ...devItems.map(
      (item) =>
        `- ${item.id} "${shown(item.name, limits.devItemName)}" — parent ${item.parentId ?? '(top-level)'}, type ${shown(item.type, 100)}, linked tickets ${String(item.ticketIds.length)}`,
    ),
    ...left(question.openDevItems.length, devItems.length, 'items'),
    ...refused,
  ].join('\n');
}

export class AskTicketTriageJudge implements TicketTriageJudge {
  constructor(
    private readonly deps: {
      readonly promptRoot: string;
      readonly areas: RepositoryFunctionalAreas;
    },
  ) {}

  private async instructions(): Promise<string> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- one fixed name under the configured root
    return await readFile(path.join(this.deps.promptRoot, PROMPT_FILE), 'utf8');
  }

  private async areasOf(
    question: TicketTriageQuestion,
  ): Promise<Map<string, RepositoryAreasRead | null>> {
    const repositoryIds = [
      ...new Set(
        activeModules(question).flatMap((module) =>
          module.repositoryId === null ? [] : [module.repositoryId],
        ),
      ),
    ];
    const reads = await Promise.all(
      repositoryIds.map(async (id) => [id, await this.deps.areas.of(id)] as const),
    );
    return new Map(reads);
  }

  async judge(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
    signal?: AbortSignal,
  ): Promise<TicketTriageReply> {
    const [instructions, areas] = await Promise.all([this.instructions(), this.areasOf(question)]);
    const answer = await ask({
      purpose: TICKET_TRIAGE_PURPOSE,
      prompt: `${instructions.trimEnd()}\n\n${triageFactsOf(question, areas)}\n`,
      output: {
        description:
          'Place the ticket or explain why it is unsorted. Include questions and any supporting evidence.',
        schema: ticketTriageVerdictSchema,
        example: EXAMPLE,
      },
      scope: { customerId: question.customerId },
      accept,
      ...(signal !== undefined && { signal }),
    });
    return answer.ok ? { ok: true, verdict: answer.value } : { ok: false, cause: answer.reason };
  }
}
