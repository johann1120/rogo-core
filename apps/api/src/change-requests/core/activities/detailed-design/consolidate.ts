// The detailed design's consolidate mode (_plans/mvp-rework/09-design-panel.md "Contracts and
// consolidate modes"): what a detailed-design panel's consolidator accounts for, member by
// member, and how a member's detail reads in its prompt.
//
// The items are the detail's lines: each file (`file:<path>`, unique through the gate's
// `dd_file_duplicate`) and each other artifact (`artifact:<kind>:<name>`, unique through
// `dd_artifact_duplicate`), each `minor`. A detailed design records no decisions, risks or
// alternatives: a rejected approach goes in its narrative and in the disposition's reason. The
// obligation answers are owed by nobody: the consolidator answers the list itself. Each claim a
// member states about what exists is an item too (`claim:<kind>:<path>[#<symbol>]`, minor —
// verified-review-cycle 1.5), keyed by what it is about so members' claims about one thing share
// an id; the members' section shows them once across the panel, the ones members state
// differently marked `disagreed` (`structured-contract/panel/member-claims.ts`).
//
// The render reads the payload — summary, narrative, files, artifacts and the rest as compact
// lines — since `toOutput`'s rendered documents are a review surface's, not a contract promise.
// And each member's citations (verified-review-cycle 9.1): what its lines and answers rest on —
// every existing or removed file's `citations` (path, line, symbol, what the code there does) and
// every obligation answer of its `documentConformance` (each row's status and locator, each
// item's status, locators and reason). Its claims' places are under "The members' claims", and an
// interface or data-model change's citations ride on its own compact line. Bounded per member and
// per line (`CITATION_*`), what is left out counted, never silently dropped.
//
// Pure: no I/O, no clock.

import { answerLocatorsOf, type Claim, schemaIssuesOf } from '@rogo/api-schemas';
import { andMore, oneLine } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { claimsOf } from '../../review-protocol/adapter.js';
import type {
  ConsolidateMode,
  PanelItem,
  PanelMemberOutput,
} from '../../structured-contract/panel/consolidate-mode.js';
import {
  compactSection,
  itemLines,
  renderEachMember,
} from '../../structured-contract/panel/design-mode.js';
import { claimItemsOf } from '../../structured-contract/panel/member-claims.js';

import { detailedDesignProtocol } from './review-protocol.js';
import {
  detailedDesignArtifactSchema,
  detailedDesignFileSchema,
  type SubmitDetailedDesignInput,
} from './schema.js';

// What the mode reads of a detailed design: the lines its items are, through their own schemas
// (a member that does not read is a fault surfaced, never an empty one), and the rest loosely,
// for the render.
const detailReadSchema = z.object({
  files: z
    .array(
      detailedDesignFileSchema.pick({ path: true, status: true, components: true, change: true }),
    )
    .default([]),
  otherArtifacts: z
    .array(
      detailedDesignArtifactSchema.pick({ kind: true, name: true, components: true, change: true }),
    )
    .default([]),
});

const renderReadSchema = z.object({
  summary: z.array(z.string()).default([]),
  narrative: z.string().default(''),
  interfaceChanges: z.array(z.record(z.string(), z.unknown())).default([]),
  dataModelChanges: z.array(z.record(z.string(), z.unknown())).default([]),
  verification: z.array(z.record(z.string(), z.unknown())).default([]),
  openQuestions: z.array(z.record(z.string(), z.unknown())).default([]),
});

type Detail = z.infer<typeof detailReadSchema>;

// What the citations render reads, loosely and apart from the rest, so a payload it cannot read
// loses its citations alone, never its detail: each file's citations, and each obligation answer.
const citationReadSchema = z.object({
  path: z.string(),
  line: z.number().optional(),
  symbol: z.string().optional(),
  proposed: z.boolean().optional(),
  justification: z.string().default(''),
});

const answerReadSchema = z.object({
  n: z.number(),
  status: z.string(),
  locator: z.string().optional(),
  locators: z.array(z.string()).optional(),
  reason: z.string().optional(),
});

const citationsReadSchema = z.object({
  files: z
    .array(z.object({ path: z.string(), citations: z.array(citationReadSchema).default([]) }))
    .default([]),
  documentConformance: z
    .array(
      z.object({
        documentId: z.string(),
        status: z.string(),
        locator: z.string().optional(),
        reason: z.string().optional(),
        decisionId: z.string().optional(),
        items: z.array(answerReadSchema).optional(),
      }),
    )
    .default([]),
});

// A member's citations shown at most: each list on its own bound, so a long obligation list never
// crowds out the files' citations; each line cut at `CITATION_LINE_MAX` characters.
export const CITATION_FILE_LINES_SHOWN = 60;
export const CITATION_ANSWER_LINES_SHOWN = 120;
export const CITATION_LINE_MAX = 300;

function readDetail(payload: unknown): Detail {
  const parsed = detailReadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `detailed_design@1 consolidate mode: a detailed design does not read (${schemaIssuesOf(
        parsed.error,
        { separator: '; ', root: '' },
      )})`,
    );
  }
  return parsed.data;
}

// An artifact's identity, as `dd_artifact_duplicate` keys it.
function artifactItemId(artifact: { kind: string; name: string }): string {
  return `artifact:${artifact.kind}:${artifact.name}`;
}

function fileItemId(file: { path: string }): string {
  return `file:${file.path}`;
}

// The claims a detailed design states (verified-review-cycle 1.3), read through its doer adapter
// as the framework reads any doer's (`claimsOf`, 1.2): none on a delivery stored before claims.
function detailClaimsOf(payload: unknown): readonly Claim[] {
  return claimsOf(detailedDesignProtocol, payload as SubmitDetailedDesignInput);
}

