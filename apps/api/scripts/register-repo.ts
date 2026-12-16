// The org tree + repository row for one repo, in THIS stack's database — the
// half of `scripts/setup-repo/setup-repo` that has to run inside an api container
// (`_docs/repo-management.md` §7.2.1–3). Idempotent: `register` converges on
// the same row every time, `remove` takes it away so the create path can be
// exercised again, `show` prints what is there.
//
//   register-repo.ts register --customer <c> --product <p> --repo <r> --url <origin>
//                             [--client <name>] [--project <name>]
//                             [--default-branch <b>] [--clone-path <path>]
//                             [--direct-merge on|off] [--env-path <path>]
//                             [--verification-scripts '<JSON object>']
//                             [--required-verification-scripts '<JSON array>']
//   register-repo.ts show     --customer <c> --product <p> --repo <r>
//   register-repo.ts remove   --customer <c> --product <p> --repo <r> [--force]
//
// Run it where `setup-repo` runs it: `docker compose exec -T api pnpm --filter
// @rogo/api exec tsx scripts/register-repo.ts …` on local, `docker exec -i
// <container> …` on a deployed stack (the same reason `scripts/cr-exec.sh`
// gives — compose's `exec` wants the whole project model, `docker exec` does not).
//
// What it decides and what it does not:
//   - `clonePath` is passed explicitly, never left to the derivation: the row
//     is what Rogo reads, and the script that made the folders knows the path.
//   - Tree names are the folder names (already slugs), so `composeClonePath`
//     from the NAMES agrees with the path passed — R2.
//   - `allowDirectMerge` is set only when `--direct-merge` is passed, and left
//     as it is otherwise. `setup-repo` passes `off` for an ssh origin: Rogo
//     opens no PR there, so a CR must stop at pushing its branch.
//   - `settings.verification.envPath` is set only when `--env-path` is passed:
//     where in a CR worktree Rogo places the repo's `_local/<repo>/.env`
//     (_plans/governed-repo-secrets.md). Merged into `settings.verification`,
//     so the other keys there (`commands`, `install`, `timeoutMs`, `maskKeys`)
//     are kept. Refused unless it is a normalized relative path — the same rule
//     Rogo applies at placement (`envPathRefusal`).
//   - `assuranceLevelPin` is untouched: SQL-only, per repo, and the seed's
//     `update: {}` for the rig leaves it alone too.
//   - `remove` deletes the repository row, then whatever of the org tree
//     above it is left EMPTY — a project with no repositories, a product with
//     no projects, and so on up — so a `--reset` clears what `register` made
//     and nothing more (a `shyfox` client with other customers stays). It
//     refuses while change requests reference the row — `onDelete: Cascade`
//     would take every one of them with it — unless `--force`.
//
// Exit codes: 0 ok · 1 usage or database error · 3 `show` found no row, or
// `remove` refused (change requests exist).

import { parseArgs } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@prisma/client';

import { envPathRefusal } from '../src/change-requests/core/domain/repo-env.js';
import { patchVerificationSettings } from '../src/change-requests/core/domain/verification-settings.js';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL not set');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    client: { type: 'string' },
    customer: { type: 'string' },
    product: { type: 'string' },
    project: { type: 'string' },
    repo: { type: 'string' },
    url: { type: 'string' },
    'default-branch': { type: 'string', default: 'develop' },
    'clone-path': { type: 'string' },
    'direct-merge': { type: 'string' },
    'env-path': { type: 'string' },
    'verification-scripts': { type: 'string' },
    'required-verification-scripts': { type: 'string' },
    force: { type: 'boolean', default: false },
  },
});

const command = positionals[0];
const need = (name: keyof typeof values): string => {
  // eslint-disable-next-line security/detect-object-injection -- a key of parseArgs' own typed option set
  const v = values[name];
  if (typeof v !== 'string' || v.length === 0) throw new Error(`--${name} is required`);
  return v;
};

const customerName = need('customer');
const productName = need('product');
const repoName = need('repo');
const clientName = values.client ?? customerName;
const projectName = values.project ?? repoName;

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

async function findRepository() {
  return prisma.repository.findFirst({
    where: {
      name: repoName,
      project: {
        name: projectName,
        product: {
          name: productName,
          customer: { name: customerName, client: { name: clientName } },
        },
      },
    },
    include: { _count: { select: { changeRequests: true } } },
  });
}

type JsonObject = Record<string, unknown>;
const asObject = (v: unknown): JsonObject =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {};

// `settings.verification.envPath`, or `(default)` when the row names none —
// Rogo then places the file at `.env`.
function envPathOf(settings: unknown): string {
  const envPath = asObject(asObject(settings)['verification'])['envPath'];
  return typeof envPath === 'string' ? envPath : '(default)';
}

// Operator-visible configuration, including mandatory verification activation.
function line(r: {
  defaultBranch: string;
  clonePath: string | null;
  repoUrl: string;
  allowDirectMerge: boolean;
  settings: unknown;
  _count: { changeRequests: number };
}): string {
  return [
    `${clientName}/${customerName}/${productName}/${projectName}/${repoName}`,
    `defaultBranch=${r.defaultBranch}`,
    `clonePath=${r.clonePath ?? 'NULL'}`,
    `repoUrl=${r.repoUrl}`,
    `allowDirectMerge=${String(r.allowDirectMerge)}`,
    `envPath=${envPathOf(r.settings)}`,
    `requiredScripts=${JSON.stringify(asObject(asObject(r.settings)['verification'])['requiredScripts'] ?? [])}`,
    `verificationScripts=${JSON.stringify(asObject(asObject(r.settings)['verification'])['scripts'] ?? {})}`,
    `changeRequests=${String(r._count.changeRequests)}`,
  ].join('\t');
}

