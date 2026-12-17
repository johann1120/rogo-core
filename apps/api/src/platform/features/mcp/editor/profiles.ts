// The environments the `rogo-mcp` bridge reaches (_plans/mvp-rework/14-skills-for-my-sessions.md,
// "Client side: `rogo-mcp`"): a checked-in, non-secret table selected by `--env`, so a harness
// config passes only `--env` and `--client` and a separate `login` process reads the same values.
// Ports and URLs are `_docs/environments.md`'s. Device authentication reads the editing checkout's
// `.env`, located from this module, so it works from any cwd; process environment overrides it.
//
//   auth `none`    a stack on `AUTH_BYPASS=true` (local, develop, e2e): no header, the api's
//                  bypass makes the caller `dev-bypass-user`.
//   auth `device`  Auth0's device flow (`rogo-mcp login`), the refresh token in the token store.
//
// `local-auth` is local on `AUTH_BYPASS=false` (`_docs/environments.md`, the switch for exactly
// this): the first real device-flow sign-in runs there before any `rogo-prod` use. Both use the
// configured Auth0 Native application, with Device Code, Refresh Token and rotation enabled.

import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import type { EditorClient } from '@rogo/api-schemas';

export const EDITOR_ENVS = ['local', 'local-auth', 'develop', 'prod', 'e2e'] as const;
export type EditorEnv = (typeof EDITOR_ENVS)[number];

export interface DeviceAuth {
  readonly mode: 'device';
  // The tenant's domain, as `https://<domain>` is its issuer.
  readonly domain: string;
  // The Native application's public client id.
  readonly clientId: string;
  readonly audience: string;
}

export interface EditorProfile {
  readonly env: EditorEnv;
  // Where `/api/agent-tools/mcp` is.
  readonly apiUrl: string;
  // Where a change request's page is, for the `open` line.
  readonly webUrl: string;
  readonly auth: { readonly mode: 'none' } | DeviceAuth;
}

export const EDITOR_PROFILES = {
  local: {
    env: 'local',
    apiUrl: 'http://localhost:19301',
    webUrl: 'http://localhost:19300',
    auth: { mode: 'none' },
  },
  'local-auth': {
    env: 'local-auth',
    apiUrl: 'http://localhost:19301',
    webUrl: 'http://localhost:19300',
    auth: { mode: 'device' },
  },
  develop: {
    env: 'develop',
    apiUrl: 'http://localhost:19321',
    webUrl: 'http://localhost:19320',
    auth: { mode: 'none' },
  },
  prod: {
    env: 'prod',
    apiUrl: 'https://mac03.tail1bf17.ts.net:4444',
    webUrl: 'https://mac03.tail1bf17.ts.net:4444',
    auth: { mode: 'device' },
  },
  // The isolated e2e stack (`docker-compose.e2e.yml`): what the bridge's own e2e spec reads.
  e2e: {
    env: 'e2e',
    apiUrl: 'http://localhost:19401',
    webUrl: 'http://localhost:19400',
    auth: { mode: 'none' },
  },
} as const;

export interface EditorConfigSource {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readEnvFile?: (file: URL) => string;
}

// Parse data only: never load other `.env` keys into process.env or execute shell content.
function deviceAuth(source: EditorConfigSource): DeviceAuth {
  let file: Record<string, string | undefined>;
  const location = new URL('../../../../../../../.env', import.meta.url);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed checkout file relative to this module, never caller input.
    file = parseEnv((source.readEnvFile ?? ((url) => readFileSync(url, 'utf8')))(location));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('Cannot read the editing checkout’s .env for editor authentication.');
    }
    file = {};
  }
  const env = new Map(Object.entries(source.env ?? process.env));
  const values = new Map(Object.entries(file));
  const value = (key: string): string => (env.get(key) ?? values.get(key) ?? '').trim();
  const issuer = (
    env.get('AUTH0_ISSUER') ??
    env.get('AUTH0_DOMAIN') ??
    values.get('AUTH0_ISSUER') ??
    values.get('AUTH0_DOMAIN') ??
    ''
  ).trim();
  const audience = value('AUTH0_AUDIENCE');
  const clientId = value('ROGO_MCP_AUTH0_CLIENT_ID');
  const missing = [
    ...(issuer === '' ? ['AUTH0_ISSUER (or AUTH0_DOMAIN)'] : []),
    ...(audience === '' ? ['AUTH0_AUDIENCE'] : []),
    ...(clientId === '' ? ['ROGO_MCP_AUTH0_CLIENT_ID'] : []),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Configure ${missing.join(', ')} in the editing checkout’s .env or process environment before using device authentication.`,
    );
  }
  let url: URL;
  try {
    url = new URL(issuer.startsWith('http') ? issuer : `https://${issuer}`);
  } catch {
    throw new Error('Configure AUTH0_ISSUER (or AUTH0_DOMAIN) as a valid Auth0 issuer.');
  }
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error('Configure AUTH0_ISSUER (or AUTH0_DOMAIN) as an HTTPS Auth0 issuer origin.');
  }
  return { mode: 'device', domain: url.origin, clientId, audience };
}

export function editorProfile(env: EditorEnv, source: EditorConfigSource = {}): EditorProfile {
  const profile = Object.values(EDITOR_PROFILES).find((candidate) => candidate.env === env);
  if (profile === undefined) throw new Error(`No editor profile for ${env}.`);
  return {
    ...profile,
    auth: profile.auth.mode === 'none' ? { mode: 'none' } : deviceAuth(source),
  };
}

export function isEditorEnv(value: string): value is EditorEnv {
  return (EDITOR_ENVS as readonly string[]).includes(value);
}

// The line a person reads when they must sign in again.
export function loginLine(env: EditorEnv, client: EditorClient): string {
  return `I need you to: \`rogo-mcp login --env ${env} --client ${client}\``;
}
