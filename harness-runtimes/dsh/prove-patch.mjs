// Proves the pi-ai patch (patches/, recorded in pnpm-workspace.yaml) is applied:
// a provider block's `body` reaches the request dsh sends. Run by install.sh.
//
// Two boots on one throwaway patch file. `--dump-config` must echo the body
// back, but it only composes YAML: it loads no plugin and echoes an unknown key
// just the same. The proof is the second boot: one headless turn against a
// recorder on 127.0.0.1, whose request must carry the body's fields with the
// model untouched. Without the patch dsh-llm-pi-ai accepts the block and drops
// the body, so the turn succeeds and only the request shows the difference.
// No network beyond loopback, no provider, a placeholder credential.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dsh = path.join(here, 'node_modules', '.bin', 'dsh');
const MODEL = 'patch-proof-model';
const BODY = { temperature: 1, top_p: 0.95, top_k: 20 };
const PATCH_FILE = 'patches/@deepseek-ai__dsh-llm-pi-ai@0.1.2-rc.1.patch';
// pnpm 11.3 does not re-apply a patch to a node_modules installed before it:
// `--frozen-lockfile` answers "Already up to date", and a forced re-resolve
// patches the package but drops its hoisted link, which dsh loads plugins by.
const REINSTALL =
  'reinstall from scratch here: `rm -rf node_modules && pnpm install --frozen-lockfile`';

function fail(message) {
  process.stderr.write(`harness-runtimes/dsh: ${message}\n`);
  process.exitCode = 1;
}

// The provider block Rogo writes, plus a reserved field the patch must drop.
function runYml(baseURL) {
  return `- id: llm-pi-ai
  config:
    providers:
      proof:
        api: openai-completions
        baseURL: ${baseURL}
        apiKeyEnv: PATCH_PROOF_KEY
        body: ${JSON.stringify({ ...BODY, model: 'body-must-not-set-this' })}
        models:
          - id: ${MODEL}
- id: agent-default-model
  config: { provider: proof, model: ${MODEL} }
- id: session-title-llm
  disabled: true
`;
}

// A minimal OpenAI chat-completions stream: one "PONG", then stop.
function answer(res) {
  const chunk = (delta, finish) =>
    `data: ${JSON.stringify({ id: 'proof', object: 'chat.completion.chunk', created: 0, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    `${chunk({ role: 'assistant', content: 'PONG' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
  );
}

const env = (home) => ({
  ...process.env,
  DSH_HOME: home,
  DSH_TELEMETRY_DISABLED: '1',
  PATCH_PROOF_KEY: 'placeholder',
  NO_PROXY: '127.0.0.1',
  no_proxy: '127.0.0.1',
});

function runTurn(patch, home) {
  return new Promise((resolve) => {
    const child = spawn(
      dsh,
      ['--profile', 'headless', '--patch', patch, 'Answer with the single word PONG.'],
      {
        env: env(home),
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (data) => (stderr += data));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? signal, stderr });
    });
  });
}

const tmp = mkdtempSync(path.join(tmpdir(), 'dsh-patch-proof-'));
const requests = [];
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (data) => (raw += data));
  req.on('end', () => {
    try {
      requests.push(JSON.parse(raw));
    } catch {
      requests.push(null);
    }
    answer(res);
  });
});

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const patch = path.join(tmp, 'run.yml');
  writeFileSync(patch, runYml(`http://127.0.0.1:${server.address().port}/v1`));

  const dump = spawnSync(dsh, ['--profile', 'acp', '--patch', patch, '--dump-config'], {
    env: env(here),
    encoding: 'utf8',
  });
  const row = /^- id: llm-pi-ai\n[\s\S]*?(?=^- id: |^# ==)/m.exec(dump.stdout ?? '')?.[0] ?? '';
  if (dump.status !== 0 || !/^ +body:\n(?: +.*\n)*? +top_k: 20\n/m.test(row)) {
    fail(
      `--dump-config does not echo the provider body back (exit ${dump.status}).\n${dump.stderr ?? ''}`,
    );
  } else {
    const turn = await runTurn(patch, path.join(tmp, 'home'));
    const sent = requests.at(-1);
    if (sent === undefined || sent === null) {
      fail(
        `the dry turn sent no request to the recorder (exit ${turn.code}); if dsh cannot find ` +
          `@deepseek-ai/dsh-llm-pi-ai, ${REINSTALL}.\n${turn.stderr.slice(-2000)}`,
      );
    } else if (Object.entries(BODY).some(([key, value]) => sent[key] !== value)) {
      fail(
        `the request does not carry the provider body (sent ${JSON.stringify(Object.fromEntries(Object.keys(BODY).map((key) => [key, sent[key] ?? null])))}): ` +
          `${PATCH_FILE} is not applied — ${REINSTALL}.`,
      );
    } else if (sent.model !== MODEL) {
      fail(`the provider body replaced the request's model (sent ${JSON.stringify(sent.model)}).`);
    } else {
      process.stdout.write(
        `harness-runtimes/dsh: pi-ai patch applied — the request carried ${JSON.stringify(BODY)}\n`,
      );
    }
  }
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