async function register(): Promise<void> {
  const repoUrl = need('url');
  const defaultBranch = need('default-branch');
  const clonePath = need('clone-path');
  const directMerge = values['direct-merge'];
  if (directMerge !== undefined && directMerge !== 'on' && directMerge !== 'off') {
    throw new Error(`--direct-merge wants on or off, got '${directMerge}'`);
  }
  const merge = directMerge === undefined ? {} : { allowDirectMerge: directMerge === 'on' };
  const envPath = values['env-path'];
  if (envPath !== undefined) {
    const refusal = envPathRefusal(envPath);
    if (refusal !== null) throw new Error(`--env-path '${envPath}' ${refusal}`);
  }

  // `clients.name` carries no unique — find-or-create by name.
  const client =
    (await prisma.client.findFirst({ where: { name: clientName } })) ??
    (await prisma.client.create({ data: { name: clientName } }));
  const customer = await prisma.customer.upsert({
    where: { clientId_name: { clientId: client.id, name: customerName } },
    update: {},
    create: { clientId: client.id, name: customerName },
  });
  const product = await prisma.product.upsert({
    where: { customerId_name: { customerId: customer.id, name: productName } },
    update: {},
    create: { customerId: customer.id, name: productName },
  });
  const project = await prisma.project.upsert({
    where: { productId_name: { productId: product.id, name: projectName } },
    update: {},
    create: { productId: product.id, name: projectName },
  });
  // The three fields the row exists for are SET on every run — that is what
  // registering means, and the operator is the one running it.
  const existing = await prisma.repository.findUnique({
    where: { projectId_name: { projectId: project.id, name: repoName } },
    select: { settings: true },
  });
  const scriptDefinitions = values['verification-scripts'];
  const requiredNames = values['required-verification-scripts'];
  const changedSettings =
    envPath !== undefined || scriptDefinitions !== undefined || requiredNames !== undefined;
  const settings = changedSettings
    ? {
        settings: patchVerificationSettings(existing?.settings, {
          ...(envPath !== undefined && { envPath }),
          ...(scriptDefinitions !== undefined && {
            scripts: JSON.parse(scriptDefinitions) as unknown,
          }),
          ...(requiredNames !== undefined && {
            requiredScripts: JSON.parse(requiredNames) as unknown,
          }),
        }) as Prisma.InputJsonObject,
      }
    : {};
  await prisma.repository.upsert({
    where: { projectId_name: { projectId: project.id, name: repoName } },
    update: { repoUrl, defaultBranch, clonePath, ...merge, ...settings },
    create: {
      projectId: project.id,
      name: repoName,
      repoUrl,
      defaultBranch,
      clonePath,
      ...merge,
      ...settings,
    },
  });
  const row = await findRepository();
  if (!row) throw new Error('registered, but the row cannot be read back');
  console.log(line(row));
}

async function show(): Promise<void> {
  const row = await findRepository();
  if (!row) {
    console.log(`${clientName}/${customerName}/${productName}/${projectName}/${repoName}\tabsent`);
    process.exitCode = 3;
    return;
  }
  console.log(line(row));
}

async function remove(): Promise<void> {
  const row = await findRepository();
  if (!row) {
    console.log(`${clientName}/${customerName}/${productName}/${projectName}/${repoName}\tabsent`);
    return;
  }
  const crs = row._count.changeRequests;
  if (crs > 0 && !values.force) {
    console.log(
      `${line(row)}\tREFUSED: ${String(crs)} change request(s) reference this row and would be deleted with it — pass --force`,
    );
    process.exitCode = 3;
    return;
  }
  await prisma.repository.delete({ where: { id: row.id } });
  const pruned = await pruneEmptyTree(row.projectId);
  const took = crs > 0 ? ` (with ${String(crs)} change request(s))` : '';
  const tree = pruned.length > 0 ? ` and the empty ${pruned.join(', ')}` : '';
  console.log(`${line(row)}\tremoved${took}${tree}`);
}

// Walk up from the project and delete each level that has nothing left under
// it, stopping at the first one that does. Returns what went.
async function pruneEmptyTree(projectId: string): Promise<string[]> {
  const gone: string[] = [];
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { _count: { select: { repositories: true } } },
  });
  if (!project || project._count.repositories > 0) return gone;
  await prisma.project.delete({ where: { id: project.id } });
  gone.push('project');

  const product = await prisma.product.findUnique({
    where: { id: project.productId },
    include: { _count: { select: { projects: true } } },
  });
  if (!product || product._count.projects > 0) return gone;
  await prisma.product.delete({ where: { id: product.id } });
  gone.push('product');

  const customer = await prisma.customer.findUnique({
    where: { id: product.customerId },
    include: { _count: { select: { products: true } } },
  });
  if (!customer || customer._count.products > 0) return gone;
  await prisma.customer.delete({ where: { id: customer.id } });
  gone.push('customer');

  const client = await prisma.client.findUnique({
    where: { id: customer.clientId },
    include: { _count: { select: { customers: true } } },
  });
  if (!client || client._count.customers > 0) return gone;
  await prisma.client.delete({ where: { id: client.id } });
  gone.push('client');
  return gone;
}

try {
  switch (command) {
    case 'register': {
      await register();
      break;
    }
    case 'show': {
      await show();
      break;
    }
    case 'remove': {
      await remove();
      break;
    }
    default: {
      throw new Error(
        `usage: register-repo.ts register|show|remove --customer <c> --product <p> --repo <r> … (got '${command ?? ''}')`,
      );
    }
  }
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
