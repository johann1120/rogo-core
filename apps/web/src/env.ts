// Server-only: `next build` fails any client module that imports this file.
// Its values come from the running process's env, which the browser does not
// have — a client module reading `env.apiUrl` gets the fallback, not the
// environment's value. Hand a value to the browser as a prop instead.
import 'server-only';

// Env vars consumed by the web app. The Auth0 SDK reads AUTH0_DOMAIN /
// AUTH0_CLIENT_ID / AUTH0_CLIENT_SECRET / AUTH0_SECRET / APP_BASE_URL directly
// from process.env at construction time, so we don't re-validate them here.

// `next build` replaces NODE_ENV with "production" wherever it can see the
// name — `process.env.NODE_ENV`, and through an alias of `process.env` too — so
// in a built image it can never say anything else, develop's included, which
// runs the production build with NODE_ENV=development. The name reaches
// `process.env` only as an argument here, which the bundler leaves to run time.
function runtimeEnv(name: 'NODE_ENV'): string | undefined {
  // eslint-disable-next-line security/detect-object-injection -- `name` is a closed literal union
  return process.env[name];
}

// The route's `webSha` shape (`deploymentQuerySchema`).
const WEB_SHA = /^[A-Za-z0-9._-]{1,64}$/;

function webBuildIdentity(value: string | undefined): string | undefined {
  const trimmed = blankAsUnset(value);
  if (trimmed === undefined) return undefined;
  return WEB_SHA.test(trimmed) ? trimmed : 'unknown';
}

function blankAsUnset(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

// The browser-facing URLs are read here, server-side, when a page renders, and
// reach the browser as props — never `NEXT_PUBLIC_*`, which `next build` would
// freeze into the image, so one web image could serve only one environment
// (_plans/image-oriented-deploy.md Phase 2). ESLint rejects a `NEXT_PUBLIC_`
// read anywhere under apps/web; this is the one reader.
export const env = {
  // The api origin as the BROWSER reaches it (server-side calls inside docker
  // use API_URL_INTERNAL instead — shared/lib/apiClient.ts).
  apiUrl: process.env['BROWSER_API_URL'] ?? 'http://localhost:4500',
  // Grafana base URL the Dashboard deep-links into (Explore for Loki logs by
  // correlationId), as the browser reaches it.
  grafanaUrl: process.env['BROWSER_GRAFANA_URL'] ?? 'http://localhost:3505',
  // DEV-ONLY: when 'true' (or '1'), the (authed) layout skips the Auth0
  // session check and apiFetch sends no bearer token. The API counterpart
  // must also have AUTH_BYPASS=true. Refused in production at the API.
  authBypass: process.env['AUTH_BYPASS'] === 'true' || process.env['AUTH_BYPASS'] === '1',
  // NODE_ENV as the running process has it — see `runtimeEnv` above.
  nodeEnv: runtimeEnv('NODE_ENV'),
  // This web server's own build identity (_plans/deploy-instances.md, 3.3): compose gives the
  // web container DEPLOY_SHA as it gives api and worker theirs (`dev` on a working tree). The
  // shell hands it to the browser, which passes it as `webSha` on its read of
  // `GET /api/deployment`, so an api and web on different builds are reported as mixed. A value
  // the route would refuse reads as `unknown` (reported, but not an image); unset, the web
  // reports nothing.
  deploySha: webBuildIdentity(process.env['DEPLOY_SHA']),
  // The instance's name as the deployer handed it over (develop and prod give the web
  // ROGO_INSTANCE_NAME as they give the api): shown beside the logo before the api answers. The
  // api's answer, which falls back to ROGO_STACK, replaces it. Blank reads as unset.
  instanceName: blankAsUnset(process.env['ROGO_INSTANCE_NAME']),
};
