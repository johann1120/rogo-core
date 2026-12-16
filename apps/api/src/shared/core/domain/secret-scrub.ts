// The one string scrubber (_plans/run-logging/run-logging-and-error-handling.md, 0.9): a
// credential in a line of text — a vendor key, a JWT, a bearer token, a private key, a URL's
// user-info — is replaced before the text is logged or stored. Every scrub in the api goes
// through it: the agent trace (`agent-trace-redaction.ts` re-exports it), the git failure lines,
// failure evidence and the logger's `err` serializer. Portable: no Node import.

const REDACTED = '[REDACTED]';

// Values that look like a credential are scrubbed whatever key they sit under.
const SECRET_VALUE_RES: RegExp[] = [
  /ghp_[A-Za-z0-9]{20,}/g, // GitHub PAT
  // GitHub App installation, OAuth, user-to-server and refresh tokens
  // (run-analysis-service 2.4).
  /\bgh[soru]_[A-Za-z0-9]{20,}/g,
  /github_pat_\w{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g, // xAI key
  /\bsk-[\w-]{20,}/g, // OpenAI/Anthropic-style key
  /\bey[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, // JWT
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g,
];

// An opaque bearer credential in a header or a command line, whatever its
// vendor: the scheme stays, the token goes (run-analysis-service 2.4).
const BEARER_RE = /\b(Bearer[ \t])[\w.~+/=-]{16,}/gi;

// A credential in a URL (`https://x-access-token:…@github.com/…`): the user-info goes.
const URL_CREDENTIAL_RE = /:\/\/[^/@\s]{1,512}@/g;

export function scrubSecretsInString(s: string): string {
  let out = s;
  for (const re of SECRET_VALUE_RES) out = out.replace(re, REDACTED);
  return out.replaceAll(BEARER_RE, `$1${REDACTED}`);
}

// A URL's user-info only — what a git command line or remote carries. Kept apart from
// `scrubSecretsInString` so the agent trace's bytes stay as they were.
export function scrubUrlCredentials(s: string): string {
  return s.replaceAll(URL_CREDENTIAL_RE, '://***@');
}

// Both: what a log line's error text and failure evidence go through.
export function scrubSecrets(s: string): string {
  return scrubUrlCredentials(scrubSecretsInString(s));
}
