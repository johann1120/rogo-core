// One real PONG turn of a headless dsh agent, through a recording proxy in
// front of its provider (implementation plan 5b.10, 6.3): what dsh sent, and
// the `run.yml` Rogo wrote for it.
//
// The runner is built here, on an in-memory registry holding the database's
// own rows with only the agent's provider pointed at the proxy — no provider
// row is changed or added. The proxy forwards each request to the provider's
// real URL and records its body; the launch profile is wrapped to keep the
// files it writes. Runs inside the LOCAL api container (`pnpm test:live`):
// dsh is spawned there, so the proxy on 127.0.0.1 is the one it reaches.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { parse } from 'yaml';

import { type PongTurn, type PongTurnSettings, runPongTurn } from '../../scripts/harness-turn.js';
import { AcpHeadlessRunner } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchFile,
  LaunchProfile,
} from '../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import type { SessionToolHttpHost } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createDshLaunchProfile } from '../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { env } from '../../src/env.js';
import { getLogger } from '../../src/logger.js';
import type { ModelRoute } from '../../src/models/core/domain/providers/route.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { FakeProviderRegistry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const PROXY_PREFIX = '/proxy';

export interface Recorded {
  readonly path: string;
  readonly body: Record<string, unknown> | null;
}

// Forwards every request under `/proxy` to `upstream`, streaming the answer
// back, and records the JSON body it was sent.
function recordingProxy(upstream: string, recorded: Recorded[]): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const rest = (req.url ?? '/').slice(PROXY_PREFIX.length);
        let body: Record<string, unknown> | null = null;
        try {
          body = raw === '' ? null : (JSON.parse(raw) as Record<string, unknown>);
        } catch {
          body = null;
        }
        recorded.push({ path: rest, body });
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (['host', 'content-length', 'connection'].includes(name)) continue;
          if (typeof value === 'string') headers.set(name, value);
        }
        try {
          const answer = await fetch(`${upstream}${rest}`, {
            method: req.method ?? 'GET',
            headers,
            ...(raw !== '' && { body: raw }),
          });
          res.writeHead(answer.status, {
            'content-type': answer.headers.get('content-type') ?? 'application/json',
          });
          if (answer.body === null) {
            res.end();
            return;
          }
          Readable.fromWeb(answer.body).pipe(res);
        } catch (error) {
          res.writeHead(502, { 'content-type': 'text/plain' });
          res.end(`proxy: ${errorMessage(error)}`);
        }
      })();
    });
  });
}

// The launch profile, keeping what it writes for each run.
function keepingFiles(profile: LaunchProfile, kept: LaunchFile[]): LaunchProfile {
  return {
    ...profile,
    files: (run) => {
      const files = profile.files(run);
      kept.push(...files);
      return files;
    },
  };
}

export interface PiAiBlock {
  readonly body?: Record<string, unknown>;
  readonly models: { readonly id: string; readonly contextWindow?: number }[];
}

function providerBlock(files: readonly LaunchFile[], providerId: string): PiAiBlock | undefined {
  const runYml = files.find((file) => file.path.endsWith('run.yml'));
  if (runYml === undefined) return undefined;
  const rows = parse(runYml.content) as {
    id: string;
    config?: { providers?: Record<string, PiAiBlock> };
  }[];
  return new Map(
    Object.entries(rows.find((row) => row.id === 'llm-pi-ai')?.config?.providers ?? {}),
  ).get(providerId);
}

export interface RecordedTurn extends PongTurn {
  // The route the agent's model takes in the database, before the proxy.
  readonly route: ModelRoute;
  readonly requests: readonly Recorded[];
  // The provider block of the `run.yml` Rogo wrote.
  readonly block: PiAiBlock | undefined;
}

export async function recordedTurn(
  host: SessionToolHttpHost,
  settings: Omit<PongTurnSettings, 'runner'>,
): Promise<RecordedTurn> {
  const route = await getProviderRegistry().route(settings.model);
  let upstream = route.baseURL;
  while (upstream.endsWith('/')) upstream = upstream.slice(0, -1);
  const requests: Recorded[] = [];
  const proxy = recordingProxy(upstream, requests);
  await new Promise<void>((resolve) => {
    proxy.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  try {
    const { port } = proxy.address() as AddressInfo;
    const proxyURL = `http://127.0.0.1:${String(port)}${PROXY_PREFIX}`;
    const rows = await getProviderRegistry().list();
    const registry = new FakeProviderRegistry({
      providers: rows.providers.map((p) =>
        p.id === route.providerId ? { ...p, baseURL: proxyURL } : p,
      ),
      entries: rows.entries,
    });
    const files: LaunchFile[] = [];
    const runner = new AcpHeadlessRunner(
      {
        profile: keepingFiles(createDshLaunchProfile({ dataDir: env.DATA_DIR }), files),
        routes: registry,
        host,
        dataDir: env.DATA_DIR,
      },
      getLogger(),
    );
    const turn = await runPongTurn({ ...settings, runner });
    return { ...turn, route, requests, block: providerBlock(files, route.providerId) };
  } finally {
    await new Promise<void>((resolve) => {
      proxy.close(() => {
        resolve();
      });
    });
  }
}
