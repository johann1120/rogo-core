import { createLocalJWKSet, errors, type JSONWebKeySet, type JWTPayload, jwtVerify } from 'jose';
import {
  type AccessApplication,
  type AccessPerson,
  AccessTokenError,
  type AccessTokens,
  accessIssuer,
  personOfAccessClaims,
} from '../../core/ports/AccessTokens.port.js';

export type AccessKeySource = (team: string) => Promise<JSONWebKeySet>;

export const fetchAccessKeys: AccessKeySource = async (team) => {
  const reply = await fetch(`${accessIssuer(team)}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!reply.ok) throw new Error(`Access keys answered ${String(reply.status)}`);
  return (await reply.json()) as JSONWebKeySet;
};

interface Held {
  keys: JSONWebKeySet;
  readAt: number;
}

export interface CloudflareAccessTokensOptions {
  keys?: AccessKeySource;
  now?: () => Date;
  keepMs?: number;
  refetchAfterMs?: number;
}

const FAR_FUTURE_TOLERANCE = Number.MAX_SAFE_INTEGER;

export class CloudflareAccessTokens implements AccessTokens {
  private readonly held = new Map<string, Held>();
  private readonly source: AccessKeySource;
  private readonly now: () => Date;
  private readonly keepMs: number;
  private readonly refetchAfterMs: number;

  constructor(options: CloudflareAccessTokensOptions = {}) {
    this.source = options.keys ?? fetchAccessKeys;
    this.now = options.now ?? (() => new Date());
    this.keepMs = options.keepMs ?? 3_600_000;
    this.refetchAfterMs = options.refetchAfterMs ?? 30_000;
  }

  private async keysOf(team: string, olderThanMs: number): Promise<Held> {
    const held = this.held.get(team);
    const at = this.now().getTime();
    if (held && at - held.readAt < olderThanMs) return held;
    try {
      const fresh = { keys: await this.source(team), readAt: at };
      this.held.set(team, fresh);
      return fresh;
    } catch (error) {
      if (held && at - held.readAt < this.keepMs) return held;
      throw new AccessTokenError('KEYS_UNAVAILABLE', error instanceof Error ? error.name : 'keys');
    }
  }

  private async signed(token: string, held: Held): Promise<JWTPayload> {
    const { payload } = await jwtVerify(token, createLocalJWKSet(held.keys), {
      algorithms: ['RS256'],
      clockTolerance: FAR_FUTURE_TOLERANCE,
    });
    return payload;
  }

  async verify(token: string, application: AccessApplication): Promise<AccessPerson> {
    let payload: JWTPayload;
    try {
      payload = await this.signed(token, await this.keysOf(application.accessTeam, this.keepMs));
    } catch (error) {
      if (error instanceof AccessTokenError) throw error;
      if (!(error instanceof errors.JWKSNoMatchingKey))
        throw new AccessTokenError('INVALID_TOKEN', 'signature');
      try {
        payload = await this.signed(
          token,
          await this.keysOf(application.accessTeam, this.refetchAfterMs),
        );
      } catch (error_) {
        if (error_ instanceof AccessTokenError) throw error_;
        throw new AccessTokenError('INVALID_TOKEN', 'signature');
      }
    }
    return personOfAccessClaims(payload, application, this.now());
  }
}
