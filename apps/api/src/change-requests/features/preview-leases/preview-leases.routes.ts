// The operator's release of a preview lease (_plans/rogo-preview-cap-and-build.md,
// 3.5). Mounted at `/api/preview-leases`. Clears a lease that is stuck — a
// preview the operator took down by hand, a path that crashed before it gave
// its lease back — without SQL, and wakes every CR waiting for one, the same
// `releasePreviewLease` every other release path calls. Operator-facing, like
// the subscriptions page's `DELETE …/leases`: nothing here checks the preview
// is gone; the operator says so.

import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId, type RecordedActor } from '../../../shared/core/domain/actor.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  getPreviewLeaseStore,
  type PreviewLease,
} from '../../core/ports/PreviewLeaseStore.port.js';
import { releasePreviewLease } from '../../core/preview-leases/release.js';

export const previewLeasesRouter: ExpressRouter = Router();

const leaseParamsSchema = z.object({ changeRequestId: z.uuid() });

previewLeasesRouter.delete(
  '/:changeRequestId',
  validate({ params: leaseParamsSchema }),
  async (req, res) => {
    const { changeRequestId } = req.params as { changeRequestId: string };
    res.json({ data: await releasePreviewLeaseOf(changeRequestId, actorOf(req)) });
  },
);

export interface PreviewLeaseRelease {
  released: boolean;
  state: PreviewLease['state'];
  // The waiting workflows woken.
  signalled: string[];
}

// The change request's preview lease as it stands, or null when it holds none — for the agent
// interface's preview-lease release, which fingerprints the lease it asks a person to release
// (_plans/change-request-agent-interface.md 4.9).
export async function previewLeaseOf(changeRequestId: string): Promise<PreviewLease | null> {
  const store = getPreviewLeaseStore();
  const lease = await store.find(changeRequestId);
  return lease;
}

// The release itself, for the route and the agent interface's preview-lease release
// (_plans/change-request-agent-interface.md 4.9). 404 (HttpError) when the change request holds
// no lease.
export async function releasePreviewLeaseOf(
  changeRequestId: string,
  by: RecordedActor,
): Promise<PreviewLeaseRelease> {
  const store = getPreviewLeaseStore();
  const lease = await store.find(changeRequestId);
  if (!lease) throw notFound('PreviewLease', changeRequestId);
  const log = getLogger();
  const result = await releasePreviewLease(
    {
      previewLeases: store,
      onSignalError: (workflowId, error) => {
        log.warn({ changeRequestId, workflowId, error }, 'preview_lease.signal_failed');
      },
    },
    changeRequestId,
  );
  log.info(
    { changeRequestId, state: lease.state, signalled: result.signalled, by: actorId(by) },
    'preview_lease.released_by_operator',
  );
  return { released: result.released, state: lease.state, signalled: result.signalled };
}
