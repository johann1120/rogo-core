// Obligation extractors (design-review-convergence Phase 7, 7.1) — document → obligations, one
// extractor per document `kind`. The map is a `Record<DocumentKind, …>`, so a new kind does not
// typecheck until it says what it obliges; a new `_rogo/` document adds obligations without
// changing the ledger or the rule.
//
//   rule          #1 = the `## Statement`
//   checklist     one per top-level item of `## Items`
//   standard      one per top-level item of `## Conventions`
//   architecture  one per top-level item of `## Constraints`
//   reference     none — it never binds
//
// A checklist, standard or architecture document whose section lists nothing is still binding:
// it owes `#1`, its binding statement (checklist: Items; standard: Summary + Conventions;
// architecture: Summary + Constraints, each read to the next `## `).
//
// Each obligation carries a `title`, the plain line it is listed by (obligation-readability 1.2):
// the document's frontmatter `title` for a rule and for an empty list's `#1`, else the item's
// `splitObligation` title. It stays out of the digest.
//
// Ids come from the document's own numbering. A bulleted list — or a numbered one with
// duplicate numbers, or numbered and bulleted items mixed — is numbered by position; the lint
// refuses the last two and asks for the first to be numbered (`documents:lint --fix`).
//
// A document marked `answeredInWork: true` (in-session-doer-validation Q1) marks every obligation
// it owes `answeredInWork`, except an item tagged `[in-code]` — one answered by existing code. The
// mark enters the item's digest only when set, so a document without it keeps its digests. Whether
// the doer is one that answers in its work (a designer, a planner) is decided where its documents
// are selected (`profileForActivity`): a doer it does not apply to is delivered the document
// without the field.
//
// An item tagged with a stage — `[architect]`, `[design]`, `[code]` (design-levels-adoption 3.4,
// `stage.ts`) — is on the list of that stage's steps only; untagged, it is on every stage's. The
// step's stage arrives the same way, stamped on each delivered document (`obligationStage`) where
// its slice is selected; a document without the stamp keeps every item. A list whose items are all
// another stage's owes nothing — not its `#1`. The tag enters the item's digest only when set, so
// an untagged item keeps its digest.

import type { CompiledDocument, DocumentKind, Obligation } from '@rogo/api-schemas';
import { splitObligation } from '@rogo/api-schemas';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { ListItem } from './items.js';
import { sectionItems, sectionText } from './items.js';
import { documentLevel, isObligationLevel, itemLevel } from './level.js';
import { type ObligationStage, onStage, stageTagOf } from './stage.js';

export type ObligationSource = Pick<
  CompiledDocument,
  | 'id'
  | 'title'
  | 'kind'
  | 'status'
  | 'severity'
  | 'modality'
  | 'evidence'
  | 'body'
  | 'answeredInWork'
  | 'sourceFile'
  | 'level'
> & {
  // The stage of the step this document was delivered to (`stage.ts`), stamped where its slice is
  // selected; absent: every item, whatever its stage tag.
  readonly obligationStage?: ObligationStage | undefined;
};

// The item tag that keeps one item of a work-answered document answered by existing code.
export const ANSWERED_IN_CODE_TAG = 'in-code';

export interface ObligationExtractor {
  // The `## ` section whose top-level list items are this kind's obligations; null when the
  // kind lists none (its obligation, if any, is a whole section).
  readonly listSection: string | null;
  extract(doc: ObligationSource): Obligation[];
}

/**
 * sha256(`${id}|${level}|${text}`), first 8 hex — with `|answeredInWork` appended for an
 * obligation answered in the work, and only then, and `|stage:<stage>` for an item tagged with a
 * stage, and only then.
 */
export function obligationDigest(
  id: string,
  level: string,
  text: string,
  answeredInWork = false,
  stage: ObligationStage | null = null,
): string {
  const mark = answeredInWork ? '|answeredInWork' : '';
  const staged = stage === null ? '' : `|stage:${stage}`;
  return shortDigest(`${id}|${level}|${text}${mark}${staged}`, 8);
}

