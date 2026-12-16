'use client';

// The requirements of an assessment as a list of `RequirementRow`s — the ONE
// way a requirements array is drawn: the intake card, the confirm screen and
// the review screen all render this, so a requirement reads the same on each.
// Renders nothing for an empty array (the schema requires one, but a caller
// with nothing to show should not get an empty `<ul>`).

import type { AssessmentRequirement } from '@rogo/api-schemas';

import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';

import { RequirementRow } from './RequirementRow';

export function RequirementsList({
  requirements,
  snapshot,
}: {
  readonly requirements: readonly AssessmentRequirement[];
  readonly snapshot?: CrSnapshot | undefined;
}) {
  if (requirements.length === 0) return null;
  return (
    <ul className="space-y-1.5" data-testid="requirements-list">
      {requirements.map((requirement) => (
        <li key={requirement.id}>
          <RequirementRow requirement={requirement} snapshot={snapshot} />
        </li>
      ))}
    </ul>
  );
}
