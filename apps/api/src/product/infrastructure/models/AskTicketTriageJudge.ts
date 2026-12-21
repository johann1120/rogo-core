import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type TicketTriageVerdict, ticketTriageVerdictSchema } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { ask } from '../../../models/core/ask/ask.js';
import { type AskQuestionTool, AskToolRefusedError } from '../../../models/core/ask/types.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type { Ticket } from '../../core/ports/TicketBoards.port.js';
import type {
  TicketTriageJudge,
  TicketTriageQuestion,
  TicketTriageReply,
} from '../../core/ports/TicketTriageJudge.port.js';
import { summaryLength } from '../../core/tickets/summary-rule.js';
import { attachmentLines, triageAttachmentTool, unopenedAttachment } from './triage-attachments.js';

export const TICKET_TRIAGE_PURPOSE = 'ticket_triage';
const PROMPT_FILE = 'ticket_triage.md';

export const TRIAGE_EVIDENCE_LIMITS = {
  description: 6000,
  field: 300,
  fields: 20,
  update: 1500,
  updates: 10,
  moduleDescription: 500,
  modules: 100,
  types: 100,
  areasBudget: 40_000,
  areas: 150,
  areaPurpose: 200,
  devItems: 2000,
  devItemName: 300,
  devItemDescription: 3000,
} as const;

export const TRIAGE_CODE_LIMITS = {
  matches: 40,
  matchText: 200,
  files: 300,
  readLines: 200,
  readCharacters: 16_000,
} as const;

export type TriageCodeReader = Pick<
  IGitService,
  'listFilesAtSha' | 'readFileAtSha' | 'searchAtSha'
>;

const EXAMPLE: TicketTriageVerdict = {
  investigation: [
    {
      module: 'Portal',
      searched: ['export', 'statement', 'twelve months'],
      read: ['src/statements/export.ts'],
      finding:
        'The statement export lives here: export.ts reads the whole range in one query, which is what fails past twelve months.',
    },
    {
      module: 'Payments',
      searched: ['export', 'statement'],
      read: [],
      finding: 'No statement or export code; payments only books transfers.',
    },
  ],
  questions: [],
  placements: [
    {
      module: 'Portal',
      codeChange: true,
      title: 'Statement export fails past twelve months',
      type: 'Bug',
      kind: 'bug',
      whatNeedsDoing: 'Let the export page through a range longer than twelve months.',
      codeEvidence: [
        {
          path: 'src/statements/export.ts',
          why: 'Builds the statement export and reads the whole range in one query.',
        },
      ],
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
  code: ReadonlyMap<string, string | null>,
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
      return [...lines, '  Code: none (no repository is mapped; decide from the description only)'];
    const sha = code.get(repository) ?? null;
    lines.push(
      sha === null
        ? `  Code: cannot be read (repository ${repository})`
        : `  Code: repository ${repository} at ${sha.slice(0, 12)}, read it with code_search, code_files and code_read`,
    );
    if (!rendered.has(repository)) {
      rendered.add(repository);
      lines.push(shown(areaLines(areas.get(repository) ?? null).join('\n'), areaBudget));
    }
    return lines;
  });
}

function siblingLines(question: TicketTriageQuestion): string[] {
  const siblings = question.siblings ?? [];
  if (question.ticket.parent === null) return [];
  const names = new Map(question.openDevItems.map((item) => [item.id, item.name]));
  const modules = new Map(question.modules.map((module) => [module.itemId, module.name]));
  return [
    `## Other tickets under the parent ticket "${shown(question.ticket.parent.name, 300)}"`,
    '',
    'Where related tickets went is strong evidence. Check it against the code.',
    '',
    ...(siblings.length === 0 ? ['(none)', ''] : []),
    ...siblings.flatMap((sibling) => [
      `- ${sibling.id} "${shown(sibling.name, TRIAGE_EVIDENCE_LIMITS.devItemName)}" — status ${shown(sibling.status, 100)}, modules ${sibling.moduleItemIds.map((id) => modules.get(id) ?? id).join(', ') || '(none)'}, Development ${sibling.devItemIds.map((id) => devLabel(id, names)).join(', ') || '(none)'}`,
      ...(sibling.description.trim() === ''
        ? []
        : [`  ${shown(sibling.description, 600).replaceAll('\n', '\n  ')}`]),
    ]),
    '',
  ];
}

