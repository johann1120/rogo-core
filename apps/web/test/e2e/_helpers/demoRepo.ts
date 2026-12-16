// Spins up a local bare git repo inside the api container and registers it
// as a Repository under an existing seeded project. Returns the
// repositoryId and a cleanup hook the test must call in afterAll.
//
// Used by flow tests that need a working repo to run a CR through. Each
// test gets a uniquely-named repo so parallel runs (or accumulated runs)
// don't collide.

/* eslint-disable sonarjs/os-command -- test fixture: command is composed by the helper, not user input */

import { execSync } from 'node:child_process';

import { apiDelete, apiGet, apiPost } from './api';
import { API_CONTAINER } from './stack';

interface Project {
  id: string;
}

interface Repository {
  id: string;
  name: string;
  repoUrl: string;
}

export interface DemoRepo {
  id: string;
  name: string;
  repoUrl: string;
  cleanup: () => Promise<void>;
}

function dockerExec(cmd: string): void {
  execSync(`docker exec ${API_CONTAINER} sh -c ${JSON.stringify(cmd)}`, { stdio: 'pipe' });
}

// The api container's DATA_DIR — asked, never assumed (compose sets it from
// ROGO_DATA_DIR). The demo bare must live there, not in /tmp: it is cloned by
// `docker exec` in the api container but pushed to by the system agents in
// the WORKER container, and DATA_DIR is the one path both share
// (architecture-review Phase 4).
let dataDirCache: string | null = null;
function dataDir(): string {
  dataDirCache ??= execSync(`docker exec ${API_CONTAINER} printenv DATA_DIR`, {
    encoding: 'utf8',
  }).trim();
  return dataDirCache;
}

export interface DemoRepoOptions {
  // The project it is registered under; the first seeded one by default.
  projectId?: string;
  // Files committed beside the README (path → content), such as a code map's
  // `_rogo/policy.yaml` files.
  files?: Record<string, string>;
}

// A file written by the shell in the container: its folder made, its content
// passed through base64 so no quoting can bite.
function writeFileCmd(path: string, content: string): string {
  const encoded = Buffer.from(content, 'utf8').toString('base64');
  return `mkdir -p "$(dirname '${path}')" && echo '${encoded}' | base64 -d > '${path}'`;
}

export async function setupDemoRepo(
  prefix = 'flow',
  options: DemoRepoOptions = {},
): Promise<DemoRepo> {
  const ts = Date.now();
  const name = `${prefix}-repo-${String(ts)}`;
  const seedPath = `/tmp/${name}-seed`;
  const barePath = `${dataDir()}/fixtures/${name}.git`;
  const extra = Object.entries(options.files ?? {})
    .map(([path, content]) => `${writeFileCmd(path, content)} && `)
    .join('');

  dockerExec(
    `rm -rf ${seedPath} ${barePath} && \
     mkdir -p ${seedPath} $(dirname ${barePath}) && cd ${seedPath} && \
     git init -b develop -q && \
     git config user.email demo@local && git config user.name demo && \
     echo 'hello' > README.md && ${extra}git add . && git commit -m init -q && \
     git clone --bare ${seedPath} ${barePath} -q`,
  );

  // The project asked for, else the first seeded one.
  let projectId = options.projectId;
  if (projectId === undefined) {
    const projects = await apiGet<{ data: Project[] }>('/api/projects?limit=1');
    projectId = projects.data[0]?.id;
  }
  if (projectId === undefined) throw new Error('No seeded project — db:seed missing?');

  const created = await apiPost<{ data: Repository }>('/api/repositories', {
    projectId,
    name,
    repoUrl: barePath,
    defaultBranch: 'develop',
  });

  const id = created.data.id;
  const cleanup = async (): Promise<void> => {
    await apiDelete(`/api/repositories/${id}`);
    try {
      dockerExec(`rm -rf ${seedPath} ${barePath}`);
    } catch {
      // best-effort: container may already be gone in CI teardown
    }
  };

  return { id, name, repoUrl: barePath, cleanup };
}
