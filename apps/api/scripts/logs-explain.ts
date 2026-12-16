// D2 — `pnpm logs explain <correlationId>`. Pulls one correlationId's
// interleaved logs from Loki and asks Claude for a plain digest: timeline →
// likely root cause → suspect handler → next step. Run from the host via
// scripts/logs.sh, NOT inside the API container — so it deliberately does NOT
// import ../src/env.js (that would fail boot validation off a full server env).
// It reads only the few vars it needs, directly.
//
// Claude runs on the operator's subscription (llm-provider-design D13), never an
// Anthropic API key. Explicit, no silent fallback (per the project's
// no-fallback rule): if CLAUDE_CODE_OAUTH_TOKEN is unset it prints the raw logs
// and errors loudly (exit 1) rather than silently degrading. The SDK is reached through
// `src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.ts` — the one file that names the
// package — so this script shares the adapters' types.
//
// Model: the Agent SDK resolves the 'haiku'/'sonnet'/'opus' aliases to the
// current Claude models via the Claude Code CLI, so the alias (default 'haiku',
// cheap + fast for a per-incident digest) stays correct without a pinned id.
// Override with LOGS_EXPLAIN_MODEL.

import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  buildSubprocessEnv,
  loadSdk,
  subagentCaps,
} from '../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';

const LOKI = process.env['LOKI_URL'] ?? 'http://localhost:3501';
const MODEL = process.env['LOGS_EXPLAIN_MODEL'] ?? 'haiku';

interface LokiStream {
  stream: Record<string, string>;
  values: [string, string][];
}
interface LokiResponse {
  data?: { result?: LokiStream[] };
}

// Milliseconds in one unit of a Loki duration suffix.
function unitMs(unit: string): number {
  if (unit === 's') return 1000;
  if (unit === 'm') return 60_000;
  if (unit === 'h') return 3_600_000;
  return 86_400_000; // 'd'
}

// Parse 30s / 15m / 1h / 24h / 2d into milliseconds.
function durationMs(raw: string): number {
  const m = /^(\d+)([smhd])$/.exec(raw);
  if (!m) throw new Error(`invalid --since=${raw} (use e.g. 30s, 15m, 1h, 24h)`);
  return Number(m[1]) * unitMs(m[2] ?? 'h');
}

// Ascending compare for nanosecond bigint timestamps.
function byTsAsc(a: { tsNs: bigint }, b: { tsNs: bigint }): number {
  if (a.tsNs < b.tsNs) return -1;
  if (a.tsNs > b.tsNs) return 1;
  return 0;
}

async function fetchLogs(correlationId: string, since: string): Promise<string> {
  const startNs = String((Date.now() - durationMs(since)) * 1_000_000);
  const query = `{stack="rogo",correlationId="${correlationId}"}`;
  const url = new URL(`${LOKI}/loki/api/v1/query_range`);
  url.searchParams.set('query', query);
  url.searchParams.set('start', startNs);
  url.searchParams.set('limit', '500');
  url.searchParams.set('direction', 'FORWARD');

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Loki query failed: ${String(res.status)} ${res.statusText}`);
  const body = (await res.json()) as LokiResponse;

  const rows: { tsNs: bigint; line: string }[] = [];
  for (const s of body.data?.result ?? []) {
    const svc = s.stream['service'] ?? s.stream['container'] ?? '?';
    const lvl = s.stream['level'] ?? '';
    for (const [tsNs, line] of s.values) {
      const iso = new Date(Number(BigInt(tsNs) / 1_000_000n)).toISOString().slice(11, 23);
      rows.push({ tsNs: BigInt(tsNs), line: `${iso} ${svc} [${lvl}] ${line.trimEnd()}` });
    }
  }
  rows.sort(byTsAsc);
  return rows.map((r) => r.line).join('\n');
}

const PROMPT_PREAMBLE = [
  'You are a debugging assistant for the Rogo platform (Express + Socket.IO + a',
  'Temporal workflow engine + Claude agents). Below are the interleaved server',
  'logs for ONE correlationId. Produce a tight digest, no preamble:',
  '1. One-line summary of what this trace did.',
  '2. Brief timeline of the key events.',
  '3. The likely root cause (or "no failure observed").',
  '4. The suspect file / handler, if identifiable.',
  '5. The single next diagnostic step.',
  '',
  'Logs:',
  '',
].join('\n');

async function explain(correlationId: string, since: string): Promise<void> {
  const logs = await fetchLogs(correlationId, since);
  if (logs.trim() === '') {
    console.log(`(no logs for correlationId ${correlationId} in the last ${since})`);
    return;
  }

  if (!process.env['CLAUDE_CODE_OAUTH_TOKEN']) {
    // No silent degradation: dump what we have and say plainly why there's no
    // digest, then fail.
    console.log(logs);
    console.error(
      '\nlogs explain: CLAUDE_CODE_OAUTH_TOKEN is not set — printed the raw logs above ' +
        'instead of an LLM digest. Set it (`claude setup-token`) to run the digest on the ' +
        'Claude subscription.',
    );
    process.exit(1);
  }

  const sdk = await loadSdk();

  const stream = sdk.query({
    prompt: PROMPT_PREAMBLE + logs,
    options: {
      model: MODEL,
      permissionMode: 'bypassPermissions',
      // No tools — this is pure summarization of the supplied text.
      disallowedTools: ['Bash', 'Edit', 'Write', 'Read', 'WebFetch', 'WebSearch'],
      // Only the subscription's token reaches the subprocess; every other
      // credential is stripped.
      env: buildSubprocessEnv(await subagentCaps()),
    },
  });

  let digest = '';
  for await (const message of stream) {
    if (message.type === 'assistant') {
      const text = (message.message?.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      if (text) digest = text;
    } else if (message.type === 'result' && message.result) {
      digest = message.result;
    }
  }

  console.log(`== explain ${correlationId} (last ${since}) ==\n`);
  console.log(digest || '(model returned no text)');
}

const correlationId = process.argv[2];
const since = process.argv[3] ?? '15m';
if (!correlationId) {
  console.error('usage: tsx scripts/logs-explain.ts <correlationId> [since]');
  process.exit(1);
}

try {
  await explain(correlationId, since);
} catch (error) {
  console.error(errorMessage(error));
  process.exit(1);
}
