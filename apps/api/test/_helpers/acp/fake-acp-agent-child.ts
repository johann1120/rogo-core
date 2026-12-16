// The child process of the process fake (`fake-acp-agent-process.ts`): the scripted fake agent
// served over this process's stdio, its sessions in the file-backed logs under the state
// directory the environment names. Started by `fakeAgentProcessProfile`; never imported.

import { appendFileSync } from 'node:fs';
import path from 'node:path';

import { createFakeAcpAgent, type FakeScript } from './FakeAcpAgent.js';
import { FAKE_PROCESS_ENV, FileSessionStore } from './fake-acp-agent-process.js';

const stateDir = process.env[FAKE_PROCESS_ENV.stateDir];
if (stateDir === undefined || stateDir === '') {
  process.stderr.write(`fake-acp-agent-child: ${FAKE_PROCESS_ENV.stateDir} is not set\n`);
  process.exit(2);
}
const script = JSON.parse(process.env[FAKE_PROCESS_ENV.script] ?? '[]') as FakeScript;

const ignoreTerm = process.env[FAKE_PROCESS_ENV.ignoreTerm] === '1';
if (ignoreTerm) {
  process.on('SIGTERM', () => {
    process.stderr.write('fake-acp-agent-child: SIGTERM ignored\n');
  });
  // Alive until a KILL, whatever else ends: a harness that will not stop.
  setInterval(() => {
    /* keeps the event loop alive */
  }, 1000);
}

// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
appendFileSync(path.join(stateDir, 'pids'), `${String(process.pid)}\n`);

const store = new FileSessionStore(stateDir);
const agent = createFakeAcpAgent(
  {
    script,
    onEvent: (sessionId, event) => {
      store.record(sessionId, event);
    },
  },
  store,
);
agent.serve(process.stdin, process.stdout);

// The client closing our stdin is the process ending, as for a real harness — unless it holds
// out against TERM, which only a KILL ends.
process.stdin.on('end', () => {
  if (!ignoreTerm) process.exit(0);
});
