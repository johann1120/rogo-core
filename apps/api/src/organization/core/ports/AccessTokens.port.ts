export interface AccessApplication {
  accessTeam: string;
  accessAudience: string;
}

export interface AccessPerson {
  email: string;
}

export interface AccessTokens {
  verify(token: string, application: AccessApplication): Promise<AccessPerson>;
}

export class AccessTokenError extends Error {
  constructor(
    readonly code: 'INVALID_TOKEN' | 'KEYS_UNAVAILABLE',
    readonly reason: string,
  ) {
    super(code);
  }
}

export function accessIssuer(team: string): string {
  return `https://${team}.cloudflareaccess.com`;
}

export const ACCESS_CLOCK_TOLERANCE_SECONDS = 5;

function seconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const refuse = (reason: string) => new AccessTokenError('INVALID_TOKEN', reason);

export function personOfAccessClaims(
  claims: Readonly<Record<string, unknown>>,
  application: AccessApplication,
  now: Date,
): AccessPerson {
  if (claims['iss'] !== accessIssuer(application.accessTeam)) throw refuse('issuer');
  const audience = claims['aud'];
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.includes(application.accessAudience)) throw refuse('audience');
  const at = now.getTime() / 1000;
  const expires = seconds(claims['exp']);
  const issued = seconds(claims['iat']);
  const notBefore = claims['nbf'] === undefined ? issued : seconds(claims['nbf']);
  if (expires === null || issued === null || notBefore === null) throw refuse('window');
  if (at >= expires + ACCESS_CLOCK_TOLERANCE_SECONDS) throw refuse('expired');
  if (at < notBefore - ACCESS_CLOCK_TOLERANCE_SECONDS) throw refuse('not_yet_valid');
  if (at < issued - ACCESS_CLOCK_TOLERANCE_SECONDS) throw refuse('not_yet_valid');
  const email = claims['email'];
  const subject = claims['sub'];
  if (
    claims['common_name'] !== undefined ||
    typeof subject !== 'string' ||
    subject === '' ||
    typeof email !== 'string' ||
    !email.includes('@')
  )
    throw refuse('service_token');
  return { email: email.trim().toLowerCase() };
}
