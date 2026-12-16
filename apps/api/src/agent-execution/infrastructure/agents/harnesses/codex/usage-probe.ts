import { observeProcessStart } from '../../../../../platform/core/ports/RuntimeOperations.port.js';
// Codex's plan usage, asked of its app server (_plans/subscription-fallback/design.md,
// D7; spike 2026-10-03, Codex 0.159.3): `codex app-server` speaks newline-
// delimited JSON-RPC on stdio; after `initialize` (with `experimentalApi`) and
// `initialized`, `account/rateLimits/read` answers the plan's windows —
// `usedPercent` 0–100, `windowDurationMins`, `resetsAt` epoch seconds — its
// credits, and whether ordinary included usage is still allowed.
//
// The read may refresh the login's tokens, which Codex keeps no cross-process
// lock on: the caller holds a lease on the subscription while it runs (D8).
// Overage (Q12) is inferred — included usage refused while paid credits are on
// hand — and unverified against a live plan.

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

import type {
  UsageSnapshot,
  UsageWindow,
} from '../../../../../models/core/domain/subscriptions/subscription.js';
import type { ISubscriptionUsageProbe } from '../../../../../models/core/ports/SubscriptionUsageProbe.port.js';
import { lineSkipped } from '../state-read.js';

interface RateLimitWindow {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
}

interface RateLimitsResponse {
  ordinaryUsageAllowed?: unknown;
  rateLimits?: {
    primary?: RateLimitWindow | null;
    secondary?: RateLimitWindow | null;
    credits?: { hasCredits?: unknown; unlimited?: unknown } | null;
  } | null;
}

function windowName(minutes: number | null, fallback: string): string {
  if (minutes === 300) return 'five_hour';
  if (minutes === 10_080) return 'seven_day';
  return minutes === null ? fallback : `${String(minutes)}_minutes`;
}

function windowOf(raw: RateLimitWindow | null | undefined, fallback: string): UsageWindow | null {
  if (raw == null || typeof raw.usedPercent !== 'number') return null;
  const minutes = typeof raw.windowDurationMins === 'number' ? raw.windowDurationMins : null;
  return {
    name: windowName(minutes, fallback),
    usedPercent: raw.usedPercent,
    resetsAt: typeof raw.resetsAt === 'number' ? new Date(raw.resetsAt * 1000) : null,
  };
}

// `account/rateLimits/read`'s result as a snapshot.
export function usageOfRateLimits(result: unknown, observedAt: Date): UsageSnapshot {
  const response = (result ?? {}) as RateLimitsResponse;
  const limits = response.rateLimits;
  const windows = [
    windowOf(limits?.primary, 'primary'),
    windowOf(limits?.secondary, 'secondary'),
  ].filter((w): w is UsageWindow => w !== null);
  const credits = limits?.credits;
  const overage =
    response.ordinaryUsageAllowed === false &&
    credits?.hasCredits === true &&
    credits.unlimited !== true;
  return { windows, source: 'account/rateLimits/read', observedAt, overage };
}

export interface CodexUsageProbeOptions {
  // The pinned Codex CLI and the environment to run it in (`CODEX_HOME`
  // included), resolved per read so a missing install fails the read, not boot.
  readonly command: () => string;
  readonly env: () => NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly spawnFn?: (
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
  ) => ChildProcessWithoutNullStreams;
}

const DEFAULT_TIMEOUT_MS = 20_000;

export class CodexUsageProbe implements ISubscriptionUsageProbe {
  constructor(private readonly options: CodexUsageProbeOptions) {}

  async read(): Promise<UsageSnapshot> {
    const spawnFn =
      this.options.spawnFn ??
      ((command: string, args: string[], env: NodeJS.ProcessEnv) =>
        observeProcessStart('subscription.usage', () =>
          spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] }),
        ));
    const child = spawnFn(this.options.command(), ['app-server'], this.options.env());
    try {
      const rpc = jsonRpc(child, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      await rpc.request('initialize', {
        clientInfo: { name: 'rogo', title: 'Rogo', version: '1' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      rpc.notify('initialized');
      const result = await rpc.request('account/rateLimits/read');
      return usageOfRateLimits(result, new Date());
    } finally {
      child.stdin.end();
      child.kill();
    }
  }
}

// Newline-delimited JSON-RPC over a child's stdio, just enough for a probe.
function jsonRpc(child: ChildProcessWithoutNullStreams, timeoutMs: number) {
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let buffer = '';
  let next = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line === '') continue;
      let message: { id?: unknown; result?: unknown; error?: { message?: unknown } };
      try {
        message = JSON.parse(line) as typeof message;
      } catch (error: unknown) {
        lineSkipped('codex.usage_probe', line, error);
        continue;
      }
      if (typeof message.id !== 'number') continue;
      const waiter = pending.get(message.id);
      if (waiter === undefined) continue;
      pending.delete(message.id);
      if (message.error === undefined) waiter.resolve(message.result);
      else waiter.reject(new Error(`codex app-server: ${String(message.error.message)}`));
    }
  });
  child.once('exit', (code) => {
    for (const waiter of pending.values()) {
      waiter.reject(new Error(`codex app-server exited (${String(code)}) before answering`));
    }
    pending.clear();
  });
  return {
    notify(method: string): void {
      child.stdin.write(`${JSON.stringify({ method })}\n`);
    },
    request(method: string, params?: unknown): Promise<unknown> {
      next += 1;
      const id = next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new Error(`codex app-server did not answer ${method} within ${String(timeoutMs)} ms`),
          );
        }, timeoutMs);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        child.stdin.write(
          `${JSON.stringify({ id, method, ...(params !== undefined && { params }) })}\n`,
        );
      });
    },
  };
}
