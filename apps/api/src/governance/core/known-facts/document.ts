// A functional area's facts as the target repository keeps them: `_rogo/facts/<area>.md`, a
// `reference` document of the `_rogo` catalog (`_docs/features/document-driven-governance.md`), so
// the document index reads it, delivers it by its `functionalAreas` like every control document,
// and binds nothing (a reference owes no obligation). One section per fact, headed by its key:
//
//   ## deploy-md-1a2b3c4d
//
//   A migration that fails is recorded as failed in `_prisma_migrations` …
//
//   Source: `_docs/deploy.md:448` (A failed migration)
//
//   ```text
//   ### A failed migration
//
//   A migration that fails is recorded as failed …
//   ```
//
// Rendered from the store's facts — deterministic, so a retried write is byte-identical — and
// parsed back (`parseFactDocument`) so a fact written by hand into the file is kept when Rogo
// rewrites it. Pure.

import { collapseWhitespace, headings, splitLines } from '@rogo/api-schemas/primitives';

import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';

import { factDocumentId, factDocumentPath } from './fact.js';

export const FACT_ARTIFACT_TYPE = 'known_fact';

/** One fact as its document holds it. */
export interface FactEntry {
  key: string;
  statement: string;
  source: { path: string; line?: number | undefined; section?: string | undefined; quote: string };
  // Where it was accepted, as the document names it (`CR-14`); absent: not said.
  acceptedOn?: string | undefined;
}

const SOURCE_PREFIX = 'Source: `';
const ACCEPTED_ON = ' · accepted on ';

// A `reference` document carries no all-caps RFC 2119 keyword (`document-driven-governance.md`,
// hard rule 4): a quoted one is written in lower case. The store keeps the source's own words.
const RFC_KEYWORDS =
  /\b(MUST NOT|MUST|SHALL NOT|SHALL|SHOULD NOT|SHOULD|REQUIRED|RECOMMENDED|MAY|OPTIONAL)\b/gu;

function plainCase(text: string): string {
  return text.replaceAll(RFC_KEYWORDS, (word) => word.toLowerCase());
}

const INSTRUCTION =
  'Each fact below is a document’s own words a person accepted for this functional area. Never state otherwise. ' +
  'To rely on one, state a doc_fact claim with this file as its subject, the fact’s key as its symbol and the words you rely on as expected.';

/** The document for `area`'s facts, ordered by key — with none left, the document says so. */
export function renderFactDocument(area: string, entries: readonly FactEntry[]): string {
  const sorted = [...entries].toSorted((a, b) => a.key.localeCompare(b.key, 'en'));
  const frontmatter = [
    '---',
    `id: ${factDocumentId(area)}`,
    `title: Known facts — ${area}`,
    `description: Facts a person accepted for ${area}, each quoted from the document it comes from.`,
    'kind: reference',
    'status: active',
    'concerns: [documentation]',
    'activities:',
    `  designer: ${INSTRUCTION}`,
    `  planner: ${INSTRUCTION}`,
    `  coder: ${INSTRUCTION}`,
    '  reviewer: These facts hold. A design, plan or change that contradicts one is wrong; a doc_fact claim citing one is checked against it.',
    `functionalAreas: [${area}]`,
    'delivery: inline',
    '---',
  ];
  const body = [
    'Written by Rogo (`_docs/features/known-facts.md`): each fact a person accepted from a claim its source refuted.',
    'A fact is retired when its source stops saying it; change the source, not the quote.',
    ...(sorted.length === 0 ? ['No fact holds here now.'] : []),
    ...sorted.flatMap((entry) => sectionOf(entry)),
  ];
  return `${[...frontmatter, '', ...body.flatMap((line) => [line, ''])].join('\n').trimEnd()}\n`;
}

function sectionOf(entry: FactEntry): string[] {
  const place =
    entry.source.line === undefined
      ? entry.source.path
      : `${entry.source.path}:${String(entry.source.line)}`;
  const section = entry.source.section === undefined ? '' : ` (${oneSpace(entry.source.section)})`;
  const accepted = entry.acceptedOn === undefined ? '' : ` · accepted on ${entry.acceptedOn}`;
  return [
    `## ${entry.key}`,
    plainCase(oneSpace(entry.statement)),
    `Source: \`${place}\`${section}${accepted}`,
    fenced(plainCase(entry.source.quote.trim())),
  ];
}

