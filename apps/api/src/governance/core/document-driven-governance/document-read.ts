// One control document read by a run (model-step-tools 5.2): its full text from the change
// request's pinned superset (`documents-profile.json`, resolved once at design triage), never from
// `_rogo/` as it is now — an edit to the catalog after pinning is not seen — and never only from the
// activity's own slice, which a cap or a path filter may have narrowed (`profileForActivity`).
//
// Every answer says whether the document is owed by this activity (it is on the run's own profile,
// the bytes its prompt rendered and its gate scores) or only available. Reading one never changes
// what is owed: nothing here writes, and the run's profile is read, not extended.

import type { DocumentProfile, DocumentProfileEntry } from './profile.js';

export interface RunDocuments {
  // The documents delivered to this run — what it owes. Null: the activity declares no documents.
  readonly owed: DocumentProfile | null;
  // The change request's pinned superset; null before design triage pins it.
  readonly pinned: () => Promise<DocumentProfile | null>;
}

export interface DocumentListing {
  readonly pinned: boolean;
  readonly documents: readonly {
    id: string;
    title: string;
    kind: string;
    severity: string;
    owed: boolean;
  }[];
}

export interface DocumentText {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly severity: string;
  readonly modality: string | null;
  readonly sourceFile: string;
  readonly owed: boolean;
  readonly says: string;
  // The binding text per kind (the statement the gate scores).
  readonly statement: string;
  readonly sections: readonly string[];
  readonly body: string;
}

export class DocumentReadRefused extends Error {
  override readonly name = 'DocumentReadRefused';
}

const OWED_SAYS =
  'Owed by this activity: it is on your delivered list, and your submission answers it.';
const AVAILABLE_SAYS =
  'Available only: this activity does not owe it, and reading it adds nothing to what you owe.';

// Every document the run can read, by id: the pinned superset, then the run's own entries (an owed
// entry carries its activity's stage, and a run before pinning reads its own profile alone).
async function readableOf(
  documents: RunDocuments,
): Promise<{ byId: Map<string, DocumentProfileEntry>; owed: Set<string>; pinned: boolean }> {
  const pinned = await documents.pinned();
  const byId = new Map<string, DocumentProfileEntry>();
  for (const entry of pinned?.entries ?? []) byId.set(entry.id, entry);
  const owed = new Set<string>();
  for (const entry of documents.owed?.entries ?? []) {
    byId.set(entry.id, entry);
    owed.add(entry.id);
  }
  return { byId, owed, pinned: pinned !== null };
}

/** Every document the run can read, each marked owed or only available. */
export async function listRunDocuments(documents: RunDocuments): Promise<DocumentListing> {
  const { byId, owed, pinned } = await readableOf(documents);
  return {
    pinned,
    documents: [...byId.values()].map((entry) => ({
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      severity: entry.severity,
      owed: owed.has(entry.id),
    })),
  };
}

/** One document's full text, from the pinned superset, saying whether this activity owes it. */
export async function readRunDocument(documents: RunDocuments, id: string): Promise<DocumentText> {
  const { byId, owed, pinned } = await readableOf(documents);
  const entry = byId.get(id);
  if (entry === undefined) {
    const known = [...byId.keys()];
    const none = pinned
      ? 'no documents are delivered to this run'
      : 'no documents are delivered to this run, and none are pinned yet';
    throw new DocumentReadRefused(
      known.length === 0
        ? `No document "${id}": ${none}.`
        : `No document "${id}" on this change request: one of ${known.join(', ')}.`,
    );
  }
  const isOwed = owed.has(id);
  return {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    severity: entry.severity,
    modality: entry.modality ?? null,
    sourceFile: entry.sourceFile,
    owed: isOwed,
    says: isOwed ? OWED_SAYS : AVAILABLE_SAYS,
    statement: entry.statement,
    sections: entry.bodySections.map((section) => section.heading),
    body: entry.body,
  };
}
