import { randomUUID } from 'node:crypto';
import {
  type AccessApplication,
  type AccessPerson,
  AccessTokenError,
  type AccessTokens,
  accessIssuer,
  personOfAccessClaims,
} from '../AccessTokens.port.js';

export interface FakeAccessClaims {
  team: string;
  audience: string | string[];
  email?: string;
  sub?: string;
  commonName?: string;
  issuedAt?: Date;
  notBefore?: Date;
  expiresAt?: Date;
}

export class FakeAccessTokens implements AccessTokens {
  private keys = new Set<string>([randomUUID()]);
  private unavailable = false;
  now: () => Date = () => new Date();

  private claims(input: FakeAccessClaims): Record<string, unknown> {
    const issued = input.issuedAt ?? new Date(this.now().getTime() - 1000);
    const expires = input.expiresAt ?? new Date(issued.getTime() + 3_600_000);
    return {
      iss: accessIssuer(input.team),
      aud: input.audience,
      iat: Math.floor(issued.getTime() / 1000),
      nbf: Math.floor((input.notBefore ?? issued).getTime() / 1000),
      exp: Math.floor(expires.getTime() / 1000),
      sub: input.sub ?? (input.commonName === undefined ? randomUUID() : ''),
      ...(input.email !== undefined && { email: input.email }),
      ...(input.commonName !== undefined && { common_name: input.commonName }),
    };
  }

  sign(input: FakeAccessClaims, key?: string): string {
    const signer = key ?? [...this.keys].at(-1) ?? '';
    return `${signer}.${Buffer.from(JSON.stringify(this.claims(input))).toString('base64url')}`;
  }

  rotate(keepPrevious: boolean): void {
    this.keys = new Set([...(keepPrevious ? [...this.keys].slice(-1) : []), randomUUID()]);
  }

  failKeys(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  async verify(token: string, application: AccessApplication): Promise<AccessPerson> {
    if (this.unavailable) throw new AccessTokenError('KEYS_UNAVAILABLE', 'keys');
    const [key, body, ...rest] = token.split('.');
    if (!key || !body || rest.length > 0 || !this.keys.has(key))
      throw new AccessTokenError('INVALID_TOKEN', 'signature');
    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    } catch {
      throw new AccessTokenError('INVALID_TOKEN', 'malformed');
    }
    return personOfAccessClaims(claims, application, this.now());
  }
}