// The quote verbatim in a fence longer than any backtick run in it: its lines stay the source's,
// so a `doc_fact` claim on the landed file checks a quote across lines as it does on the source.
function fenced(quote: string): string {
  const longest = Math.max(0, ...[...quote.matchAll(/`+/gu)].map((run) => run[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}text`, quote, fence].join('\n');
}

function oneSpace(text: string): string {
  return collapseWhitespace(text);
}

/** The facts a document holds, in its order; a section not in the shape is skipped. */
export function parseFactDocument(text: string): FactEntry[] {
  const lines = splitLines(text);
  const sections = headings(text, { levels: [2] });
  return sections.flatMap((heading, index) => {
    const next = sections.at(index + 1);
    const body = lines.slice(heading.line, next === undefined ? lines.length : next.line - 1);
    const entry = entryOf(heading.text, body);
    return entry === null ? [] : [entry];
  });
}

interface SourceLine {
  path: string;
  line?: number;
  section?: string;
  acceptedOn?: string;
}

// `Source: \`<path>[:<line>]\`[ (<section>)][ · accepted on <CR>]`, as `sectionOf` writes it.
function sourceLineOf(text: string): SourceLine | null {
  if (!text.startsWith(SOURCE_PREFIX)) return null;
  const close = text.indexOf('`', SOURCE_PREFIX.length);
  if (close === -1) return null;
  const place = text.slice(SOURCE_PREFIX.length, close);
  let rest = text.slice(close + 1);
  let acceptedOn: string | undefined;
  const accepted = rest.lastIndexOf(ACCEPTED_ON);
  if (accepted !== -1) {
    acceptedOn = rest.slice(accepted + ACCEPTED_ON.length).trim();
    rest = rest.slice(0, accepted);
  }
  const section = rest.startsWith(' (') && rest.endsWith(')') ? rest.slice(2, -1) : undefined;
  const colon = place.lastIndexOf(':');
  const lineText = colon === -1 ? '' : place.slice(colon + 1);
  const line = /^\d+$/u.test(lineText) ? Number(lineText) : undefined;
  const path = line === undefined ? place : place.slice(0, colon);
  if (path === '') return null;
  return {
    path,
    ...(line !== undefined && { line }),
    ...(section !== undefined && section !== '' && { section }),
    ...(acceptedOn !== undefined && acceptedOn !== '' && { acceptedOn }),
  };
}

function entryOf(key: string, lines: readonly string[]): FactEntry | null {
  const sourceAt = lines.findIndex((line) => sourceLineOf(line.trim()) !== null);
  if (key === '' || sourceAt === -1) return null;
  const statement = collapseWhitespace(lines.slice(0, sourceAt).join(' '));
  const source = sourceLineOf(lines.at(sourceAt)?.trim() ?? '');
  const quote = fencedText(lines.slice(sourceAt + 1));
  if (statement === '' || source === null || quote === '') return null;
  const { acceptedOn, ...place } = source;
  return {
    key,
    statement,
    source: { ...place, quote },
    ...(acceptedOn !== undefined && { acceptedOn }),
  };
}

// The text of the first fenced block among `lines`, as `fenced` writes it; '' when there is none.
function fencedText(lines: readonly string[]): string {
  const open = lines.findIndex((line) => /^`{3,}/u.test(line.trim()));
  if (open === -1) return '';
  const fence = /^`+/u.exec(lines.at(open)?.trim() ?? '')?.[0] ?? '```';
  const rest = lines.slice(open + 1);
  const close = rest.findIndex((line) => line.trim() === fence);
  return (close === -1 ? rest : rest.slice(0, close)).join('\n').trim();
}

/** The document write for `area`, as an artifact the step commits. */
export function factDocumentArtifact(area: string, entries: readonly FactEntry[]): AgentArtifact {
  return {
    relativePath: factDocumentPath(area),
    content: renderFactDocument(area, entries),
    artifactType: FACT_ARTIFACT_TYPE,
  };
}
