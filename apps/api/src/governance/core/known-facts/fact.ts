// A known fact (verified-review-cycle 10, `_docs/features/known-facts.md`): what a person accepted
// from a claim a document refuted — the document's own words and where they are — kept per
// repository and functional area, delivered to later change requests and written into the target
// repository's `_rogo/facts/<area>.md`.
//
// This file holds the fact's shape as the store keeps it and the pure names every part reads: its
// identity (repository + functional area + `factKeyOf` of its source), its document's path and id,
// and which paths are documents. Nothing here reads or writes.

import type { KnownFactWire } from '@rogo/api-schemas';
import {
  collapseWhitespace,
  headings,
  normalizeRepoPath,
  slug,
  splitLines,
} from '@rogo/api-schemas/primitives';

import { shortDigest } from '../../../shared/core/domain/content-digest.js';

/** A fact as the store keeps it: its wire shape less its document path, and a version. */
export interface KnownFactRecord extends Omit<KnownFactWire, 'documentPath'> {
  // Bumped on every write: a transition is applied to the version it was read at, or retried.
  version: number;
}

/** What a fact is identified by. */
export interface KnownFactIdentity {
  repositoryId: string;
  functionalArea: string;
  factKey: string;
}

/** The folder the facts' documents live in, one per functional area. */
export const FACTS_DIR = '_rogo/facts';

/** `_rogo/facts/<area>.md`: the document a functional area's facts are written to. */
export function factDocumentPath(functionalArea: string): string {
  return `${FACTS_DIR}/${slug(functionalArea, { fallback: 'area' })}.md`;
}

/** `known-facts.<area>`: that document's id in the document index. */
export function factDocumentId(functionalArea: string): string {
  return `known-facts.${slug(functionalArea, { fallback: 'area' })}`;
}

/** Whether a repo path is one of the facts' documents. */
export function isFactDocumentPath(path: string): boolean {
  const normal = normalizeRepoPath(path) ?? path;
  return normal.startsWith(`${FACTS_DIR}/`) && normal.endsWith('.md');
}

// What counts as a document: prose a person writes for people, never code or configuration. A
// refutation whose evidence is in one is a known fact's source.
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  'md',
  'mdx',
  'markdown',
  'rst',
  'adoc',
  'txt',
]);

/** Whether a repo path is a document (`.md`, `.mdx`, `.markdown`, `.rst`, `.adoc`, `.txt`). */
export function isDocumentPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && DOCUMENT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * The words a key is taken over: whitespace collapsed, markdown's emphasis and code marks dropped,
 * lowercased — so a quote re-read with other wrapping, or with `**` around a word, is the same fact.
 */
export function normalisedQuote(quote: string): string {
  return collapseWhitespace(quote.replaceAll(/[*`_]/gu, '')).toLowerCase();
}

/**
 * The normalised fact key: the source document's name and a digest of its path and its normalised
 * words — `deploy-md-1a2b3c4d`. The same words at the same document are one fact, wherever in it
 * they moved and whichever claim they refuted.
 */
export function factKeyOf(source: { path: string; quote: string }): string {
  const path = normalizeRepoPath(source.path) ?? source.path;
  const name = slug(path.slice(path.lastIndexOf('/') + 1), { fallback: 'doc' });
  const digest = shortDigest([path, normalisedQuote(source.quote)].join('\n'), 8);
  return `${name}-${digest}`;
}

/** Whether two facts are the same fact. */
export function sameIdentity(a: KnownFactIdentity, b: KnownFactIdentity): boolean {
  return (
    a.repositoryId === b.repositoryId &&
    a.functionalArea === b.functionalArea &&
    a.factKey === b.factKey
  );
}

// A sentence ends at `.`, `!` or `?` before a space, a line break or the end.
const SENTENCE_END = /[.!?](?=\s|$)/gu;
const ELLIPSIS = '…';

/**
 * The quote a refutation's evidence gives, fit to be a fact: the lines it read, a cut it was
 * bounded at taken back to the last whole sentence (a cut sentence is no longer the document's
 * words), trimmed. Null when nothing whole is left.
 */
export function quoteOfEvidence(read: string | undefined): string | null {
  if (read === undefined) return null;
  let text = read.trim();
  if (text.endsWith(ELLIPSIS)) {
    text = text.slice(0, -ELLIPSIS.length);
    const ends = [...text.matchAll(SENTENCE_END)];
    const last = ends.at(-1);
    text = last?.index === undefined ? '' : text.slice(0, last.index + 1);
  }
  text = text.trim();
  return text === '' ? null : text;
}

/**
 * The statement a fact is proposed with: its quote on one line, its heading lines dropped (a
 * heading names the section, which the source keeps).
 */
export function defaultStatementOf(quote: string, max: number): string {
  const headingLines = new Set(headings(quote).map((heading) => heading.line));
  const text = collapseWhitespace(
    splitLines(quote)
      .filter((_line, index) => !headingLines.has(index + 1))
      .join(' '),
  );
  const whole = text === '' ? collapseWhitespace(quote) : text;
  if (whole.length <= max) return whole;
  const ends = [...whole.slice(0, max).matchAll(SENTENCE_END)];
  const last = ends.at(-1);
  return last?.index === undefined ? `${whole.slice(0, max - 1)}…` : whole.slice(0, last.index + 1);
}

/** A fact as the wire carries it: its record with its document's path, without its version. */
export function wireOf(fact: KnownFactRecord): KnownFactWire {
  return {
    id: fact.id,
    repositoryId: fact.repositoryId,
    functionalArea: fact.functionalArea,
    factKey: fact.factKey,
    statement: fact.statement,
    source: fact.source,
    origin: fact.origin,
    status: fact.status,
    decidedBy: fact.decidedBy,
    decidedAt: fact.decidedAt,
    retirement: fact.retirement,
    handoff: fact.handoff,
    documentPath: factDocumentPath(fact.functionalArea),
    createdAt: fact.createdAt,
    updatedAt: fact.updatedAt,
  };
}
