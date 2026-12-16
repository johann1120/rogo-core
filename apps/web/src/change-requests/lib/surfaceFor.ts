// Which surface a CR's detail page IS right now (ux-one-surface.md): the
// design review while its L1 human ticket is open, the pipeline (rail/graph)
// otherwise. One derivation, shared by the server page (which picks the
// component) and the live hook (which asks for a server re-render only when
// this answer changes — every other change is a client-side refetch the
// mounted surface absorbs).
//
// The request intake is not one of them any more: a CR's intake runs before
// the CR exists, on its own screen (stage 2, chunks 4f and 4h).

import { findDesignReviewTicket } from '@/change-requests/components/design-review/designReviewTicket';

import type { CrSnapshot } from './snapshotTypes';

export type CrSurface = 'design-review' | 'pipeline';

export function surfaceFor(snapshot: CrSnapshot): CrSurface {
  if (findDesignReviewTicket(snapshot) !== null) return 'design-review';
  return 'pipeline';
}
