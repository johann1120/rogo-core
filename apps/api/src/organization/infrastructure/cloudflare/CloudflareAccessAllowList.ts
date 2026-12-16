import {
  type AccessAllowList,
  AccessAllowListError,
} from '../../core/ports/AccessAllowList.port.js';
import type { AccessApplication } from '../../core/ports/AccessTokens.port.js';

export const SITE_PEOPLE_POLICY = 'Rogo site people';

export interface CloudflareAccessConfig {
  accountId: string;
  apiToken: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

interface Envelope<T> {
  success?: boolean;
  result?: T;
}
interface App {
  id: string;
  aud?: string;
}
interface Rule {
  email?: { email?: string };
}
interface Policy {
  id: string;
  name?: string;
  decision?: string;
  include?: Rule[];
}

export class CloudflareAccessAllowList implements AccessAllowList {
  private readonly send: typeof fetch;
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: CloudflareAccessConfig) {
    this.send = config.fetch ?? fetch;
    this.base = `${config.baseUrl ?? 'https://api.cloudflare.com/client/v4'}/accounts/${config.accountId}/access`;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let reply: Response;
    try {
      reply = await this.send(`${this.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.config.apiToken}`,
          'content-type': 'application/json',
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new AccessAllowListError('UNAVAILABLE', 'no_answer', { cause: error });
    }
    if (reply.status >= 500 || reply.status === 429)
      throw new AccessAllowListError('UNAVAILABLE', `status_${String(reply.status)}`);
    if (!reply.ok) throw new AccessAllowListError('REFUSED', `status_${String(reply.status)}`);
    let parsed: Envelope<T>;
    try {
      parsed = (await reply.json()) as Envelope<T>;
    } catch (error) {
      throw new AccessAllowListError('UNAVAILABLE', 'unreadable', { cause: error });
    }
    if (parsed.success !== true || parsed.result === undefined)
      throw new AccessAllowListError('REFUSED', 'unsuccessful');
    return parsed.result;
  }

  private async policy(
    application: AccessApplication,
  ): Promise<{ appId: string; policy: Policy | null }> {
    const apps = await this.call<App[]>('GET', '/apps');
    const app = apps.find((entry) => entry.aud === application.accessAudience);
    if (!app) throw new AccessAllowListError('REFUSED', 'unknown_application');
    const policies = await this.call<Policy[]>('GET', `/apps/${app.id}/policies`);
    return {
      appId: app.id,
      policy: policies.find((entry) => entry.name === SITE_PEOPLE_POLICY) ?? null,
    };
  }

  private emails(policy: Policy | null): string[] {
    return (policy?.include ?? []).flatMap((rule) =>
      typeof rule.email?.email === 'string' ? [rule.email.email.toLowerCase()] : [],
    );
  }

  private async write(appId: string, policy: Policy | null, emails: string[]): Promise<void> {
    const path = `/apps/${appId}/policies`;
    if (emails.length === 0) {
      if (policy) await this.call('DELETE', `${path}/${policy.id}`);
      return;
    }
    const body = {
      name: SITE_PEOPLE_POLICY,
      decision: 'allow',
      include: emails.map((email) => ({ email: { email } })),
    };
    await (policy ? this.call('PUT', `${path}/${policy.id}`, body) : this.call('POST', path, body));
  }

  async add(application: AccessApplication, email: string): Promise<void> {
    const wanted = email.trim().toLowerCase();
    const { appId, policy } = await this.policy(application);
    const held = this.emails(policy);
    if (held.includes(wanted)) return;
    await this.write(appId, policy, [...held, wanted]);
  }

  async remove(application: AccessApplication, email: string): Promise<void> {
    const wanted = email.trim().toLowerCase();
    const { appId, policy } = await this.policy(application);
    const held = this.emails(policy);
    if (!held.includes(wanted)) return;
    await this.write(
      appId,
      policy,
      held.filter((entry) => entry !== wanted),
    );
  }

  async has(application: AccessApplication, email: string): Promise<boolean> {
    const { policy } = await this.policy(application);
    return this.emails(policy).includes(email.trim().toLowerCase());
  }

  async revokeSessions(_application: AccessApplication, email: string): Promise<void> {
    await this.call('POST', '/organizations/revoke_user', { email: email.trim().toLowerCase() });
  }
}

export class UnconfiguredAccessAllowList implements AccessAllowList {
  private refuse(): Promise<never> {
    return Promise.reject(new AccessAllowListError('UNAVAILABLE', 'not_configured'));
  }
  add = () => this.refuse();
  remove = () => this.refuse();
  has = () => this.refuse();
  revokeSessions = () => this.refuse();
}
