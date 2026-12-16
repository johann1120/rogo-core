// What every harness subprocess inherits from the api's environment: enough to start and reach
// the network, no more (developer-loop-speed-and-judge-convergence 6.1). A harness builds its
// child's env from this and adds only its own keys and its one credential — never the api's own
// (`NODE_ENV`, `ROGO_*`, `DATA_DIR`, `NODE_OPTIONS`), which leak into whatever the agent runs
// and break the target repo's tests (F19), and never another vendor's credential.
//
// A key a harness genuinely needs beyond this goes in that harness's own env, with the reason.
export const INHERITED_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
] as const;

// The allowlisted keys the parent carries, values unchanged; a key it lacks is left out.
export function inheritedEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const from = new Map(Object.entries(parent));
  return Object.fromEntries(
    INHERITED_ENV.flatMap((name) => {
      const value = from.get(name);
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
}
