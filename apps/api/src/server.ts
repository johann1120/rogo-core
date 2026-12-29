import cors from 'cors';
import express, { type Express, type RequestHandler, type Router } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { agentTraceRouter } from './agent-execution/features/agent-trace/agent-trace.routes.js';
import { githubWebhookHandler } from './change-requests/features/github/github-webhook.js';
import { env } from './env.js';
import { buildApiRouter, buildSiteRouter } from './features/index.js';
import { getLogger } from './logger.js';
import { healthHandler } from './platform/features/health/handler.js';
import { actorMiddleware } from './platform/features/middleware/actor.js';
import { authJwtMiddleware } from './platform/features/middleware/auth.js';
import { authBypassMiddleware } from './platform/features/middleware/authBypass.js';
import { correlationIdMiddleware } from './platform/features/middleware/correlationId.js';
import { errorMiddleware } from './platform/features/middleware/errors.js';
import { faultInjectionMiddleware } from './platform/features/middleware/faultInjection.js';
import { healthAuthMiddleware } from './platform/features/middleware/healthAuth.js';
import { guardPeople } from './platform/features/middleware/people.js';
import { guardPeopleRoutes } from './platform/features/middleware/people-routes.js';
import { requestLogSerializers } from './platform/features/middleware/request-log.js';
import { SITE_PREFIX } from './platform/features/middleware/route-access.js';
import { actorFrameMiddleware } from './platform/features/middleware/run-frame.js';
import {
  type CertificateOf,
  peerCertificate,
  siteCallerMiddleware,
} from './platform/features/middleware/site-caller.js';
import {
  siteErrorMiddleware,
  siteNotFound,
  siteRoute,
} from './platform/features/middleware/site-errors.js';
import { guardSystems } from './platform/features/middleware/systems.js';
import { otelHttpMiddleware } from './platform/infrastructure/otel/httpSpan.js';
import { currentRunIds } from './run-context.js';
import { benchAccess, benchRunsRouter } from './run-insights/features/bench/bench.routes.js';

export interface BuildExpressAppOptions {
  // Override the Auth0 JWT middleware. Defaults to the real one; tests
  // pass a header-reading stub so they don't need to mint real tokens.
  authMiddleware?: RequestHandler;
}

