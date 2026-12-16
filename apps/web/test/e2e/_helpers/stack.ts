// Single source for the stack the web e2e suite drives. Defaults target the
// ISOLATED e2e stack (compose project rogo-e2e-<n>) so `pnpm check` never touches
// the dev stack or its database (where the manual rogo-mvp-test rig lives).
// Override via env to point at another stack (e.g. the dev stack) for ad-hoc runs.
// `scripts/e2e-stack.sh` exports shard <n>'s project, compose env file, URLs and containers;
// run outside it, the defaults are shard 1's.
export const E2E_PROJECT = process.env['ROGO_E2E_PROJECT'] ?? 'rogo-core-e2e-1';
// The compose call for this shard (a spec recreating the worker): its env file carries the
// shard's ports and data volume, which compose re-reads on every `up`.
export const E2E_COMPOSE = [
  `docker compose -p ${E2E_PROJECT}`,
  ...(process.env['ROGO_E2E_ENV_FILE']
    ? [`--env-file '${process.env['ROGO_E2E_ENV_FILE'].replaceAll("'", "'\"'\"'")}'`]
    : []),
  '-f docker-compose.yml -f docker-compose.e2e.yml',
  ...(process.env['ROGO_E2E_MANAGED'] === '1' ? ['-f docker-compose.verification.yml'] : []),
].join(' ');
export const API_CONTAINER = process.env['E2E_API_CONTAINER'] ?? `${E2E_PROJECT}-api-1`;
export const PG_CONTAINER = process.env['E2E_PG_CONTAINER'] ?? `${E2E_PROJECT}-postgres-1`;
export const API_URL = process.env['E2E_API_URL'] ?? 'http://localhost:19401';
export const BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://localhost:19400';
// C5 — the isolated e2e stack's Loki (host port 3511; the dev Loki is 3501).
export const LOKI_URL = process.env['E2E_LOKI_URL'] ?? 'http://localhost:3511';
