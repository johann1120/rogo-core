// `sample-repo`, the local `file://` fixture, for the dev test tools that run
// against the LOCAL stack (`pnpm test:live`, `pnpm assess:*`). Local and
// develop govern the manual rig alone, so the seed does not register the
// fixture there (only the e2e stack does, ROGO_SEED_SAMPLE_REPO): a tool that
// needs it builds and registers it here, and takes it away again with
// `remove` — the row, the tree above it that is left empty, the fixture and
// Rogo's clone and worktrees of it.
//
//   tsx scripts/sample-repo.ts ensure | remove     (inside the api container)
//
// Registration goes through `register-repo.ts`, the script `setup-repo` runs,
// under the same tree and clone path the seed would give it.

import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const API_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const SAMPLE_REPO = 'sample-repo';
const FIXTURE_PATH = `${process.env['DATA_DIR'] ?? '/data/rogo'}/fixtures/sample-repo.git`;
const SOURCE_ROOT = process.env['SOURCE_ROOT'] ?? '/data/rogo/source';
const TREE_ARGS = [
  '--client',
  'Test Client',
  '--customer',
  'Test Customer',
  '--product',
  'Test Product',
  '--project',
  'Test Project',
  '--repo',
  SAMPLE_REPO,
  '--clone-path',
  'test-customer/test-product/_repos/sample-repo',
];

export interface ListedRepository {
  id: string;
  name: string;
  repoUrl: string;
}

async function registerRepo(...args: string[]): Promise<void> {
  await execFileAsync('pnpm', ['exec', 'tsx', 'scripts/register-repo.ts', ...args], {
    cwd: API_ROOT,
  });
}

// The fixture's repository id, registering it first when the stack has none.
// `owned` says this call made it, so the caller takes it away again.
export async function ensureSampleRepository(
  list: () => Promise<ListedRepository[]>,
): Promise<{ id: string; owned: boolean }> {
  const before = await list();
  const existing = before.find((r) => r.name === SAMPLE_REPO);
  if (existing !== undefined) {
    // A real GitHub repository is the manual rig's, and these tools never
    // point at it.
    if (!existing.repoUrl.startsWith('file://')) {
      throw new Error(`${SAMPLE_REPO} is not the local file:// fixture: ${existing.repoUrl}`);
    }
    return { id: existing.id, owned: false };
  }
  await execFileAsync('bash', ['scripts/make-fixture-repo.sh'], { cwd: API_ROOT });
  await registerRepo('register', ...TREE_ARGS, '--url', `file://${FIXTURE_PATH}`);
  const after = await list();
  const made = after.find((r) => r.name === SAMPLE_REPO);
  if (made === undefined) throw new Error(`${SAMPLE_REPO} was registered but is not listed`);
  return { id: made.id, owned: true };
}

// Change requests on it go with the row (`--force`).
export async function removeSampleRepository(): Promise<void> {
  await registerRepo('remove', ...TREE_ARGS, '--force');
  await rm(FIXTURE_PATH, { recursive: true, force: true });
  await rm(path.join(SOURCE_ROOT, 'test-customer', 'test-product'), {
    recursive: true,
    force: true,
  });
  // The customer folder sits in SOURCE_ROOT, which the container user may not
  // be allowed to write: an empty folder left behind is harmless.
  try {
    await rm(path.join(SOURCE_ROOT, 'test-customer'), { recursive: true, force: true });
  } catch {
    // Left behind, empty.
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command === 'remove') {
    await removeSampleRepository();
    console.log(`${SAMPLE_REPO}: removed`);
  } else if (command === 'ensure') {
    const base = process.env['ROGO_API_URL'] ?? 'http://127.0.0.1:4500/api';
    const { id, owned } = await ensureSampleRepository(async () => {
      const res = await fetch(`${base}/repositories`);
      if (!res.ok) throw new Error(`GET /repositories → ${String(res.status)}`);
      const body = (await res.json()) as { data: ListedRepository[] };
      return body.data;
    });
    console.log(`${SAMPLE_REPO}: ${id} (${owned ? 'registered' : 'already there'})`);
  } else {
    console.error('usage: tsx scripts/sample-repo.ts ensure | remove');
    process.exitCode = 1;
  }
}