// `title` is the line the obligation is listed by (obligation-readability 1.2), `documentTitle`
// its document's (2.5), `documentPath` its document's file (conversation-windows-and-detail-level
// 5.2); all three stay out of the digest, so stamping them moved no ledger.
function obligation(
  doc: ObligationSource,
  n: number,
  text: string,
  title: string,
  level: Obligation['level'],
  inWork: boolean,
  stage: ObligationStage | null = null,
): Obligation {
  const id = `${doc.id}#${String(n)}`;
  return {
    id,
    documentId: doc.id,
    n,
    text,
    title,
    documentTitle: doc.title,
    documentPath: doc.sourceFile,
    level,
    evidence: doc.evidence,
    ...(inWork && { answeredInWork: true as const }),
    // Saved beside the digest it is part of (B-24): a verifier compares saved values only.
    ...(stage !== null && { stage }),
    digest: obligationDigest(id, level, text, inWork, stage),
  };
}

// Whether the document's obligations are answered in the work (absent = no).
function inWork(doc: ObligationSource): boolean {
  return doc.answeredInWork === true;
}

// An item's level tag — the first of its tags that names a level; null when none does.
function levelTag(tags: readonly string[]): string | null {
  return tags.find((tag) => isObligationLevel(tag)) ?? null;
}

// A section's prose as one obligation's text: each paragraph's lines joined with a space,
// paragraphs separated by a blank line — rewrapping a paragraph does not change the digest.
export function paragraphText(text: string): string {
  return text
    .split(/\n[ \t]*\n/)
    .map((paragraph) =>
      paragraph
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .join(' '),
    )
    .filter((paragraph) => paragraph !== '')
    .join('\n\n');
}

/**
 * The number each item's obligation is identified by: the author's, when every item is numbered
 * and no number repeats; otherwise its position (1..k).
 */
export function itemNumbers(items: readonly ListItem[]): number[] {
  const numbers = items.map((item) => item.n);
  const authored = numbers.every((n): n is number => n !== null && n >= 1);
  if (authored && new Set(numbers).size === numbers.length) return numbers;
  return items.map((_item, index) => index + 1);
}

function listed(listSection: string, binding: (body: string) => string): ObligationExtractor {
  return {
    listSection,
    extract(doc) {
      const items = sectionItems(doc.body, listSection);
      if (items.length === 0) {
        const text = paragraphText(binding(doc.body));
        return text === ''
          ? []
          : [obligation(doc, 1, text, doc.title, documentLevel(doc), inWork(doc))];
      }
      // Numbered over every item, so an item's id is the same on every stage's list.
      const numbers = itemNumbers(items);
      return items
        .flatMap((item, index) =>
          onStage(item.tags, doc.obligationStage)
            ? [
                obligation(
                  doc,
                  numbers.at(index) ?? index + 1,
                  item.text,
                  splitObligation(item.text).title,
                  itemLevel(doc, levelTag(item.tags)),
                  inWork(doc) && !item.tags.includes(ANSWERED_IN_CODE_TAG),
                  stageTagOf(item.tags),
                ),
              ]
            : [],
        )
        .toSorted((a, b) => a.n - b.n);
    },
  };
}

function joined(...headings: string[]): (body: string) => string {
  return (body) =>
    headings
      .map((heading) => sectionText(body, heading))
      .filter((part) => part !== '')
      .join('\n\n');
}

export const OBLIGATION_EXTRACTORS: Record<DocumentKind, ObligationExtractor> = {
  rule: {
    listSection: null,
    extract(doc) {
      const text = paragraphText(sectionText(doc.body, 'Statement'));
      return text === ''
        ? []
        : [obligation(doc, 1, text, doc.title, documentLevel(doc), inWork(doc))];
    },
  },
  checklist: listed('Items', joined('Items')),
  standard: listed('Conventions', joined('Summary', 'Conventions')),
  architecture: listed('Constraints', joined('Summary', 'Constraints')),
  reference: { listSection: null, extract: () => [] },
};

/** A document's obligations, in n order. */
export function obligationsOf(doc: ObligationSource): Obligation[] {
  return OBLIGATION_EXTRACTORS[doc.kind].extract(doc);
}

/**
 * The stage tag of each listed item of a document (`stage.ts`), in list order — null for an
 * untagged item. Read through the same section and item parser the extractor uses, so what the
 * selector ranks a document by is what its list holds. [] for a kind that lists nothing (a rule, a
 * reference) and for an empty list (its `#1` binds every stage).
 */
export function listedItemStages(
  doc: Pick<ObligationSource, 'kind' | 'body'>,
): (ObligationStage | null)[] {
  const { listSection } = OBLIGATION_EXTRACTORS[doc.kind];
  if (listSection === null) return [];
  return sectionItems(doc.body, listSection).map((item) => stageTagOf(item.tags));
}
