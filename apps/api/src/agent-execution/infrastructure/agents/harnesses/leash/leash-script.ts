// The leash (_plans/mvp-rework/01-session-resume.md, Decision 1, layer 2): a small supervisor
// process between a driver and its harness child, OUTSIDE the child's process group, that kills
// that group when the driver stops proving it holds the session's lease.
//
// It is a string of plain JavaScript run with `process.execPath -e`, so it runs the same under
// `tsx` in dev, compiled in prod and in the specs, with no file to resolve. Its arguments:
//
//   -- <ladderMs> <firstGrantMs> <command> <args…>
//
// What it does:
//   - spawns `<command>` DETACHED — its own process group, the harness its leader, the leash
//     outside it — with stdio 0-2 inherited, so the protocol stream goes straight to the driver
//   - keeps a deadline on its own monotonic clock: `firstGrantMs` from start, then each line
//     `<ms>` read on fd 3 is a grant — "you may run `ms` more"
//   - runs the kill ladder on the harness's GROUP (SIGTERM, SIGKILL `ladderMs` later) when the
//     deadline passes, when fd 3 closes or errors (the driver died), when it is sent SIGTERM,
//     SIGINT or SIGHUP (the driver asks) — it handles its own TERM by running that ladder, so it
//     is alive until the KILL is sent; a line `kill` on fd 3 sends the KILL at once
//   - when the harness leader exits, KILLs the group (a descendant left behind dies too) and
//     exits with the harness's code, or by its signal
//   - writes one `rogo-leash: <why>` line to stderr (the harness's stderr, drained by the
//     driver) for each thing it does
//
// No dependency, no harness named: it supervises whatever it is told to run.

export const LEASH_SCRIPT = String.raw`'use strict';
const { spawn } = require('node:child_process');
const net = require('node:net');

const [ladderArg, firstGrantArg, command, ...args] = process.argv.slice(1);
const ladderMs = Number(ladderArg);
const firstGrantMs = Number(firstGrantArg);
if (!Number.isFinite(ladderMs) || !Number.isFinite(firstGrantMs) || !command) {
  process.stderr.write('rogo-leash: usage: -- <ladderMs> <firstGrantMs> <command> [args...]\n');
  process.exit(2);
}

let child;
let deadlineTimer;
let killTimer;
// null: running; 'term': TERM sent, KILL pending; 'kill': KILL sent.
let ladder = null;

function say(line) {
  try { process.stderr.write('rogo-leash: ' + line + '\n'); } catch (_) { /* stderr gone */ }
}

function signalGroup(sig) {
  if (!child || child.pid === undefined) return;
  try { process.kill(-child.pid, sig); } catch (_) { /* the group is gone */ }
}

function killNow(why) {
  if (ladder === 'kill') return;
  ladder = 'kill';
  clearTimeout(killTimer);
  clearTimeout(deadlineTimer);
  say('kill (' + why + ')');
  signalGroup('SIGKILL');
}

function runLadder(why) {
  if (ladder !== null) return;
  ladder = 'term';
  clearTimeout(deadlineTimer);
  say('term (' + why + '), kill in ' + ladderMs + ' ms');
  signalGroup('SIGTERM');
  killTimer = setTimeout(() => killNow(why), ladderMs);
}

function grant(ms) {
  if (ladder !== null) return;
  clearTimeout(deadlineTimer);
  deadlineTimer = setTimeout(() => runLadder('deadline'), Math.max(0, ms));
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => runLadder(sig));
}

try {
  child = spawn(command, args, { detached: true, stdio: ['inherit', 'inherit', 'inherit'] });
} catch (error) {
  say('spawn failed: ' + (error && error.message));
  process.exit(127);
}
child.on('error', (error) => {
  say('spawn failed: ' + (error && error.message));
  process.exit(127);
});
grant(firstGrantMs);

child.on('exit', (code, signal) => {
  clearTimeout(deadlineTimer);
  clearTimeout(killTimer);
  // The leader is gone; whatever it left in its group goes with it.
  signalGroup('SIGKILL');
  if (signal) {
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.removeAllListeners(sig);
    try { process.kill(process.pid, signal); } catch (_) { /* fall through to exit */ }
    setTimeout(() => process.exit(129), 1000).unref();
    return;
  }
  process.exit(code === null ? 1 : code);
});

let control;
try {
  control = new net.Socket({ fd: 3, readable: true, writable: false });
} catch (error) {
  say('no grant channel on fd 3: ' + (error && error.message));
  runLadder('no_channel');
}
if (control) {
  let buffered = '';
  control.setEncoding('utf8');
  control.on('data', (chunk) => {
    buffered += chunk;
    let at;
    while ((at = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, at).trim();
      buffered = buffered.slice(at + 1);
      if (line === 'kill') killNow('driver');
      else if (line === 'term') runLadder('driver');
      else if (line !== '' && Number.isFinite(Number(line))) grant(Number(line));
    }
  });
  control.on('end', () => runLadder('driver_gone'));
  control.on('close', () => runLadder('driver_gone'));
  control.on('error', () => runLadder('driver_gone'));
}
`;
