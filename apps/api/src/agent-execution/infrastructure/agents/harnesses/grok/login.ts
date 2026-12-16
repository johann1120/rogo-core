// Whether Grok is logged in on this environment with a plan
// (_plans/subscription-fallback/design.md, D2, D12): `$GROK_HOME/auth.json`
// holds an `https://auth.x.ai::<id>` entry with its key (spike 2026-10-03).
// An `XAI_API_KEY` session writes no `auth.json`, so an API key never reads as
// a login; and an API key in the env does not override a plan login.
//
// Logging in: `GROK_HOME=$DATA_DIR/harness/grok grok login --device-auth`
// inside the environment's api container.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../../../logger.js';
import type { ISubscriptionLogin } from '../../../../../models/core/ports/SubscriptionLogin.port.js';
import { absentOrWarn } from '../state-read.js';

const PLAN_ISSUER = 'https://auth.x.ai::';

export function isGrokPlanLogin(auth: unknown): boolean {
  if (typeof auth !== 'object' || auth === null) return false;
  return Object.entries(auth).some(([issuer, entry]) => {
    if (!issuer.startsWith(PLAN_ISSUER) || typeof entry !== 'object' || entry === null) {
      return false;
    }
    const fields = entry as { key?: unknown; api_key?: unknown };
    return typeof fields.key === 'string' && fields.key !== '' && fields.api_key == null;
  });
}

export class GrokSubscriptionLogin implements ISubscriptionLogin {
  constructor(private readonly grokHome: string) {}

  async hasLogin(): Promise<boolean> {
    const file = path.join(this.grokHome, 'auth.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the harness's own state dir.
    const raw = await readFile(file, 'utf8').catch(
      absentOrWarn(null, { reader: 'grok.login', path: file }),
    );
    if (raw === null) return false;
    try {
      return isGrokPlanLogin(JSON.parse(raw));
    } catch (error: unknown) {
      // A corrupt auth.json is no login — said, so "no login" has a reason.
      getLogger().warn({ err: error, path: file }, 'subscription.login_unreadable');
      return false;
    }
  }
}