export function buildExpressApp(options: BuildExpressAppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');

  app.use(correlationIdMiddleware);

  // I1 — open the HTTP root span right after the correlationId frame exists, so
  // the span carries the correlationId join key and becomes the active context
  // every downstream span nests under. No-op when OTEL_ENABLED is off.
  app.use(otelHttpMiddleware);

  app.use(
    pinoHttp({
      logger: getLogger(),
      // The frame's ids only — never the canonical bag.
      customProps: () => currentRunIds(),
      serializers: requestLogSerializers,
      // Probes and socket.io's polling are not the run's story (run-logging 15.5).
      autoLogging: {
        ignore: (req) => {
          const path = req.url.split('?')[0] ?? '';
          return path === '/livez' || path === '/health' || path.startsWith('/socket.io');
        },
      },
      // A refused request is warn, ours failing is error (the logging contract's levels).
      customLogLevel: (_req, res, error) => {
        if (error !== undefined || res.statusCode >= 500) return 'error';
        return res.statusCode >= 400 ? 'warn' : 'info';
      },
    }),
  );

  app.use(helmet());
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));

  // GitHub webhook ingress: mounted BEFORE express.json (HMAC needs the raw
  // body) and BEFORE Auth0 (GitHub authenticates by signature, not a JWT).
  app.post('/api/github/webhook', express.raw({ type: '*/*', limit: '2mb' }), githubWebhookHandler);

  app.use(express.json({ limit: '1mb' }));

  // LIVENESS — shallow and unauthenticated by design. It answers exactly one
  // question: "is this process serving HTTP?" It touches NO dependency, so a
  // Postgres or Redis blip can never mark the API dead (the k8s liveness-vs-
  // readiness rule). This is what the container healthcheck probes, and it is
  // what catches the failure mode where the module graph fails to load and the
  // server never binds — the container stays "Up" while the app is dead.
  app.get('/livez', (_req, res) => {
    res.json({ ok: true, sha: env.DEPLOY_SHA });
  });

  // READINESS — deep (db + redis + temporal) and protected by a shared-secret
  // header; runs BEFORE Auth0 JWT so probes don't need a token.
  app.get('/health', healthAuthMiddleware, healthHandler);

  // G1/G7 — the per-turn agent-trace read surface. Gated by the healthAuth
  // machine secret (BEFORE Auth0 JWT, like /health) because it exposes captured
  // agent activity; reads are additionally tenant-gated + audited inside.
  app.use('/api/debug/agent-trace', healthAuthMiddleware, agentTraceRouter);

  // Everything below requires an Auth0 JWT — unless AUTH_BYPASS=true in dev.
  const defaultAuth = env.AUTH_BYPASS ? authBypassMiddleware : authJwtMiddleware;
  if (env.AUTH_BYPASS) {
    getLogger().warn('AUTH_BYPASS=true — Auth0 JWT verification is DISABLED');
  }
  // The bench run API (_plans/post-deploy-bench.md 3.2): its own token or a person through the api's
  // auth, checked by `benchAccess` — before the auth below, which would refuse the token as a JWT.
  // Not mounted on production: there it is a 404.
  if (env.NODE_ENV !== 'production') {
    app.use(
      '/api/dev/bench',
      benchAccess(options.authMiddleware ?? defaultAuth, env.ROGO_BENCH_TOKEN),
      benchRunsRouter,
    );
  }
  app.use(options.authMiddleware ?? defaultAuth);
  // Who is calling, read once from what auth verified: every route reads `req.actor`.
  app.use(actorMiddleware);
  // …and the caller joins the request's log frame (run-logging 0.3).
  app.use(actorFrameMiddleware);

  // C5 — chaos seam: honours `x-fault-inject` in dev only (refuses in prod).
  // A no-op without the header, so it sits harmlessly in the normal path.
  app.use(faultInjectionMiddleware);

  // Default deny for systems (stage 4, 11): every route refuses one unless it declares
  // `allowsSystems()`, which keeps a system to its own customer.
  app.use('/api', guardSystems(buildApiRouter(), guardPeople));

  app.use(errorMiddleware);

  return app;
}

export interface BuildSiteAppOptions {
  certificateOf?: CertificateOf;
  router?: Router;
}

export function buildSiteApp(options: BuildSiteAppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(correlationIdMiddleware);
  app.use(otelHttpMiddleware);
  app.use(
    pinoHttp({
      logger: getLogger(),
      customProps: () => currentRunIds(),
      serializers: {
        req: (req: { method?: string; url?: string }) => ({
          method: req.method,
          route: siteRoute(req.url ?? ''),
        }),
        res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
        err: (err: { name?: string }) => ({ name: err.name }),
      },
      customLogLevel: (_req, res, error) => {
        if (error !== undefined || res.statusCode >= 500) return 'error';
        return res.statusCode >= 400 ? 'warn' : 'info';
      },
    }),
  );
  app.use(helmet());
  const site = express.Router();
  site.use(express.json({ limit: '1mb' }));
  site.use(siteCallerMiddleware(options.certificateOf ?? peerCertificate));
  site.use(actorFrameMiddleware);
  site.use(guardPeopleRoutes(options.router ?? buildSiteRouter(), guardPeople));
  app.use((req, res, next) => {
    if (req.path === SITE_PREFIX || req.path.startsWith(`${SITE_PREFIX}/`)) site(req, res, next);
    else next();
  });
  app.use(siteNotFound);
  app.use(siteErrorMiddleware);
  return app;
}
