'use client';

// The contract's OWN rendered documents, shown before the verdict is asked for.
//
// Every structured activity already knows how to turn its payload into prose —
// that is what `contract.render()` is, and it is the exact text the finalizer
// commits. It just used to run too late: interactively, only once the owner
// RESOLVED the ticket. So the card asked "Mark done?" above the words "this
// step hasn't produced one", and the only way to read the thing was to approve
// it first.
//
// The submit seam now projects it the moment a submission is accepted
// (`core/structured-contract/build-config.ts`), and this renders it. One
// component, every contract — including the ones nobody has written a bespoke
// panel for. A bespoke panel, where it exists, is a better view of the same
// payload; it is not what makes the payload visible.
//
// Rule 3 (no markdown wall): a document is a `FileRow` that opens
// `DocumentDialog`, never rendered open on the card.

import { useState } from 'react';
import { levelRecordOf } from '../../lib/delivery';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { DocumentDialog } from './kit/DocumentDialog';
import { FileRow } from './kit/FileRow';
import { Fold } from './stepPanelKit';

export interface PreviewDoc {
  readonly path: string;
  readonly content: string;
}

// `deliverablePreview` is written by the submit projection. It is a preview in
// one sense only — nothing is in git yet. The bytes are final.
export function deliverablePreview(record: ActivityRecordRow | null): PreviewDoc[] {
  const raw = levelRecordOf(record)?.record['deliverablePreview'];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const doc = entry as Record<string, unknown>;
    const path = doc['path'];
    const content = doc['content'];
    return typeof path === 'string' && typeof content === 'string' ? [{ path, content }] : [];
  });
}

export function DeliverablePreview({ docs }: { readonly docs: readonly PreviewDoc[] }) {
  const [open, setOpen] = useState<PreviewDoc | null>(null);
  if (docs.length === 0) return null;
  return (
    <div data-testid="deliverable-preview">
      <Fold title={`What this step produced (${String(docs.length)})`}>
        {docs.map((doc) => (
          <FileRow
            key={doc.path}
            path={doc.path}
            onOpen={() => {
              setOpen(doc);
            }}
          />
        ))}
      </Fold>
      {open !== null && (
        <DocumentDialog
          open
          onClose={() => {
            setOpen(null);
          }}
          path={open.path}
          content={open.content}
        />
      )}
    </div>
  );
}
