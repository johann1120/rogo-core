import { observeProcessStart } from '../../../../../platform/core/ports/RuntimeOperations.port.js';
import { openRunTemp } from '../../../../../shared/infrastructure/process/run-temp.js';
// One ACP harness process, driven over stdio with `@agentclientprotocol/sdk`
// (design §5, plan B3 §2). Written once for every harness: the launch
// profile says what to spawn and how; this file speaks the protocol.
//
// The client side implements the two calls an agent makes back — `session/
// request_permission` and `session/update` — as callbacks the owner (an
// `AcpSession`, an `AcpHeadlessRunner`) supplies. Everything else is a
// request the owner makes here: initialize, new/resume, config options,
// prompt, cancel, close.

import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';
import type { Logger } from 'pino';

import { getLogger } from '../../../../../logger.js';
import { currentRunIds, type RunIds, withRunContext } from '../../../../../run-context.js';

import type { SessionLeash } from '../../../../core/ports/SessionLease.port.js';
import { spawnLeashed } from '../leash/leashed-spawn.js';
import { StderrTail } from '../stderr-tail.js';
import {
  type AcpProcess,
  type LaunchProfile,
  type LaunchRun,
  MAX_ENV_VALUE_BYTES,
  type McpMount,
  oversizedEnvEntries,
} from './launch-profile.js';
import { assertPromptInput, PromptInputTooLargeError } from './prompt-input.js';

/* eslint-disable sonarjs/deprecation, @typescript-eslint/no-deprecated -- `ClientSideConnection` is the SDK's class API; the builder API adds nothing this client needs. */

type Client = acp.Client;
export type PermissionRequest = Parameters<Client['requestPermission']>[0];
export type PermissionResponse = Awaited<ReturnType<Client['requestPermission']>>;
export type SessionNotification = Parameters<Client['sessionUpdate']>[0];
export type SessionUpdate = SessionNotification['update'];
export type PromptResponse = Awaited<ReturnType<acp.ClientSideConnection['prompt']>>;
export type StopReason = PromptResponse['stopReason'];

// What the owner reacts to.
export interface AcpClientCallbacks {
  onPermission: (request: PermissionRequest) => Promise<PermissionResponse>;
  onUpdate: (notification: SessionNotification) => void;
  // `stderrTail`: the last lines the process wrote to stderr, so the owner's exit line says why
  // it died (failure-logging-and-diagnosis 4.1).
  onExit: (code: number | null, signal: NodeJS.Signals | null, stderrTail: string) => void;
}

// The DD7 seam: a real child process by default, the fake's streams in tests.
export type AcpSpawn = (
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string | undefined> },
) => AcpProcess;