function detailItemsOf(payload: unknown): PanelItem[] {
  const detail = readDetail(payload);
  return [
    ...detail.files.map(
      (file): PanelItem => ({
        id: fileItemId(file),
        rank: 'minor',
        text: `${file.status}, serves ${file.components.join(', ')}: ${file.change.join('; ')}`,
      }),
    ),
    ...detail.otherArtifacts.map(
      (artifact): PanelItem => ({
        id: artifactItemId(artifact),
        rank: 'minor',
        text: `serves ${artifact.components.join(', ')}: ${artifact.change.join('; ')}`,
      }),
    ),
    ...claimItemsOf(detailClaimsOf(payload)),
  ];
}

// A member's detail: its items (every file and artifact, each with its change, and every claim by
// its id — the claims themselves are shown once for the panel, after the members), then its
// summary, narrative and the rest of its payload as compact lines.
function renderMember(member: PanelMemberOutput): string[] {
  const lines = [
    '**Items** (id · rank — what your `disposition` names)',
    ...itemLines(detailItemsOf(member.payload)),
  ];
  const rest = renderReadSchema.safeParse(member.payload);
  if (!rest.success) return [...lines, '', ...citationLines(member.payload)];
  const { summary, narrative, interfaceChanges, dataModelChanges, verification, openQuestions } =
    rest.data;
  return [
    ...lines,
    '',
    ...citationLines(member.payload),
    ...compactSection('Summary', summary),
    ...(narrative.trim() === '' ? [] : ['', '**Narrative**', '', narrative.trim(), '']),
    ...compactSection('Interface changes', interfaceChanges),
    ...compactSection('Data model changes', dataModelChanges),
    ...compactSection('Verification', verification),
    ...compactSection('Open questions', openQuestions),
  ];
}

// ── a member's citations (verified-review-cycle 9.1) ─────────────────────────

type CitationRead = z.infer<typeof citationReadSchema>;
type AnswerRead = z.infer<typeof answerReadSchema>;

// One citation: `path:line` · `symbol` (proposed) — what the code there does.
function citationText(citation: CitationRead): string {
  const at =
    citation.line === undefined ? citation.path : `${citation.path}:${String(citation.line)}`;
  const proposed = citation.proposed === true ? ' (proposed)' : '';
  const symbol = citation.symbol === undefined ? '' : ` · \`${citation.symbol}\`${proposed}`;
  const why = citation.justification.trim() === '' ? '' : ` — ${citation.justification}`;
  return `\`${at}\`${symbol}${why}`;
}

function codeSpan(text: string): string {
  return `\`${text}\``;
}

// One obligation answer: `#n` · status · its locators, or why not.
function answerText(answer: AnswerRead): string {
  const locators = answerLocatorsOf(answer);
  const cited = locators.map((locator) => codeSpan(locator)).join('; ');
  const at = locators.length === 0 ? '' : ` · ${cited}`;
  const reason =
    answer.reason === undefined || answer.reason.trim() === '' ? '' : ` — ${answer.reason}`;
  return `#${String(answer.n)} · ${answer.status}${at}${reason}`;
}

// A list's bullets — each a prefix (its bullet and indent) and its text — the text cut to one line
// of `CITATION_LINE_MAX`, at most `shown` of them, then the count of the rest.
function boundedLines(bullets: readonly (readonly [string, string])[], shown: number): string[] {
  const lines = bullets.map(([prefix, text]) => `${prefix}${oneLine(text, CITATION_LINE_MAX)}`);
  const bounded = andMore(lines, shown);
  return bounded.map((line, index) => (index < shown ? line : `- ${line}, not shown`));
}

// What a member's lines and answers rest on, as the consolidator weighs them: the files'
// citations, by the file item they belong to, then the obligation answers by document. Nothing
// for a member that cites nothing, and for one whose citations do not read.
function citationLines(payload: unknown): string[] {
  const read = citationsReadSchema.safeParse(payload);
  if (!read.success) return [];
  const { files, documentConformance } = read.data;
  const fileLines = files.flatMap((file) =>
    file.citations.map(
      (citation) => ['- ', `\`${fileItemId(file)}\` — ${citationText(citation)}`] as const,
    ),
  );
  const answerLines = documentConformance.flatMap((row) => {
    const at = row.locator === undefined ? '' : ` · \`${row.locator}\``;
    const why = [
      row.reason,
      row.decisionId === undefined ? undefined : `decision ${row.decisionId}`,
    ]
      .filter((part): part is string => part !== undefined && part.trim() !== '')
      .join('; ');
    const tail = why === '' ? '' : ` — ${why}`;
    return [
      ['- ', `${codeSpan(row.documentId)} · ${row.status}${at}${tail}`] as const,
      ...(row.items ?? []).map((answer) => ['  - ', answerText(answer)] as const),
    ];
  });
  return [
    ...(fileLines.length === 0
      ? []
      : [
          '**Citations** (what its existing and removed files rest on)',
          ...boundedLines(fileLines, CITATION_FILE_LINES_SHOWN),
          '',
        ]),
    ...(answerLines.length === 0
      ? []
      : [
          '**Obligation answers** (its `documentConformance`: evidence, not an entry you owe)',
          ...boundedLines(answerLines, CITATION_ANSWER_LINES_SHOWN),
          '',
        ]),
  ];
}

export const detailedDesignConsolidateMode: ConsolidateMode = {
  itemsOf: detailItemsOf,
  claimsOf: detailClaimsOf,
  renderMembers: (members) => renderEachMember(members, renderMember),
  reviseBy: 'consolidator',
  owes: 'every',
  leadBlock: 'panel-consolidate-detailed-design.md',
};
