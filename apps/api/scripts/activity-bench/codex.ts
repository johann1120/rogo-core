import { execFileSync } from 'node:child_process';
import { promises as disk } from 'node:fs';
import path from 'node:path';
import { harnessRoot } from '../../src/agent-execution/infrastructure/agents/harness-root.js';
import { AcpHeadlessRunner } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchProfile,
  LaunchRun,
} from '../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import type { SessionToolHttpHost } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createCodexLaunchProfile,
  lookOnlyHeld,
} from '../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { CodexSubscriptionLogin } from '../../src/agent-execution/infrastructure/agents/harnesses/codex/login.js';
import { getLogger } from '../../src/logger.js';
import { registerSubscriptionLogin } from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { registerRunTemps } from '../../src/shared/core/ports/RunTemps.port.js';
import { openRunTemp } from '../../src/shared/infrastructure/process/run-temp.js';
import { trialLogin } from './codex-auth.js';
import { literal, profile } from './confinement.js';

async function codexRuntime(fs: typeof disk = disk) {
  const modules = path.join(harnessRoot(), 'harness-runtimes/codex/node_modules');
  const acp = await fs.realpath(path.join(modules, '@agentclientprotocol/codex-acp/dist/index.js'));
  const pkg = await fs.realpath(path.join(modules, '@openai/codex'));
  const target = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const cli = await fs.realpath(
    path.resolve(
      pkg,
      `../codex-darwin-${process.arch}`,
      'vendor',
      `${target}-apple-darwin/bin/codex`,
    ),
  );
  if (![acp, cli].every((file) => file.startsWith(`${modules}/.pnpm/`)))
    throw new Error('Untrusted Codex runtime');
  return { acp, cli, node: await fs.realpath(process.execPath) };
}

export async function isolatedCodex(
  trialRoot: string,
  host: SessionToolHttpHost,
  token: string,
  port: number,
  fs: typeof disk = disk,
) {
  const dataDir = path.join(trialRoot, 'data');
  const home = path.join(dataDir, 'harness/codex');
  const { cli, node, acp } = await codexRuntime(fs);
  const scratch = [home, path.join(trialRoot, 'home'), path.join(trialRoot, 'tmp')];
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const auth = trialLogin(token);
  await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify(auth), {
    flag: 'wx',
    mode: 0o600,
  });
  registerRunTemps(openRunTemp);
  registerSubscriptionLogin('codex', new CodexSubscriptionLogin(home));
  const base = createCodexLaunchProfile({
    dataDir,
    codexPath: () => cli,
    modelCatalog: () =>
      execFileSync(
        '/usr/bin/sandbox-exec',
        ['-p', profile(cli, home, scratch, port), cli, 'debug', 'models'],
        {
          cwd: home,
          env: { CODEX_HOME: home, HOME: scratch[1], TMPDIR: scratch[2] },
          timeout: 10_000,
          maxBuffer: 16 * 1024 * 1024,
          encoding: 'utf8',
        },
      ),
  });
  function nativeSession(run: LaunchRun): LaunchRun {
    const native = { ...run, lookOnly: 'checked' as const };
    if (!lookOnlyHeld(native) || !run.cwd.startsWith(`${trialRoot}/`))
      throw new Error('Requires a private Codex session with native writes disabled');
    return native;
  }
  const confined: LaunchProfile = {
    ...base,
    command: () => '/usr/bin/sandbox-exec',
    args: (run) => {
      nativeSession(run);
      const [mount] = run.mcp;
      const url = run.mcp.length === 1 && mount !== undefined ? new URL(mount.url) : null;
      if (url?.hostname !== '127.0.0.1' || url.protocol !== 'http:' || !url.port)
        throw new Error('Expected isolated session tool host');
      const policy =
        profile(node, run.cwd, scratch, port) +
        `
(allow process-fork)
(allow file-read* (literal "/private/etc/ssl/cert.pem"))
(allow file-read* (subpath ${literal(path.dirname(path.dirname(acp)))}) (literal ${literal(cli)}) (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt"))
(allow file-map-executable (subpath "/opt/homebrew/Cellar") (literal ${literal(cli)}))
(allow process-exec (literal ${literal(cli)}))
(allow network-outbound (remote tcp "localhost:${url.port}"))`;
      return ['-p', policy, node, acp];
    },
    files: (run) => base.files(nativeSession(run)),
    configOptions: (run) => base.configOptions(nativeSession(run)),
    env: (run, parent) => ({
      ...base.env(nativeSession(run), parent),
      SSL_CERT_FILE: '/private/etc/ssl/cert.pem',
      CODEX_CA_CERTIFICATE: '/private/etc/ssl/cert.pem',
      OPENSSL_CONF: '/dev/null',
      HTTPS_PROXY: `http://127.0.0.1:${String(port)}`,
      NO_PROXY: '127.0.0.1,localhost',
    }),
  };
  const { codexConfigForHost } = await import('../../src/infrastructure/wiring.js');
  return new AcpHeadlessRunner(codexConfigForHost(confined, host), getLogger());
}
