'use client';

// `AreaTags` wired to one change request: it reads the classification off the
// CR row, reads the repository's functional areas from `GET /api/functional-areas`
// for the names and the editor, and saves a correction through
// `PATCH /change-requests/:id/areas`.
//
// The areas read is best-effort. Without it the chips still render — under
// their raw ids — and only the editor's picker is unavailable, which is the
// right failure: a CR's classification is worth showing even when the repo
// behind it cannot be reached right now.

import { useState } from 'react';
import { areasEditedBy, classifiedAreasOf } from '@/change-requests/lib/crAreas';
import { patchCrAreas } from '@/change-requests/lib/crClient';
import type { ChangeRequestRow } from '@/change-requests/lib/snapshotTypes';
import { type AreaAssignment, AreaTags } from '@/governance/components/areas/AreaTags';
import { useFunctionalAreas } from '@/governance/components/functional-areas/useFunctionalAreas';
import { Pill } from '@/shared/components/ui/pill';
import { areaStatusChip } from '@/shared/lib/status';

interface CrAreaTagsProps {
  readonly cr: Pick<ChangeRequestRow, 'id' | 'repositoryId' | 'metadata'>;
  readonly apiUrl: string;
  readonly accessToken: string;
  /** Omit to render read-only (no editor, no save). */
  readonly editable?: boolean;
  readonly onSaved?: () => void;
  readonly emptyLabel?: string;
  /** One chip per level-1 area (the CR header). */
  readonly rollUp?: boolean;
}

export function CrAreaTags({
  cr,
  apiUrl,
  accessToken,
  editable = false,
  onSaved,
  emptyLabel,
  rollUp = false,
}: CrAreaTagsProps) {
  const functionalAreas = useFunctionalAreas({ apiUrl, accessToken }, [cr.repositoryId]);
  // The saved areas, so the chips update the moment the PATCH returns rather
  // than waiting for the snapshot to come back round.
  const [saved, setSaved] = useState<readonly AreaAssignment[] | null>(null);

  const areas = saved ?? classifiedAreasOf(cr);
  // The functional area list marks what the code map does not have yet
  // (15-functional-domain-gates): what this change creates, and what it amends. Read off the
  // row, not the save: the editor sends ids and roles, and the list keeps their status.
  const created = classifiedAreasOf(cr).filter(
    (area) => area.status === 'new' || area.status === 'amend',
  );

  const tags = (
    <AreaTags
      areas={areas}
      repositoryId={cr.repositoryId}
      repositories={functionalAreas.repositories}
      unavailableText={
        functionalAreas.loading ? 'Reading the code map…' : 'The code map could not be read'
      }
      editedBy={areasEditedBy(cr)}
      rollUp={rollUp}
      {...(emptyLabel !== undefined && { emptyLabel })}
      {...(editable && {
        onSave: async (next: AreaAssignment[]) => {
          await patchCrAreas(apiUrl, accessToken, cr.id, next);
          setSaved(next);
          onSaved?.();
        },
      })}
    />
  );
  if (created.length === 0) return tags;
  return (
    <div className="flex flex-col gap-1">
      {tags}
      <div className="flex flex-wrap items-center gap-1.5" data-testid="area-status-marks">
        {created.map((area) => (
          <Pill
            key={area.area}
            className={areaStatusChip(area.status ?? 'existing')}
            title={area.reason}
          >
            {area.status === 'new' ? 'new' : 'amend'} · {area.area}
          </Pill>
        ))}
      </div>
    </div>
  );
}
