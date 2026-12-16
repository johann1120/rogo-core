// DEV-ONLY cr:test seeds surface (_plans/cr-test-seeds.md). Mounted ONLY when
// NODE_ENV !== 'production' (features/index.ts) and double-guarded here.
//
// POST   /dev/seeds/capture         { changeRequestId, repo, scenario, step }
// POST   /dev/seeds/instantiate     { repo, scenario, step } → a new DRAFT CR
// POST   /dev/seeds/:crId/start     start the instantiated CR on the sliced
//                                   definition, prior results handed in
// GET    /dev/seeds                 every seed with its staleness class
// DELETE /dev/seeds/:repo/:scenario/:step

import { randomUUID } from 'node:crypto';

import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { env } from '../../../env.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { getEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import { getWorkflowEngine } from '../../../shared/core/ports/WorkflowEngine.port.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { hashDefinitions } from '../../core/domain/definition-snapshot.js';
import { freezeSettings } from '../../core/pipeline/freeze-settings.js';
import { withGateSettings } from '../../core/pipeline/gate-settings.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../core/ports/CrChangeNotifier.port.js';
import { getCrStateProjection } from '../../core/ports/CrStateProjection.port.js';
import { getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { getRecordPlacement } from '../../core/ports/RecordPlacement.port.js';
import { getScopeContextResolver } from '../../core/ports/ScopeContextResolver.port.js';
import {
  getSeedService,
  SeedExistsError,
  SeedNotCapturableError,
  SeedNotFoundError,
  SeedRejectedError,
  SeedStaleError,
} from '../../core/ports/SeedService.port.js';
import { getWorkflowDefinitionService } from '../../core/ports/WorkflowDefinitionService.port.js';
import { toHttpError } from '../errors.js';

const segment = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);

const captureBodySchema = z.object({
  changeRequestId: z.uuid(),
  repo: segment,
  scenario: segment,
  step: segment,
});

const instantiateBodySchema = z.object({ repo: segment, scenario: segment, step: segment });

const crIdParamSchema = z.object({ crId: z.uuid() });
// A seeded start may ask for a stop point (`design:bench`, design-levels-adoption 0.3): the run waits
// after that step's review gate, as a start the admission gave the stop does. Absent: no stop.
const startBodySchema = z
  .object({ stopAfter: z.literal('detailed_design').optional() })
  .default({});
const refParamSchema = z.object({ repo: segment, scenario: segment, step: segment });

function assertDev(route: string): void {
  if (env.NODE_ENV === 'production') throw notFound('Route', route);
}

function seedError(error: unknown): unknown {
  if (error instanceof SeedExistsError) {
    return new HttpError(
      409,
      'SEED_EXISTS',
      error.message,
      { ref: error.ref, dir: error.dir },
      { cause: error },
    );
  }
  if (error instanceof SeedNotFoundError) {
    return new HttpError(
      404,
      'SEED_NOT_FOUND',
      error.message,
      { ref: error.ref },
      { cause: error },
    );
  }
  if (error instanceof SeedStaleError) {
    return new HttpError(
      409,
      'SEED_STALE',
      error.message,
      {
        ref: error.ref,
        classification: error.classification,
      },
      { cause: error },
    );
  }
  if (error instanceof SeedRejectedError) {
    return new HttpError(
      422,
      'SEED_REJECTED',
      error.message,
      {
        ref: error.ref,
        checks: error.checks,
        judge: error.judge,
      },
      { cause: error },
    );
  }
  if (error instanceof SeedNotCapturableError) {
    return new HttpError(409, 'SEED_NOT_CAPTURABLE', error.message, undefined, { cause: error });
  }
  return toHttpError(error);
}

export const devSeedsRouter: ExpressRouter = Router();

devSeedsRouter.post('/capture', validate({ body: captureBodySchema }), async (req, res, next) => {
  try {
    assertDev('dev/seeds/capture');
    const body = req.body as z.infer<typeof captureBodySchema>;
    const result = await getSeedService().capture(body);
    res.status(201).json({ data: result });
  } catch (error) {
    next(seedError(error));
  }
});

devSeedsRouter.post(
  '/instantiate',
  validate({ body: instantiateBodySchema }),
  async (req, res, next) => {
    try {
      assertDev('dev/seeds/instantiate');
      const body = req.body as z.infer<typeof instantiateBodySchema>;
      const result = await getSeedService().instantiate(body);
      res.status(201).json({ data: result });
    } catch (error) {
      next(seedError(error));
    }
  },
);