export function triageFactsOf(
  question: TicketTriageQuestion,
  areas: ReadonlyMap<string, RepositoryAreasRead | null>,
  code: ReadonlyMap<string, string | null> = new Map(),
): string {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const { ticket } = question;
  const fields = ticket.reporter.slice(0, limits.fields);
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
    `Parent ticket: ${parentLine(ticket.parent, limits.devItemName)}`,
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
    ...attachmentLines(question),
    '',
    '### The conversation under it, oldest first',
    '',
    ...(updates.length === 0 ? ['(none)'] : []),
    ...updates.map(
      (entry) =>
        `- ${entry.at.toISOString()} ${entry.fromRogo ? 'Rogo asked' : 'A person wrote'}: ${shown(entry.text, limits.update)}`,
    ),
    '',
    ...siblingLines(question),
    '## The modules',
    '',
    ...moduleEvidence(question, areas, code),
    `## The item types: ${types}`,
    '',
    '## The open Development items',
    '',
    ...(devItems.length === 0 ? ['(none)'] : []),
    ...devItems.flatMap((item) => [
      `- ${item.id} "${shown(item.name, limits.devItemName)}" — ${item.parentChecked ? 'parent row (never link), ' : ''}parent ${item.parentId ?? '(top-level)'}, modules ${item.moduleItemIds.join(', ') || '(none)'}, type ${shown(item.type, 100)}, status ${shown(item.status, 100)}, linked tickets ${item.ticketIds.join(', ') || '(none)'}`,
      ...(item.description.trim() === ''
        ? []
        : [`  ${shown(item.description, limits.devItemDescription).replaceAll('\n', '\n  ')}`]),
    ]),
    ...left(question.openDevItems.length, devItems.length, 'items'),
    ...refused,
  ].join('\n');
}

function codeSources(
  question: TicketTriageQuestion,
  code: ReadonlyMap<string, string | null>,
): Map<string, { readonly repositoryId: string; readonly sha: string | null }> {
  return new Map(
    activeModules(question).flatMap((module) =>
      module.repositoryId === null
        ? []
        : [
            [
              module.name.trim().toLowerCase(),
              { repositoryId: module.repositoryId, sha: code.get(module.repositoryId) ?? null },
            ] as const,
          ],
    ),
  );
}

const readKey = (repositoryId: string, path: string) => `${repositoryId}\u0000${path}`;
const searchKey = (repositoryId: string, text: string) =>
  `${repositoryId}\u0000${text.trim().toLowerCase()}`;

export interface TriageCodeLog {
  readonly reads: Set<string>;
  readonly searches: Set<string>;
}

export function newCodeLog(): TriageCodeLog {
  return { reads: new Set(), searches: new Set() };
}

