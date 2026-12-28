import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type TicketTriageVerdict, ticketTriageVerdictSchema } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { ask } from '../../../models/core/ask/ask.js';
import type {
  RepositoryFinding,
  RepositoryQuestions,
  RepositorySelection,
} from '../../../models/core/ports/RepositoryQuestions.port.js';
import { historyEvent, withHistory } from '../../../shared/core/domain/question-history.js';
import type { TicketBoardModule } from '../../core/ports/TicketBoardConnections.port.js';
import type { Ticket } from '../../core/ports/TicketBoards.port.js';
import type {
  TicketTriageJudge,
  TicketTriageQuestion,
  TicketTriageReply,
} from '../../core/ports/TicketTriageJudge.port.js';
import { summaryLength } from '../../core/tickets/summary-rule.js';
import {
  attachmentKind,
  attachmentLines,
  listedAttachments,
  triageAttachmentTool,
  unopenedAttachment,
} from './triage-attachments.js';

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
  devItems: 2000,
  devItemName: 300,
  devItemDescription: 3000,
} as const;

const EXAMPLE: TicketTriageVerdict = {
  investigation: [
    {
      module: 'Portal',
      searched: [],
      read: ['src/statements/export.ts'],
      finding:
        'The statement export lives here: export.ts reads the whole range in one query, which is what fails past twelve months.',
    },
    {
      module: 'Payments',
      searched: [],
      read: ['src/transfer.ts'],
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

function activeModules(question: TicketTriageQuestion) {
  return question.modules.filter((m) => m.used);
}

function selections(question: TicketTriageQuestion): RepositorySelection[] {
  return activeModules(question).flatMap((m) =>
    m.repositoryId
      ? [
          {
            repositoryId: m.repositoryId,
            alias: m.name,
            description: shown(m.description, TRIAGE_EVIDENCE_LIMITS.moduleDescription),
          },
        ]
      : [],
  );
}

function moduleEvidence(
  question: TicketTriageQuestion,
  findings: ReadonlyMap<string, RepositoryFinding>,
) {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const modules = activeModules(question);
  const devItems = question.openDevItems.slice(0, limits.devItems);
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
    const answer = findings.get(repository);
    if (!answer) throw new Error('Missing repository finding');
    lines.push(`  Code: repository ${repository} at ${answer.revision}`);
    if (!rendered.has(repository)) {
      rendered.add(repository);
      lines.push(
        JSON.stringify({
          aliases: answer.aliases,
          responsibilities: answer.responsibilities,
          status: answer.status,
          finding: answer.finding,
          uncertainty: answer.uncertainty,
          evidence: answer.evidence,
        }),
      );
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

function reportOf(question: TicketTriageQuestion) {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const { ticket } = question;
  const fields = ticket.reporter.slice(0, limits.fields);
  const updates = question.conversation.slice(-limits.updates);
  return [
    `Parent ticket: ${parentLine(ticket.parent, limits.devItemName)}`,
    '',
    shown(ticket.description, limits.description),
    '',
    `Type: ${shown(ticket.type, limits.field)}`,
    `Severity: ${shown(ticket.severity, limits.field)}`,
    ...fields.map(
      (field) => `- ${shown(field.title, limits.field)}: ${shown(field.text, limits.field)}`,
    ),
    ...left(ticket.reporter.length, fields.length, 'fields'),
    '',
    '### The conversation under it, oldest first',
    '',
    ...(updates.length === 0 ? ['(none)'] : []),
    ...updates.map(
      (entry) =>
        `- ${entry.at.toISOString()} ${entry.fromRogo ? 'Rogo asked' : 'A person wrote'}: ${shown(entry.text, limits.update)}`,
    ),
  ].join('\n');
}

function triageFactsOf(
  question: TicketTriageQuestion,
  report: string,
  findings: ReadonlyMap<string, RepositoryFinding>,
): string {
  const limits = TRIAGE_EVIDENCE_LIMITS;
  const { ticket } = question;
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
    report,
    '',
    `Modules: ${ticket.moduleItemIds.slice(0, limits.modules).join(', ') || '(none)'}`,
    `Summary limit: ${String(question.summaryMaxLength)} characters. Current length: ${String(summaryLength(ticket.name))}.`,
    `Available severity labels: ${question.severityLabels.map((label) => shown(label, 100)).join(', ')}`,
    ...attachmentLines(question),
    '',
    ...siblingLines(question),
    '## The modules',
    '',
    ...moduleEvidence(question, findings),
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

function investigationProblem(
  verdict: TicketTriageVerdict,
  modules: ReadonlyMap<string, TicketBoardModule>,
  findings: ReadonlyMap<string, RepositoryFinding>,
): string | null {
  const entries = new Set<string>();
  for (const entry of verdict.investigation ?? []) {
    const name = entry.module.trim().toLowerCase();
    const module = modules.get(name);
    if (!module || entries.has(name)) return 'Use each known module name at most once';
    entries.add(name);
    if (entry.searched.length > 0) return 'Leave searched empty. Use only the verified findings';
    const answer = module.repositoryId ? findings.get(module.repositoryId) : undefined;
    if (entry.read.some((path) => !answer?.evidence.some((c) => c.path === path)))
      return `The investigation of ${module.name} lists an unverified path`;
  }
  const mapped = [...modules].filter(([, module]) => module.repositoryId);
  const missed = mapped.length <= 20 ? mapped.find(([name]) => !entries.has(name)) : undefined;
  return missed
    ? `The investigation has no entry for ${missed[1].name}. Use its verified finding`
    : null;
}

function codeEvidenceProblem(
  verdict: TicketTriageVerdict,
  question: TicketTriageQuestion,
  findings: ReadonlyMap<string, RepositoryFinding>,
): string | null {
  const modules = new Map(activeModules(question).map((m) => [m.name.trim().toLowerCase(), m]));
  const problem = investigationProblem(verdict, modules, findings);
  if (problem) return problem;
  for (const placement of verdict.placements) {
    if ('existingId' in placement) continue;
    const module = modules.get(placement.module.trim().toLowerCase());
    if (!module?.repositoryId) continue;
    const answer = findings.get(module.repositoryId);
    if (answer?.status !== 'supported')
      return `No positive evidence for ${module.name}. Ask instead of placing the work`;
    if (placement.codeEvidence.length === 0)
      return `The placement in ${module.name} cites no code. Cite verified evidence or ask`;
    const missing = placement.codeEvidence.find(
      (cited) => !answer.evidence.some((c) => c.path === cited.path),
    );
    if (missing) return `${missing.path} is not verified for ${module.name}`;
  }
  return null;
}

function validatePlacement(
  verdict: TicketTriageVerdict,
  question: TicketTriageQuestion,
  opened: ReadonlySet<string>,
  findings: ReadonlyMap<string, RepositoryFinding>,
) {
  const missed = unopenedAttachment(question, opened);
  const problem = missed ?? codeEvidenceProblem(verdict, question, findings);
  const issue = missed ? 'attachment_unopened' : 'unverified_evidence';
  const destination = new Set(verdict.placements.flatMap((p) => ('module' in p ? [p.module] : [])));
  historyEvent({
    stage: 'placement',
    operation: 'evidence',
    result: problem ? 'refused' : 'ok',
    submitted: true,
    cause: problem ? issue : undefined,
    moduleIds: question.modules.filter((m) => destination.has(m.name)).map((m) => m.itemId),
    itemIds: verdict.placements.flatMap((p) => ('existingId' in p ? [p.existingId] : [])),
    count: verdict.questions.length,
  });
  return problem;
}

type Failed = Extract<TicketTriageReply, { ok: false }>;

function checkedFindings(
  ids: Set<string>,
  answers: readonly RepositoryFinding[],
): Failed | Map<string, RepositoryFinding> {
  const findings = new Map<string, RepositoryFinding>();
  for (const finding of answers) {
    if (!ids.has(finding.repositoryId) || findings.has(finding.repositoryId))
      return { ok: false, cause: 'invalid' };
    if (finding.status !== 'supported' && finding.status !== 'negative') {
      if (finding.status === 'unavailable') continue;
      return { ok: false, cause: finding.status };
    }
    if (finding.evidence.length === 0 || !finding.revision) continue;
    findings.set(finding.repositoryId, finding);
  }
  const missing = [...ids].filter((id) => !findings.has(id));
  return missing.length > 0
    ? { ok: false, cause: 'code_unreadable', repositoryIds: missing }
    : findings;
}

export class AskTicketTriageJudge implements TicketTriageJudge {
  constructor(
    private readonly deps: {
      readonly promptRoot: string;
      readonly questions: RepositoryQuestions;
    },
  ) {}

  private async instructions(): Promise<string> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- one fixed name under the configured root
    return await readFile(path.join(this.deps.promptRoot, PROMPT_FILE), 'utf8');
  }

  private async investigate(
    question: TicketTriageQuestion,
    questionId: string,
    report: string,
    attachments: ReturnType<typeof triageAttachmentTool>,
    signal?: AbortSignal,
  ): Promise<Failed | Map<string, RepositoryFinding>> {
    const repositories = selections(question);
    const ids = new Set(repositories.map((r) => r.repositoryId));
    if (ids.size === 0) return new Map();
    if (question.evaluation?.findings) return checkedFindings(ids, question.evaluation.findings);
    const result = await this.deps.questions.investigate({
      customerId: question.customerId,
      questionId,
      repositories,
      projectIds: activeModules(question).flatMap((m) => (m.projectId ? [m.projectId] : [])),
      question: shown(question.ticket.name, TRIAGE_EVIDENCE_LIMITS.devItemName),
      context: [
        report,
        ...attachmentLines(question, true),
        'Explain current behavior, whether a change is needed here, and any existing support.',
      ].join('\n'),
      attachments: attachments.map((tool) => ({ ...tool, name: 'read_attachment' })),
      deadlineMs: Date.now() + 20 * 60_000,
      authorize: (id) => Promise.resolve(ids.has(id)),
      ...(signal && { signal }),
    });
    if (result.failure === 'forbidden')
      return { ok: false, cause: 'code_unreadable', repositoryIds: [...ids] };
    if (result.failure && result.failure !== 'unavailable')
      return { ok: false, cause: result.failure };
    const checked = checkedFindings(ids, result.answers);
    if (result.failure && checked instanceof Map)
      return { ok: false, cause: 'code_unreadable', repositoryIds: [...ids] };
    return checked;
  }

  async judge(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
    signal?: AbortSignal,
  ): Promise<TicketTriageReply> {
    if (signal?.aborted) return { ok: false, cause: 'stopped' };
    const questionId = question.evaluation?.id ?? randomUUID();
    return withHistory(
      { questionId, customerId: question.customerId, ticketId: question.ticket.id },
      async (): Promise<TicketTriageReply> => {
        const opened = new Set<string>();
        const attachments = triageAttachmentTool(question, opened);
        const report = reportOf(question);
        for (const attachment of listedAttachments(question)) {
          const kind = attachmentKind(attachment);
          historyEvent({
            stage: 'setup',
            operation: 'attachment',
            result: kind === 'unreadable' ? 'skipped' : 'ok',
            attachmentId: attachment.id,
            outcome: kind,
          });
        }
        const reused = question.evaluation?.findings !== undefined;
        const findings = await this.investigate(question, questionId, report, attachments, signal);
        if (!(findings instanceof Map)) {
          historyEvent({
            stage: 'placement',
            operation: 'decide',
            result: 'skipped',
            cause: findings.cause,
            submitted: false,
          });
          return findings;
        }
        if (question.evaluation) question.evaluation.findings = [...findings.values()];
        opened.clear();
        historyEvent({
          stage: 'placement',
          operation: 'decide',
          result: 'started',
          reused,
          repositoryIds: [...findings.keys()],
          count: findings.size,
        });
        const instructions = await this.instructions();
        let refused: string | undefined;
        let submitted = false;
        const answer = await ask({
          purpose: TICKET_TRIAGE_PURPOSE,
          prompt: instructions.trimEnd(),
          evidence: [{ name: 'ticket', content: triageFactsOf(question, report, findings) }],
          tools: attachments,
          correlationId: questionId,
          timeoutMs: 5 * 60_000,
          output: {
            description:
              'Where the ticket belongs, decided from verified repository findings, or why it is unsorted. Include questions and the code that supports each new placement.',
            schema: ticketTriageVerdictSchema,
            example: EXAMPLE,
          },
          scope: { customerId: question.customerId },
          accept: (verdict) => {
            submitted = true;
            const problem = validatePlacement(verdict, question, opened, findings);
            if (problem !== null) {
              refused = problem;
              return problem;
            }
            return accept(verdict);
          },
          ...(signal !== undefined && { signal }),
        });
        historyEvent({
          stage: 'placement',
          operation: 'decide',
          result: answer.ok ? 'ok' : 'refused',
          submitted,
          cause: answer.ok ? undefined : answer.reason,
          requestId: answer.askId,
        });
        if (signal?.aborted) return { ok: false, cause: 'stopped' };
        if (answer.ok) return { ok: true, verdict: answer.value };
        return answer.reason === 'invalid' && refused !== undefined
          ? { ok: false, cause: 'invalid', refused }
          : { ok: false, cause: answer.reason };
      },
    );
  }
}

function parentLine(parent: Ticket['parent'], limit: number): string {
  if (parent === null) return '(none)';
  return `${parent.id} "${shown(parent.name, limit)}"`;
}

function devLabel(id: string, names: ReadonlyMap<string, string>): string {
  return `${id} "${shown(names.get(id) ?? '(closed or unknown)', 200)}"`;
}
