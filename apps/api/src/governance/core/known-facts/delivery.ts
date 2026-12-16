// Accepted facts delivered the way control documents are (verified-review-cycle 10.2): one
// `reference` document per functional area (`_rogo/facts/<area>.md`, `document.ts`), bound to its
// area, selected for an activity by the same rule as every document (`functionalAreas` meets the
// change request's areas) — whether or not the file has landed yet. Until it does the store's facts
// ARE the document; after, the store's facts replace the file's copy, which the store answers for.
//
// And as data for the deterministic `doc_fact` check (`ClaimInputs.knownFacts`): each fact's key,
// statement, quote and source, by its document's path.

import type { CompiledDocument, DocumentIndex } from '@rogo/api-schemas';

import type { KnownFactText } from '../../../shared/core/domain/citation/index.js';
import { compileDocumentIndexFromFiles } from '../document-driven-governance/compile.js';

import { type FactEntry, parseFactDocument, renderFactDocument } from './document.js';
import { factDocumentPath, isFactDocumentPath, type KnownFactRecord } from './fact.js';

function entryOf(fact: KnownFactRecord): FactEntry {
  return { key: fact.factKey, statement: fact.statement, source: fact.source };
}

function byArea(facts: readonly KnownFactRecord[]): Map<string, KnownFactRecord[]> {
  const out = new Map<string, KnownFactRecord[]>();
  for (const fact of facts)
    out.set(fact.functionalArea, [...(out.get(fact.functionalArea) ?? []), fact]);
  return out;
}

/**
 * The facts' documents, compiled as the catalog compiles a file: one per area of `facts`, with the
 * facts a landed file holds that the store does not answer for (`owned`: written by hand) kept.
 */
export async function factDocumentsOf(
  facts: readonly KnownFactRecord[],
  landed: ReadonlyMap<string, string> = new Map(),
  owned: ReadonlySet<string> = new Set(),
): Promise<CompiledDocument[]> {
  const texts = new Map<string, string>();
  for (const [area, ofArea] of byArea(facts)) {
    const path = factDocumentPath(area);
    const keys = new Set(ofArea.map((fact) => fact.factKey));
    const handWritten = parseFactDocument(landed.get(path) ?? '').filter(
      (entry) => !keys.has(entry.key) && !owned.has(entry.key),
    );
    texts.set(
      path,
      renderFactDocument(area, [...handWritten, ...ofArea.map((fact) => entryOf(fact))]),
    );
  }
  if (texts.size === 0) return [];
  const index = await compileDocumentIndexFromFiles([...texts.keys()], (path) =>
    Promise.resolve(texts.get(path) ?? null),
  );
  return index.documents;
}

/**
 * The catalog with the facts' documents in it: each replaces the landed file of its path, and a
 * landed facts file the store has no delivered fact for keeps only the facts the store does not
 * answer for (`owned`) — a fact the store retired or flagged is not delivered from the file.
 */
export async function withFactDocuments(
  index: DocumentIndex,
  facts: readonly KnownFactRecord[],
  owned: ReadonlySet<string>,
): Promise<DocumentIndex> {
  const landedFiles = index.documents.filter((doc) => isFactDocumentPath(doc.sourceFile));
  if (facts.length === 0 && landedFiles.length === 0) return index;
  const landed = new Map(landedFiles.map((doc) => [doc.sourceFile, doc.body]));
  const ours = await factDocumentsOf(facts, landed, owned);
  const replaced = new Set(ours.map((doc) => doc.sourceFile));
  const kept = await Promise.all(
    landedFiles
      .filter((doc) => !replaced.has(doc.sourceFile))
      .map((doc) => handWrittenOnly(doc, owned)),
  );
  return {
    ...index,
    documents: [
      ...index.documents.filter((doc) => !isFactDocumentPath(doc.sourceFile)),
      ...kept.filter((doc): doc is CompiledDocument => doc !== null),
      ...ours,
    ],
  };
}

// A landed facts file with the store's facts taken out: null when none is left.
async function handWrittenOnly(
  doc: CompiledDocument,
  owned: ReadonlySet<string>,
): Promise<CompiledDocument | null> {
  const entries = parseFactDocument(doc.body);
  const left = entries.filter((entry) => !owned.has(entry.key));
  if (left.length === entries.length) return doc;
  if (left.length === 0) return null;
  const area = doc.functionalAreas[0];
  if (area === undefined) return null;
  const text = renderFactDocument(area, left);
  const index = await compileDocumentIndexFromFiles([doc.sourceFile], () => Promise.resolve(text));
  return index.documents[0] ?? null;
}

/** The facts as the `doc_fact` check reads them: by their document's path. */
export function knownFactTextsOf(
  facts: readonly KnownFactRecord[],
): Map<string, readonly KnownFactText[]> {
  const out = new Map<string, KnownFactText[]>();
  for (const fact of facts) {
    const path = factDocumentPath(fact.functionalArea);
    out.set(path, [
      ...(out.get(path) ?? []),
      {
        key: fact.factKey,
        statement: fact.statement,
        quote: fact.source.quote,
        source: {
          path: fact.source.path,
          ...(fact.source.line !== undefined && { line: fact.source.line }),
        },
      },
    ]);
  }
  return out;
}
