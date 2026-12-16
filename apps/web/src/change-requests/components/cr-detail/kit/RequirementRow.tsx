'use client';

// One requirement as a row: the id, the title and the type on one line, the
// body underneath when opened. Collapsed by default, so four requirements
// stay four lines — the title is the thing to scan, the body is the thing to
// check. The id is a `RequirementChip` (opens the dialog) when a snapshot is
// there to resolve it, and the chip's own inert mono text when there is not
// (the confirm screen inside a live session has no snapshot yet).

import type { AssessmentRequirement } from '@rogo/api-schemas';

import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';

import { RowDetails } from '../stepPanelKit';
import { RequirementBody, RequirementTypePill } from './RequirementBody';
import { RequirementChip } from './RequirementChip';

export function RequirementRow({
  requirement,
  snapshot,
}: {
  readonly requirement: AssessmentRequirement;
  readonly snapshot?: CrSnapshot | undefined;
}) {
  const summary = (
    <span
      className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
      data-testid="requirement-summary"
    >
      <RequirementChip id={requirement.id} snapshot={snapshot} />
      <span className="font-medium text-foreground">{requirement.title}</span>
      <RequirementTypePill requirement={requirement} />
    </span>
  );
  return (
    <RowDetails summary={summary}>
      <div className="mt-1 pl-6">
        <RequirementBody requirement={requirement} />
      </div>
    </RowDetails>
  );
}
