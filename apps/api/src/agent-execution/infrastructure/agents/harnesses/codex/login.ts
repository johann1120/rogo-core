// Whether Codex is logged in on this environment with a ChatGPT PLAN
// (_plans/subscription-fallback/design.md, D2, D12): `$CODEX_HOME/auth.json`
// says `auth_mode: "chatgpt"` and holds tokens. An API-key login — same file,
// `auth_mode: "apikey"` with `OPENAI_API_KEY` — is no login: a run on it would
// bill the API while the Subscriptions page shows the plan.
//
// Logging in: `CODEX_HOME=$DATA_DIR/harness/codex codex login --device-auth`
// inside the environment's api container (device-code login enabled in
// ChatGPT's security settings).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../../../logger.js';
import type { ISubscriptionLogin } from '../../../../../models/core/ports/SubscriptionLogin.port.js';
import { absentOrWarn } from '../state-read.js';

export function isPlanLogin(auth: unknown): boolean {
  if (typeof auth !== 'object' || auth === null) return false;
  const file = auth as Record<string, unknown>;
  const tokens = file['tokens'];
  const key = file['OPENAI_API_KEY'];
  return (
    file['auth_mode'] === 'chatgpt' &&
    typeof tokens === 'object' &&
    tokens !== null &&
    typeof (tokens as Record<string, unknown>)['refresh_token'] === 'string' &&
    (key === undefined || key === null || key === '')
  );
}

export class CodexSubscriptionLogin implements ISubscriptionLogin {
  constructor(private readonly codexHome: string) {}

  async hasLogin(): Promise<boolean> {
    const file = path.join(this.codexHome, 'auth.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the harness's own state dir.
    const raw = await readFile(file, 'utf8').catch(
      absentOrWarn(null, { reader: 'codex.login', path: file }),
    );
    if (raw === null) return false;
    try {
      return isPlanLogin(JSON.parse(raw));
    } catch (error: unknown) {
      // A corrupt auth.json is no login — said, so "no login" has a reason.
      getLogger().warn({ err: error, path: file }, 'subscription.login_unreadable');
      return false;
    }
  }
}