export function triageCodeTools(
  question: TicketTriageQuestion,
  code: ReadonlyMap<string, string | null>,
  git: TriageCodeReader,
  log: TriageCodeLog,
): AskQuestionTool[] {
  const limits = TRIAGE_CODE_LIMITS;
  const sources = codeSources(question, code);
  const sourceOf = (input: Record<string, unknown>) => {
    const name = String(input['module']);
    const source = sources.get(name.trim().toLowerCase());
    if (source === undefined)
      throw new AskToolRefusedError(`${name} is not a module with a repository.`);
    if (source.sha === null) throw new AskToolRefusedError(`The code of ${name} cannot be read.`);
    return { ...source, sha: source.sha };
  };
  const moduleName = z.string().trim().min(1).max(200);
  return [
    {
      name: 'code_search',
      description:
        "Searches one module's code for a word or phrase, any case. Returns path, line and the line's text for each match.",
      inputSchema: z.object({ module: moduleName, text: z.string().min(2).max(200) }),
      read: async (input) => {
        const source = sourceOf(input);
        log.searches.add(searchKey(source.repositoryId, String(input['text'])));
        const found = await git.searchAtSha(
          source.repositoryId,
          source.sha,
          String(input['text']),
          limits.matches + 1,
        );
        return {
          matches: found.slice(0, limits.matches).map((match) => ({
            path: match.path,
            line: match.line,
            text: truncate(match.text.trim(), limits.matchText, { noting: true }),
          })),
          more: found.length > limits.matches,
        };
      },
    },
    {
      name: 'code_files',
      description:
        "Lists the files of one module's code under a folder (all files without `path`). Narrow the folder when `total` is larger than the files shown.",
      inputSchema: z.object({ module: moduleName, path: z.string().max(500).optional() }),
      read: async (input) => {
        const source = sourceOf(input);
        const files = await git.listFilesAtSha(
          source.repositoryId,
          source.sha,
          typeof input['path'] === 'string' ? input['path'] : '',
        );
        return { files: files.slice(0, limits.files), total: files.length };
      },
    },
    {
      name: 'code_read',
      description: `Reads one file of one module's code, ${String(limits.readLines)} lines at a time from \`fromLine\` (default 1).`,
      inputSchema: z.object({
        module: moduleName,
        path: z.string().min(1).max(500),
        fromLine: z.number().int().min(1).optional(),
      }),
      read: async (input) => {
        const source = sourceOf(input);
        const path = String(input['path']);
        const content = await git.readFileAtSha(source.repositoryId, source.sha, path);
        if (content === null)
          throw new AskToolRefusedError(`${path} is not a file of ${String(input['module'])}.`);
        log.reads.add(readKey(source.repositoryId, path));
        const lines = content.split('\n');
        const from = typeof input['fromLine'] === 'number' ? input['fromLine'] : 1;
        const shownLines = lines.slice(from - 1, from - 1 + limits.readLines);
        return {
          path,
          fromLine: from,
          toLine: from - 1 + shownLines.length,
          totalLines: lines.length,
          content: truncate(shownLines.join('\n'), limits.readCharacters, { noting: true }),
        };
      },
    },
  ];
}

function investigationProblem(
  verdict: TicketTriageVerdict,
  question: TicketTriageQuestion,
  code: ReadonlyMap<string, string | null>,
  log: TriageCodeLog,
): string | null {
  for (const module of activeModules(question)) {
    const repositoryId = module.repositoryId;
    if (repositoryId === null || (code.get(repositoryId) ?? null) === null) continue;
    const named = module.name.trim().toLowerCase();
    const entry = (verdict.investigation ?? []).find(
      (candidate) => candidate.module.trim().toLowerCase() === named,
    );
    if (entry === undefined)
      return `The investigation has no entry for ${module.name}. Search its code and say what you found there`;
    if (entry.searched.length === 0)
      return `The investigation of ${module.name} lists no searches. Search its code with code_search`;
    const unsearched = entry.searched.find(
      (text) => !log.searches.has(searchKey(repositoryId, text)),
    );
    if (unsearched !== undefined)
      return `The investigation of ${module.name} lists the search "${unsearched}", which you did not run there with code_search`;
    const unread = entry.read.find((path) => !log.reads.has(readKey(repositoryId, path)));
    if (unread !== undefined)
      return `The investigation of ${module.name} lists ${unread}, which you did not read there with code_read`;
  }
  return null;
}

export function codeEvidenceProblem(
  verdict: TicketTriageVerdict,
  question: TicketTriageQuestion,
  code: ReadonlyMap<string, string | null>,
  log: TriageCodeLog,
): string | null {
  const investigated = investigationProblem(verdict, question, code, log);
  if (investigated !== null) return investigated;
  for (const placement of verdict.placements) {
    if ('existingId' in placement) continue;
    const module = activeModules(question).find(
      (candidate) => candidate.name.trim().toLowerCase() === placement.module.trim().toLowerCase(),
    );
    if (module?.repositoryId === null || module?.repositoryId === undefined) continue;
    if (placement.codeEvidence.length === 0)
      return `The placement "${placement.title}" in ${module.name} cites no code. Search and read ${module.name}'s code and cite the files that show the work belongs there, or ask instead of placing it`;
    const unread = placement.codeEvidence.find(
      (cited) => !log.reads.has(readKey(module.repositoryId ?? '', cited.path)),
    );
    if (unread !== undefined)
      return `The placement "${placement.title}" cites ${unread.path}, which you did not read in ${module.name} with code_read`;
  }
  return null;
}

