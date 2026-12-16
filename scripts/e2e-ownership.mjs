/* eslint-disable sonarjs/no-os-command-from-path, security/detect-object-injection -- fixed Docker CLI across host/worker PATH; fixed ownership label keys */
// Refuse a scoped stack operation when any same-project/name object is foreign.
// No mutations: the shell/lease adapter can act only after this proof succeeds.
import { execFileSync } from 'node:child_process';

const project = process.env.ROGO_E2E_PROJECT;
const managed = process.env.ROGO_E2E_MANAGED === '1';
if (!project || !/^[a-z0-9-]{1,40}$/.test(project)) throw new Error('Invalid scoped project');
const expected = {
  'com.docker.compose.project': project,
  ...(managed
    ? {
        'rogo.stack': process.env.ROGO_E2E_STACK,
        'rogo.repo-id': process.env.ROGO_E2E_REPOSITORY_ID,
        'rogo.cr-id': process.env.ROGO_E2E_CR_ID,
        'rogo.verify-run': process.env.ROGO_E2E_RUN_ID,
        'rogo.activity-record-id': process.env.ROGO_E2E_ACTIVITY_RECORD_ID,
        'rogo.verify-project': project,
      }
    : {}),
};
function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}
function lines(value) {
  return value.split('\n').filter(Boolean);
}
try {
  for (const kind of ['container', 'network', 'volume']) {
    const listing = kind === 'container' ? ['ps', '-aq'] : [kind, 'ls', '-q'];
    const ids = new Set([
      ...lines(docker([...listing, '--filter', `label=com.docker.compose.project=${project}`])),
      ...lines(
        docker([
          ...listing,
          '--filter',
          `name=^${kind === 'container' ? '/' : ''}${project}${kind === 'container' ? '-' : '_'}`,
        ]),
      ),
    ]);
    for (const id of ids) {
      const [object] = JSON.parse(docker([kind, 'inspect', id]));
      const labels = kind === 'container' ? object?.Config?.Labels : object?.Labels;
      if (Object.entries(expected).some(([key, value]) => !value || labels?.[key] !== value)) {
        throw new Error(`${kind} ${id} does not carry this run's ownership labels`);
      }
    }
  }
} catch (error) {
  console.error(`e2e-stack: ownership check refused: ${error.message}`);
  process.exitCode = 1;
}