// A binary that cannot be spawned (ENOENT, EACCES) emits `error`, and may never emit `exit`:
// without a listener that error is thrown out of the event loop and kills the worker.
export const spawnAcpProcess: AcpSpawn = (command, args, options) => {
  const temp = openRunTemp(options.env['TMPDIR']);
  const child = observeProcessStart('harness.process', () =>
    spawnChild(command, args, {
      cwd: options.cwd,
      env: { ...options.env, TMPDIR: temp.dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    }),
  );
  child.on('error', (err) => {
    getLogger().error({ err, command, cwd: options.cwd }, 'harness.process.spawn_failed');
    void temp.release();
  });
  child.once('exit', () => {
    void temp.release();
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    kill: (signal) => child.kill(signal),
    once: (event, listener) => child.once(event, listener),
  };
};

// The spawner of a drive that holds a session lease (01-session-resume, Decision 1): the harness
// runs under a leash that kills its process group when the lease can no longer be proven. Each
// client of the drive (a failover's second process too) gets its own leash on the same lease.
export function leashedAcpSpawn(leash: SessionLeash): AcpSpawn {
  return (command, args, options) =>
    spawnLeashed(command, args, { cwd: options.cwd, env: options.env, leash });
}

// The MCP server the session mounts — the tool host's registration.
export interface AcpSessionOpen {
  readonly sessionId: string;
  readonly configOptionIds: string[];
}

export class AcpClient {
  private conn: acp.ClientSideConnection | undefined;
  private proc: AcpProcess | undefined;
  private tmpDir: string | undefined;
  // The run this process was started for: what the profile's per-session
  // `_meta` is made from.
  private launch: LaunchRun | undefined;
  private exited = false;
  // The frame the client was made in — the run's or the hosted session's — re-entered for every
  // line it writes and every callback a process event fires, so a line from a stderr chunk or an
  // exit carries the run's ids whatever context the event fires in (run-logging 3.2). Outside a
  // frame, the owner's correlation id alone.
  private readonly frame: RunIds;

  constructor(
    private readonly profile: LaunchProfile,
    private readonly logger: Logger,
    private readonly spawn: AcpSpawn = spawnAcpProcess,
    correlationId?: string,
  ) {
    const ids = currentRunIds();
    // One correlation for the client's life: a frame without one would mint a new id per line.
    this.frame = {
      ...ids,
      correlationId: ids.correlationId ?? correlationId ?? randomUUID(),
      harness: ids.harness ?? profile.id,
    };
  }

  private inFrame<T>(fn: () => T): T {
    return withRunContext(this.frame, fn);
  }

  // Spawn the harness for this run, connect, initialize. The profile's files
  // land in a temp directory removed on `dispose()`.
  async start(run: Omit<LaunchRun, 'tmpDir'>, callbacks: AcpClientCallbacks): Promise<void> {
    const tmpDir = await mkdtemp(path.join(tmpdir(), `rogo-${this.profile.id}-`));
    this.tmpDir = tmpDir;
    const launch: LaunchRun = { ...run, tmpDir };
    this.launch = launch;
    for (const file of this.profile.files(launch)) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- under the directory just created.
      await mkdir(path.dirname(file.path), { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- same directory.
      await writeFile(file.path, file.content, 'utf8');
    }
    const command = this.profile.command();
    const args = this.profile.args(launch);
    const env = this.profile.env(launch, process.env);
    const oversized = oversizedEnvEntries(env);
    if (oversized.length > 0) {
      const named = oversized
        .map((entry) => `${entry.name} (${String(entry.bytes)} bytes)`)
        .join(', ');
      throw new Error(
        `harness '${this.profile.id}' cannot start: ${named} over the ${String(MAX_ENV_VALUE_BYTES)}-byte ` +
          'limit on one environment variable',
      );
    }
    this.inFrame(() => {
      this.logger.info({ command, args, cwd: run.cwd }, 'acp.spawn');
    });
    const proc = this.spawn(command, args, { cwd: run.cwd, env });
    this.proc = proc;
    const tail = new StderrTail();
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      tail.write(chunk);
      this.inFrame(() => {
        for (const line of chunk.split('\n')) {
          if (line.trim().length > 0) this.logger.debug({ line }, 'acp.stderr');
        }
      });
    });
    proc.once('exit', (code, signal) => {
      this.exited = true;
      this.inFrame(() => {
        callbacks.onExit(code, signal, tail.text());
      });
    });
    const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout));
    const conn = new acp.ClientSideConnection(
      (): Client => ({
        requestPermission: (request) => callbacks.onPermission(request),
        sessionUpdate: (notification) => {
          callbacks.onUpdate(notification);
        },
      }),
      stream,
    );
    this.conn = conn;
    const init = await conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'rogo', version: '1' },
    });
    this.inFrame(() => {
      this.logger.debug({ capabilities: init.agentCapabilities }, 'acp.initialized');
    });
  }

  private connection(): acp.ClientSideConnection {
    if (this.conn === undefined) throw new Error('AcpClient: start() first');
    return this.conn;
  }

  // One entry per mounted server — the run's own tools, and a hosted session's Rogo toolsets
  // (_plans/mvp-rework/11-rogo-toolsets.md, R4); none for a harness that mounts Rogo's servers from
  // its own configuration.
  private mcpServers(mounts: readonly McpMount[]) {
    if (this.profile.mcpInConfig === true) return [];
    return mounts.map((mount) => ({
      type: 'http' as const,
      name: mount.name,
      url: mount.url,
      headers: [{ name: 'Authorization', value: `Bearer ${mount.token}` }],
    }));
  }

  // What the profile sends on `session/new` and on a resume beyond the wire's
  // own fields (Grok's tool allowlist), or nothing.
  private meta(): { _meta?: Record<string, unknown> } {
    const meta =
      this.launch === undefined ? null : (this.profile.sessionMeta?.(this.launch) ?? null);
    return meta === null ? {} : { _meta: meta };
  }

  async newSession(cwd: string, mounts: readonly McpMount[] = []): Promise<AcpSessionOpen> {
    const created = await this.connection().newSession({
      cwd,
      mcpServers: this.mcpServers(mounts),
      ...this.meta(),
    });
    return {
      sessionId: created.sessionId,
      configOptionIds: (created.configOptions ?? []).map((o) => o.id),
    };
  }

  // Only at the cwd the session was created in (DD10).
  async resumeSession(
    sessionId: string,
    cwd: string,
    mounts: readonly McpMount[] = [],
  ): Promise<AcpSessionOpen> {
    if (this.profile.resume === 'none') {
      throw new Error(`harness '${this.profile.id}' declares no way to resume a session`);
    }
    const conn = this.connection();
    const resumed =
      this.profile.resume === 'load'
        ? await conn.loadSession({
            sessionId,
            cwd,
            mcpServers: this.mcpServers(mounts),
            ...this.meta(),
          })
        : await conn.resumeSession({
            sessionId,
            cwd,
            mcpServers: this.mcpServers(mounts),
            ...this.meta(),
          });
    return {
      sessionId,
      configOptionIds: (resumed.configOptions ?? []).map((o) => o.id),
    };
  }

  // Each option the profile asks for, skipped with a log line when the agent
  // does not advertise it (B1 check 7: a route with no efforts has no
  // `reasoning_effort`).
  async applyConfigOptions(open: AcpSessionOpen, run: Omit<LaunchRun, 'tmpDir'>): Promise<void> {
    const advertised = new Set(open.configOptionIds);
    for (const option of this.profile.configOptions({ ...run, tmpDir: this.tmpDir ?? '' })) {
      if (!advertised.has(option.id)) {
        this.inFrame(() => {
          this.logger.info({ option: option.id }, 'acp.config_option.not_advertised');
        });
        continue;
      }
      await this.connection().setSessionConfigOption({
        sessionId: open.sessionId,
        configId: option.id,
        value: option.value,
      });
    }
  }

  prompt(sessionId: string, text: string): Promise<PromptResponse> {
    this.validatePromptInput(text, sessionId);
    return this.connection().prompt({ sessionId, prompt: [{ type: 'text', text }] });
  }

  // The same admission before process start where the final initial text is already known.
  // The final-send call above stays authoritative for every initial, resumed and later turn.
  validatePromptInput(text: string, sessionId?: string): void {
    try {
      assertPromptInput(this.profile, text);
    } catch (error) {
      if (!(error instanceof PromptInputTooLargeError)) throw error;
      this.inFrame(() => {
        getLogger().warn(
          {
            harness: error.harness,
            actualCharacters: error.actualCharacters,
            maxCharacters: error.maxCharacters,
            sessionId: sessionId ?? null,
          },
          'acp.prompt.input_refused',
        );
      });
      throw error;
    }
  }

  async cancel(sessionId: string): Promise<void> {
    if (this.conn === undefined || this.exited) return;
    await this.conn.cancel({ sessionId }).catch((error: unknown) => {
      // The agent is gone; the exit ladder is the real stop.
      this.inFrame(() => {
        this.logger.warn({ err: error, sessionId }, 'acp.cancel_failed');
      });
    });
  }

  // `session/close` where the profile declares it (dsh: quiescent cancel,
  // update drain, persistence flush — what `resume` reads back); then the
  // process. Safe to call twice.
  async close(sessionId: string | undefined): Promise<void> {
    if (this.conn !== undefined && !this.exited && sessionId !== undefined) {
      await (this.profile.close
        ? this.conn.closeSession({ sessionId }).catch((error: unknown) => {
            // A close that fails is still followed by the kill below.
            this.inFrame(() => {
              this.logger.warn({ err: error, sessionId }, 'acp.close_session_failed');
            });
          })
        : this.cancel(sessionId));
    }
    if (!this.exited) this.proc?.kill('SIGTERM');
    await this.dispose();
  }

  async dispose(): Promise<void> {
    const dir = this.tmpDir;
    this.tmpDir = undefined;
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
        // A temp directory that outlives the run is noise, never a failure.
        this.inFrame(() => {
          this.logger.debug({ err: error, dir }, 'acp.tmpdir_unremoved');
        });
      });
    }
  }
}
