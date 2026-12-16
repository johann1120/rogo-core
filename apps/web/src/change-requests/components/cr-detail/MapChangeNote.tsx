'use client';

// One line per area that `deriveMapChange` found: an area this CR's own
// design proposed (`mapProposal`) that also shows up in this commit's
// `unexpectedAreas`. Composed by `SummaryBody` above `ScopePanel` — the panel
// keeps its `not named` pill, this note explains it rather than leaving it to
// read as a violation. Evidence, not a warning: info tone, not destructive.

import type { MapChangeModel } from './mapChange';

export function MapChangeNote({ model }: { readonly model: MapChangeModel }) {
  if (model.areas.length === 0) return null;
  return (
    <div className="space-y-0.5" data-testid="map-change-note">
      {model.areas.map((area) => (
        <p key={area} className="text-xs text-info">
          Landed in <code className="font-mono">{area}</code>, the area this design proposed.
        </p>
      ))}
    </div>
  );
}
