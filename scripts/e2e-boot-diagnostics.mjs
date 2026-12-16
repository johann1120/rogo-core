/* eslint-disable security/detect-non-literal-fs-filename, security/detect-non-literal-regexp, sonarjs/no-os-command-from-path -- runner-owned env path; patterns escape every literal secret */
// Stream-redact complete checks values BEFORE retaining a bounded diagnostic tail.
// Neither a raw log file nor env values are ever printed or written here.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { parseEnv } from 'node:util';

// Fixed app services only. Never print env, arbitrary inspect JSON or probe
// output: these summaries cannot reveal credentials and identify which logs
// matter when another application's healthy HTTP traffic is noisy.
function appStates(project) {
  if (!/^[a-z0-9-]{1,40}$/.test(project ?? '')) throw new Error('Invalid diagnostic project');
  for (const service of ['api', 'worker', 'web']) {
    let status = 'unavailable';
    let health = 'unknown';
    let code = 'unknown';
    let oom = false;
    try {
      const state = JSON.parse(
        execFileSync(
          'docker',
          ['container', 'inspect', '--format', '{{json .State}}', `${project}-${service}-1`],
          { encoding: 'utf8', timeout: 10_000, stdio: 'pipe' },
        ),
      );
      if (
        ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead'].includes(
          state.Status,
        )
      )
        status = state.Status;
      if (['healthy', 'unhealthy', 'starting'].includes(state.Health?.Status))
        health = state.Health.Status;
      if (Number.isInteger(state.ExitCode)) code = String(state.ExitCode);
      oom = state.OOMKilled === true;
    } catch {
      /* An unavailable service must still get a bounded log attempt. */
    }
    console.log(
      `ROGO_E2E_APP_STATE service=${service} status=${status} health=${health} exit=${code} oom=${oom}`,
    );
  }
}
if (process.argv[2] === '--services') {
  appStates(process.argv[3]);
  process.exit(0);
}

const LIMIT = 16_384;
let values;
try {
  values = Object.values(parseEnv(readFileSync(process.argv[2], 'utf8')))
    .filter((value) => value !== undefined && value !== '')
    .flatMap((value) => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]);
} catch {
  // Fail closed when the redaction source cannot be read. The caller still
  // emits its failure marker, but never forwards unmasked diagnostics.
  console.error('API boot diagnostics unavailable: checks env could not be read for redaction');
  process.exit(1);
}
const secrets = [...new Set(values)].toSorted((a, b) => b.length - a.length);
const pattern =
  secrets.length > 0
    ? new RegExp(
        secrets.map((value) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)).join('|'),
        'g',
      )
    : null;
const guard = Math.max(256, ...secrets.map((value) => value.length));
const decoder = new StringDecoder('utf8');
let pending = '';
let tail = '';
function retain(value) {
  tail = (tail + value).slice(-LIMIT);
}
function consume(value, final = false) {
  pending += value;
  if (pattern !== null) pending = pending.replace(pattern, '[REDACTED]');
  if (final) {
    retain(pending);
    pending = '';
  } else if (pending.length > guard * 2) {
    retain(pending.slice(0, -guard));
    pending = pending.slice(-guard);
  }
}
for await (const chunk of process.stdin) consume(decoder.write(chunk));
consume(decoder.end(), true);
// The byte bound also holds for Unicode logs. Secret masking happened first.
process.stdout.write(`${Buffer.from(tail).subarray(-LIMIT).toString('utf8').trimEnd()}\n`);
