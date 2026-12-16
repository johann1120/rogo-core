// Claude Code is logged in when the environment carries the subscription's
// OAuth token (`claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN` in the
// environment's `.env`) — the one credential it runs on (llm-provider-design
// D13). Re-logging in is a new token and a container recreate.

import type { ISubscriptionLogin } from '../../../../../models/core/ports/SubscriptionLogin.port.js';

export class ClaudeSubscriptionLogin implements ISubscriptionLogin {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  hasLogin(): Promise<boolean> {
    const token = this.env['CLAUDE_CODE_OAUTH_TOKEN'];
    return Promise.resolve(token !== undefined && token !== '');
  }
}
