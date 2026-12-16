import { type DeploymentQuery, deploymentQuerySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { getDeploymentInfo } from '../../core/deployment/DeploymentInfoService.js';
import { validate } from '../middleware/validate.js';

export const deploymentRouter: ExpressRouter = Router();

// Which instance this is and how its running build compares with the images rogo-admin has
// built (_plans/deploy-instances.md, 3.2-3.3). Read-only: nothing here deploys, rolls back or
// changes update policy.
//
// Behind `/api` auth like every platform route, and a person's only (the systems default deny
// stands). The answer is read from the snapshot file the admin wrote onto the box — this route
// never calls the admin, and its body names no path and no address. The web server passes its
// own DEPLOY_SHA as `webSha`, so a mixed api/web deployment is reported, not highlighted.
//
// Always 200, like `/api/system-status`: a missing or stale snapshot is an answer
// (`status: unavailable`), not a failure. Not a readiness check — the system's status never
// depends on it.
deploymentRouter.get('/', validate({ query: deploymentQuerySchema }), async (req, res) => {
  const query = req.query as unknown as DeploymentQuery;
  res.json({ data: await getDeploymentInfo().read(query) });
});
