// CLI preflight for the git-auth path used by manual testing against
// rogo-mvp-test. The webhook checker proves GitHub can reach Rogo; this proves
// Rogo can reach GitHub — i.e. that the API can mint a fresh GitHub App
// installation token and actually clone/fetch the real repo.
//
// It runs the SAME code path a CR create runs (`SimpleGitService.ensureBareClone`),
// so an expired/embedded token, bad App creds, a missing repo, or a network
// problem surface here as a red checklist item at PREP time — instead of as an
// opaque 500 after the human has already started a change request.
//
// This is the one bug class `pnpm check` structurally cannot catch: the suite
// runs against a local file:// fixture, which needs no auth, so the token
// inject/refresh branch never executes there. Only real GitHub exercises it.
//
//   docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec \
//     tsx scripts/check-github-fetch.ts [--repo rogo-mvp-test]
//
// Verdicts:
//   OK              → token minted and fetch/clone against the real repo succeeded
//   FETCH_FAILED    → git rejected the operation (401 = stale/invalid token, etc.)
//   NO_REPO         → no repository row matches --repo
//   NOT_CONFIGURED  → GITHUB_APP_* creds are not set in the container

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { barePath } from '../src/change-requests/core/domain/worktree-layout.js';
import { env } from '../src/env.js';
import { GitHubAppAuthProvider } from '../src/shared/infrastructure/git/GitHubAppAuthProvider.js';
import { SimpleGitService } from '../src/shared/infrastructure/git/SimpleGitService.js';

function parse(): { repo: string } {
  const { values } = parseArgs({ options: { repo: { type: 'string' } } });
  return { repo: values.repo ?? 'rogo-mvp-test' };
}

// Never let a token embedded in a URL leak into the printed output.
function redact(s: string): string {
  return s.replaceAll(/x-access-token:[^@]+@/g, 'x-access-token:***@');
}

function emit(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload, null, 2));
}

async function exists(p: string): Promise<boolean> {
  try {
    // Path is server-derived (DATA_DIR + stored clonePath), not user input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

const { repo: repoFilter } = parse();

if (
  env.GITHUB_APP_ID === undefined ||
  env.GITHUB_APP_PRIVATE_KEY === undefined ||
  env.GITHUB_APP_INSTALLATION_ID === undefined
) {
  emit({ verdict: 'NOT_CONFIGURED', detail: 'GITHUB_APP_* env vars are not all set' });
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
});

try {
  const repo = await prisma.repository.findFirst({
    where: { clonePath: { contains: repoFilter } },
    select: { id: true, name: true, repoUrl: true, clonePath: true },
  });

  if (!repo) {
    emit({ verdict: 'NO_REPO', detail: `no repository with clonePath containing "${repoFilter}"` });
    process.exit(1);
  }

  const auth = new GitHubAppAuthProvider(
    env.GITHUB_APP_ID,
    env.GITHUB_APP_PRIVATE_KEY,
    env.GITHUB_APP_INSTALLATION_ID,
  );
  const resolveRepoRoot = async (repoId: string): Promise<string> => {
    const r = await prisma.repository.findUnique({
      where: { id: repoId },
      select: { clonePath: true },
    });
    return r?.clonePath ?? path.posix.join('repos', repoId);
  };
  // No CR is involved in a fetch check, so the crKey resolver is never called.
  const git = new SimpleGitService(env.SOURCE_ROOT, auth, resolveRepoRoot, (crId) =>
    Promise.resolve(crId),
  );

  // Report whether we exercised the re-fetch-existing-bare branch (the one that
  // broke) or a fresh clone — both are real auth, but the operator should know.
  const bareExisted = await exists(
    barePath(env.SOURCE_ROOT, repo.clonePath ?? path.posix.join('repos', repo.id)),
  );

  try {
    await git.ensureBareClone(repo.id, repo.repoUrl);
  } catch (error) {
    emit({
      verdict: 'FETCH_FAILED',
      repo: repo.name,
      repoUrl: repo.repoUrl,
      operation: bareExisted ? 'fetch (existing bare)' : 'clone (fresh bare)',
      error: redact(errorMessage(error)),
    });
    process.exit(1);
  }

  emit({
    verdict: 'OK',
    repo: repo.name,
    repoUrl: repo.repoUrl,
    operation: bareExisted ? 'fetch (existing bare)' : 'clone (fresh bare)',
  });
} finally {
  await prisma.$disconnect();
}