export class AskTicketTriageJudge implements TicketTriageJudge {
  constructor(
    private readonly deps: {
      readonly promptRoot: string;
      readonly areas: RepositoryFunctionalAreas;
      readonly git: TriageCodeReader;
      readonly codeHead: (repositoryId: string) => Promise<string | null>;
    },
  ) {}

  private async instructions(): Promise<string> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- one fixed name under the configured root
    return await readFile(path.join(this.deps.promptRoot, PROMPT_FILE), 'utf8');
  }

  private async areasOf(
    question: TicketTriageQuestion,
  ): Promise<Map<string, RepositoryAreasRead | null>> {
    const reads = await Promise.all(
      repositoriesOf(question).map(async (id) => [id, await this.deps.areas.of(id)] as const),
    );
    return new Map(reads);
  }

  private async codeOf(
    areas: ReadonlyMap<string, RepositoryAreasRead | null>,
  ): Promise<Map<string, string | null>> {
    const heads = await Promise.all(
      [...areas].map(
        async ([id, read]) =>
          [id, (await this.deps.codeHead(id)) ?? read?.headSha ?? null] as const,
      ),
    );
    return new Map(heads);
  }

  async judge(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
    signal?: AbortSignal,
  ): Promise<TicketTriageReply> {
    const [instructions, areas] = await Promise.all([this.instructions(), this.areasOf(question)]);
    const code = await this.codeOf(areas);
    const unreadable = unreadableRepositories(areas, code);
    if (unreadable.length > 0)
      return { ok: false, cause: 'code_unreadable', repositoryIds: unreadable };
    const log = newCodeLog();
    const opened = new Set<string>();
    let refused: string | undefined;
    const answer = await ask({
      purpose: TICKET_TRIAGE_PURPOSE,
      prompt: instructions.trimEnd(),
      evidence: [{ name: 'ticket', content: triageFactsOf(question, areas, code) }],
      tools: [
        ...triageCodeTools(question, code, this.deps.git, log),
        ...triageAttachmentTool(question, opened),
      ],
      output: {
        description:
          'Where the ticket belongs, decided from the code you read, or why it is unsorted. Include questions and the code that supports each new placement.',
        schema: ticketTriageVerdictSchema,
        example: EXAMPLE,
      },
      scope: { customerId: question.customerId },
      accept: (verdict) => {
        const problem =
          unopenedAttachment(question, opened) ?? codeEvidenceProblem(verdict, question, code, log);
        if (problem !== null) {
          refused = problem;
          return problem;
        }
        return accept(verdict);
      },
      ...(signal !== undefined && { signal }),
    });
    if (answer.ok) return { ok: true, verdict: answer.value };
    return answer.reason === 'invalid' && refused !== undefined
      ? { ok: false, cause: 'invalid', refused }
      : { ok: false, cause: answer.reason };
  }
}

export function unreadableRepositories(
  areas: ReadonlyMap<string, RepositoryAreasRead | null>,
  code: ReadonlyMap<string, string | null>,
): string[] {
  return [...areas]
    .filter(([id, read]) => read?.status === 'unreadable' || (code.get(id) ?? null) === null)
    .map(([id]) => id);
}

function repositoriesOf(question: TicketTriageQuestion): string[] {
  return [
    ...new Set(
      activeModules(question).flatMap((module) =>
        module.repositoryId === null ? [] : [module.repositoryId],
      ),
    ),
  ];
}

function parentLine(parent: Ticket['parent'], limit: number): string {
  if (parent === null) return '(none)';
  return `${parent.id} "${shown(parent.name, limit)}"`;
}

function devLabel(id: string, names: ReadonlyMap<string, string>): string {
  return `${id} "${shown(names.get(id) ?? '(closed or unknown)', 200)}"`;
}
