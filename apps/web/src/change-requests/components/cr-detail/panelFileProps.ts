// The shared shape every Phase 4/5 panel that lists files takes, beyond its
// own `record`: what `/changes` knows for this phase (merged in by
// `ActivityDetailPanel`, once, from `usePhaseChanges` — a panel never reads
// the snapshot itself for that), how to fetch a diff that wasn't already
// there, and the CR snapshot — optional here (most panels never touch it);
// `ActivityDetailPanel` always supplies a real one, so only a panel that
// renders a `RequirementChip` (the one place a requirement id becomes
// clickable UI; `@/lib/requirements` resolves it against the snapshot) needs
// to declare it as required on its own props. `crId`/`apiUrl`/`accessToken`
// are the same idea for `CitationChip` — the one place a `path:line`
// citation becomes clickable UI, fetching the real file via `GET
// /:id/file`.
//
// `stepDone` / `pastCycle` say which run the panel shows: whether the step is
// done by `deriveStepState` (with its open ticket), and whether the record is
// an earlier redo cycle picked for reading. A panel that renders a finished
// deliverable differently from a running one (the developer's files through
// `FilesChanged`) reads them; absent reads as not done, current cycle.

import type { ReactNode } from 'react';
import type { FileChangeFacts, FileDiffFacts } from '@/change-requests/lib/fileChanges';

import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import type { ReviewFlowContext } from './review/reviewFlowModel';

export interface PanelFileProps {
  readonly record: ActivityRecordRow | null;
  readonly changes?: ReadonlyMap<string, FileChangeFacts> | undefined;
  readonly loadDiff?: ((path: string) => Promise<FileDiffFacts>) | undefined;
  readonly snapshot?: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  readonly stepDone?: boolean | undefined;
  readonly pastCycle?: boolean | undefined;
  // What a panel shows right under its agent's note: a design panel's members and consolidator.
  readonly afterNote?: ReactNode;
  readonly reviewFlow?: ReviewFlowContext | undefined;
}
