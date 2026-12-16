// Chromium trusts localhost over HTTP, but not Docker's host alias. A managed worker
// reaches its leased stack through that alias; grant secure-context APIs to that one
// test origin only, after checking it against the run's selected project and port.
export function managedBrowserOptions(
  baseUrl: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (env['ROGO_E2E_MANAGED'] !== '1') return {};

  const runId = env['ROGO_E2E_RUN_ID'] ?? '';
  const port = env['ROGO_E2E_PORT_BASE'] ?? '';
  const host = env['ROGO_E2E_CLIENT_HOST'] ?? 'localhost';
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId) ||
    env['ROGO_E2E_PROJECT'] !== `rogo-v-${runId.replaceAll('-', '')}` ||
    !/^[1-9]\d{3,4}$/.test(port) ||
    Number(port) < 1024 ||
    Number(port) > 65_504 ||
    !['localhost', 'host.docker.internal'].includes(host) ||
    baseUrl !== `http://${host}:${port}`
  ) {
    throw new Error(
      'Managed browser origin must match the owned run, client host and leased web port',
    );
  }

  return host === 'host.docker.internal'
    ? {
        // The standalone headless shell ignores this flag; use full Chromium's headless mode.
        channel: 'chromium',
        launchOptions: { args: [`--unsafely-treat-insecure-origin-as-secure=${baseUrl}`] },
      }
    : {};
}
