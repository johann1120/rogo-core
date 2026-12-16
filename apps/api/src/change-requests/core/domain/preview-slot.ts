// Where a CR's preview lives — pure, zero I/O, zero ports (preview-deploy
// plan, Phase 1). This is the whole of "multi-CR": one CR's preview never
// collides with another's on the same repo, because the port and the
// container name are both keyed off (repoSlug, crNumber) and nothing else —
// deterministic across redeploys of the same CR, no clock, no random.

import { slugify } from '../../../shared/core/domain/slug.js';

// One repo's previews live in ONE block of this many host ports, starting at
// its `PREVIEW_PORT_BASE`, and that block is what gets registered in the box's
// `$SOURCE_ROOT/ports.md` (`scripts/setup-repo/setup-repo` writes the row). It is small
// on purpose: a 1000-wide modulus made a repo's real span unwritable and put
// two other stacks' Postgres ports (5436, 5437) inside the rig's — and twenty
// simultaneously OPEN previews on one repo is far past anything real
// (`_plans/rogo-mvp-test-repo-design.md` D2).
export const PREVIEW_BLOCK_SIZE = 20;

export interface PreviewSlot {
  port: number;
  containerName: string;
}

export function derivePreviewSlot(
  repoSlug: string,
  crNumber: number,
  portBase: number,
): PreviewSlot {
  const slug = slugify(repoSlug);
  return {
    port: portBase + (crNumber % PREVIEW_BLOCK_SIZE),
    containerName: `rogo-preview-${slug}-${String(crNumber)}`,
  };
}