// Mirrors POST /change-requests/:id/start (change-requests.routes.ts) with two
// differences: the frozen definition is the FULL table sliced to the steps
// after the seed's boundary, and the workflow input carries the seed's prior
// results. Same recordDefinition, same hash discipline, so redo compares, and
// the same settings freeze (freezeSettings).
// The same claim too (stage 4, 7a): `started_by` is set before anything starts,
// and given back if the workflow was never asked for. A seed restores a CR
// already past its start, so it carries nothing. A body `{ stopAfter }` claims that stop with the
// start and hands it to the workflow, so the run parks at it (the dev routes are exempt from the
// admission, which is what gives a stop otherwise).
devSeedsRouter.post(
  '/:crId/start',
  validate({ params: crIdParamSchema, body: startBodySchema }),
  async (req, res, next) => {
    try {
      assertDev('dev/seeds/start');
      const { crId } = req.params as { crId: string };
      const { stopAfter } = req.body as z.infer<typeof startBodySchema>;
      const cr = await getChangeRequestService().findById(crId);
      if (!cr) throw notFound('ChangeRequest', crId);
      // Claimed already (stage 4, 7a): its seeded progress may have moved its status on.
      if ((cr.startedBy ?? null) !== null)
        throw new HttpError(
          409,
          'ALREADY_STARTED',
          `CR-${String(cr.crNumber)} was started already`,
        );
      if (cr.status !== 'draft') {
        throw new HttpError(409, 'CR_NOT_STARTABLE', `CR-${String(cr.crNumber)} is ${cr.status}`);
      }
      if (cr.featureBranchName === null) {
        throw new HttpError(409, 'CR_NOT_STARTABLE', `CR-${String(cr.crNumber)} has no worktree`);
      }
      const seed = await getSeedService().seedInputFor(cr.id);
      if (seed === null) {
        throw new HttpError(
          409,
          'CR_NOT_SEEDED',
          `CR-${String(cr.crNumber)} was not instantiated from a seed — use POST /change-requests/:id/start`,
        );
      }

      const crs = getChangeRequestService();
      const by = actorId(actorOf(req));
      if (!(await crs.claimStart(cr.id, by, stopAfter ?? null))) {
        throw new HttpError(
          409,
          'ALREADY_STARTED',
          `CR-${String(cr.crNumber)} was started already`,
        );
      }
      let workflowAsked = false;
      try {
        const scopeContext = await getScopeContextResolver().resolve(cr.id);
        const definitions = getWorkflowDefinitionService();
        const settings = await freezeSettings(cr.id, cr.repositoryId);
        const full = withGateSettings(await definitions.resolveDefault('cr'), settings);
        const remaining = full.steps.filter(
          (step) => seed.steps[`cr/${step.id}`]?.status === 'pending',
        );
        if (remaining.length === 0) {
          throw new HttpError(409, 'SEED_BOUNDARY_AT_END', 'seed checkpoint leaves no step to run');
        }
        const snapshot = {
          cr: full,
          phase: withGateSettings(await definitions.resolveDefault('phase'), settings),
        };
        const definitionHash = hashDefinitions(snapshot);
        await getChangeRequestService().recordDefinition(cr.id, {
          ...snapshot,
          hash: definitionHash,
        });

        // The run the seeded progress carries on in (_plans/activity-data-model.md 3.1): the open
        // run the seed's instantiation copied (3.6), found as a first start's repeat finds its run;
        // run 1 when it copied none. Idempotent, so a retry of this start finds the same run.
        const run = await getRecordPlacement().openRun({
          changeRequestId: cr.id,
          cause: { kind: 'start' },
          startedBy: by,
        });

        const correlationId = randomUUID();
        workflowAsked = true;
        // The seeded progress goes to the CR store first, past the draft's sequence; the workflow
        // reads it there (one-cr-store 8.3) — its input carries ids only.
        const draft = await getCrStateReader().read(cr.id);
        const seeded = {
          ...seed,
          correlationId,
          definitionHash,
          seq: Math.max(seed.seq, (draft?.seq ?? 0) + 1),
        };
        const written = await getCrStateProjection().project(seeded, correlationId, 'seed start');
        if (written.outcome === 'stale')
          throw new HttpError(409, 'ALREADY_STARTED', `CR-${String(cr.crNumber)} moved on`);
        if (written.event !== undefined) await getEventPublisher().publish(written.event);
        const { workflowId } = await getWorkflowEngine().startCrWorkflow({
          changeRequestId: cr.id,
          run: run.number,
          correlationId,
          definition: full,
          phaseDefinition: snapshot.phase,
          definitionHash,
          scopeContext,
          generation: seeded.generation,
          continues: true,
          settings,
          ...(stopAfter !== undefined && { stopAfter }),
        });
        await getCrChangeNotifier().bump(cr.id, 'cr.started');
        res.status(202).json({
          workflowId,
          correlationId,
          fromStepIndex: remaining[0]?.stepIndex ?? null,
          stepCount: remaining.length,
          completedSteps: Object.values(seed.steps).filter((step) => step.status === 'success')
            .length,
        });
      } catch (error) {
        if (!workflowAsked) await crs.releaseStart(cr.id, by);
        throw error;
      }
    } catch (error) {
      next(seedError(error));
    }
  },
);

devSeedsRouter.get('/', async (_req, res, next) => {
  try {
    assertDev('dev/seeds');
    res.json({ data: await getSeedService().list() });
  } catch (error) {
    next(seedError(error));
  }
});

devSeedsRouter.delete(
  '/:repo/:scenario/:step',
  validate({ params: refParamSchema }),
  async (req, res, next) => {
    try {
      assertDev('dev/seeds/remove');
      const ref = req.params as z.infer<typeof refParamSchema>;
      const removed = await getSeedService().remove(ref);
      if (!removed)
        throw new HttpError(404, 'SEED_NOT_FOUND', `no seed ${ref.scenario}@${ref.step}`);
      res.json({ data: { removed: true, ref } });
    } catch (error) {
      next(seedError(error));
    }
  },
);
