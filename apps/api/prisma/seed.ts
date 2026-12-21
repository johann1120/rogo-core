import { grantConfig } from '../src/organization/core/grants/config.js';
import { PrismaPeopleStore } from '../src/organization/infrastructure/data/prisma/PrismaPeopleStore.js';
// Seed for Rogo MVP.
//
// Runs on EVERY api container start (`apps/api/docker-entrypoint.sh`, after
// `prisma migrate deploy`), so two properties are load-bearing:
//
// 1. Idempotent — every write is an upsert keyed on a fixed id. Running it
//    twice leaves the database exactly as once did
//    (`test/e2e/seed-idempotent.e2e.spec.ts` proves it on a real Postgres).
// 2. It never touches rows it does not own. Operator-made data — a repository
//    or org tree added by hand, agents assigned by hand in the UI, settings
//    changed on a seeded row — must survive a boot untouched. That is why
//    every org-tree upsert has an empty `update`, and why activity→agent
//    defaults are FILLED IN where no global assignment exists and never
//    overwritten. The one trade-off: a seeded AGENT row is the seed's — its
//    profile fields, configuration and `description` are rewritten from
//    `seed-agents.ts` on every boot, so an operator's edit to any of them on a
//    seeded agent does not survive one (its subscription chain does, where the
//    seed states none). Its budgets are the exception: `maxBudgetUsd` and
//    `taskBudgetTokens` are written when the row is created and never again, so
//    an operator's budget edit on a seeded agent survives a boot. Its turn cap is
//    no column at all — it is a setting (`harnesses.headless.maxTurns` /
//    `maxToolCalls`, `sessions.maxTurns` / `maxToolCalls`), which the seed never
//    writes (_plans/agent-run-caps-as-settings.md 3.2).
//
//   pnpm --filter @rogo/api db:seed

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { entryPresetSchema, providerKindSchema, wireSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { config as loadEnv } from 'dotenv';
import {
  DEFAULT_HARNESS_VAR,
  globalDefaultPolicy,
  readDefaultHarness,
  SYSTEM_ACTIVITIES,
} from '../src/agent-execution/core/assignments/global-default-policy.js';
import {
  readSubscriptionAssignments,
  SUBSCRIPTION_ASK_PERSON_ACTIVITIES,
  SUBSCRIPTION_ASSIGNMENTS_VAR,
  subscriptionChainAssignments,
} from '../src/agent-execution/core/assignments/subscription-chain-policy.js';
import { activitySeedRows } from '../src/change-requests/core/activities/activity-types.js';
import {
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  REVIEW_FOLLOW_UPS_SYSTEM_NAME,
} from '../src/change-requests/core/review-protocol/follow-ups.js';
import { envProviderUrls } from '../src/models/core/domain/providers/provider.js';
import { subscriptionHarnesses } from '../src/models/core/domain/subscriptions/subscription.js';
import {
  MODEL_USE_SEED_ACTOR,
  MODEL_USES,
  modelUseDefaults,
  seedUseChange,
} from '../src/models/core/model-uses/catalog.js';
import { HttpProviderDiscovery } from '../src/models/infrastructure/HttpProviderDiscovery.js';
import { providerPresetsByKind } from '../src/models/infrastructure/providers/presets.js';
import {
  DISPATCH_DECISION,
  DISPATCH_STOP_AFTER,
} from '../src/platform/core/domain/settings/dispatcher.js';
import { GLOBAL_SCOPE } from '../src/platform/core/domain/settings/setting.js';
import { setOverrideInTx } from '../src/platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import { composeClonePath } from '../src/shared/core/domain/slug.js';
import { streamForEvent } from '../src/shared/core/ports/EventLog.port.js';
import { appendEventIn } from '../src/shared/infrastructure/data/prisma/PrismaEventLog.js';
import { SEED_AGENTS, SEED_PROVIDERS, seedModelEntries, upsertSeedAgent } from './seed-agents.js';
import {
  ensureAskPersonActivities,
  ensureGlobalAssignment,
  ensureGlobalDefaults,
  ensureStopPoint,
  setRepositoryAssignment,
} from './seed-assignments.js';
import { OPS_HOOK_RECEIVER_URL, seedOpsHook } from './seed-ops-hook.js';
import { type SeededPreset, syncSeededPresets } from './seed-presets.js';
import {
  assignmentRepositoryIds,
  type RogoRepository,
  repositorySeeding,
  SEED_ROGO_REPOSITORIES_VAR,
} from './seed-repositories.js';
import { publishes, type SeededEntry, supportedMoves } from './seed-supported.js';

loadEnv({ path: '../../.env' });

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL not set');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl }),
});

// Every write below goes through `db`, which main() points at ONE interactive
// transaction holding a Postgres advisory lock. The api and the worker both
// run this seed at boot (docker-entrypoint.sh), usually at the same second on
// a fresh stack; two concurrent upserts of the same row race into a unique
// violation, so the second seeder waits for the first to commit and then
// finds every row already there.
type Db = Prisma.TransactionClient;
let db: Db = prisma;
const SEED_LOCK_KEY = 74_313_137;

// CLI script — console output is intentional.
const log = console;

// ──────────────────────────────────────────────────────────────
// Activity catalogue — sourced from the code registry
// (`src/change-requests/core/activities/activity-types.ts`, doc-catalog decision
// 2026-09-01). What an activity IS lives in code; the seed only writes the
// derived rows, in the registry's seed order (`sortOrder` is positional).
// ──────────────────────────────────────────────────────────────

const ACTIVITIES = activitySeedRows();

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Whether this box is production: it decides which repositories, systems,
  // model entries and model-use defaults the seed writes. Read once, here.
  const production = process.env['NODE_ENV'] === 'production';
  await prisma.$transaction(
    async (tx) => {
      db = tx;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEED_LOCK_KEY})`;
      await seedAll(production);
    },
    // A cold seed on a loaded box takes seconds; waiting on the other
    // process's lock can take as long again.
    { maxWait: 120_000, timeout: 300_000 },
  );
  const grants = grantConfig.parse(process.env);
  if (grants.ROGO_GRANTS === 'stored')
    await new PrismaPeopleStore(prisma).bootstrap(grants.ROGO_ALL_ACCESS_SUBJECTS);
  await syncPresetsAtBoot();
  await readSupportedAtBoot();
}

async function seedAll(production: boolean): Promise<void> {
  log.info('seeding…');

  const { [SEED_ROGO_REPOSITORIES_VAR]: seedRepositories } = process.env;
  const seeding = repositorySeeding(production, seedRepositories);

  const shyfoxClientId = await seedShyfoxClient();
  if (seeding.fixtures) await seedSampleRepository();
  const seededRepositoryIds = await seedRogoRepositories(shyfoxClientId, seeding.rogoRepositories);
  await seedBuiltInSystems();
  if (!production) await seedPostmortemsSystems(shyfoxClientId);
  if (!production) await seedOperationsSystem(shyfoxClientId);
  if (!production) await seedOperationsHook();

  // Activities
  for (const [i, a] of ACTIVITIES.entries()) {
    const contextReq = a.contextRequirements as Prisma.InputJsonValue;
    await db.activity.upsert({
      where: { activityType: a.activityType },
      update: {
        displayName: a.displayName,
        mode: a.mode,
        role: a.role,
        outputShape: a.outputShape,
        contextRequirements: contextReq,
        structuredContract: a.structuredContract ?? null,
        promptTemplatePath: `_docs/prompts/${a.activityType}.md`,
        sortOrder: i,
      },
      create: {
        activityType: a.activityType,
        displayName: a.displayName,
        mode: a.mode,
        role: a.role,
        outputShape: a.outputShape,
        contextRequirements: contextReq,
        structuredContract: a.structuredContract ?? null,
        promptTemplatePath: `_docs/prompts/${a.activityType}.md`,
        sortOrder: i,
      },
    });
  }
  log.info(`  activities: ${String(ACTIVITIES.length)} rows`);

  await seedAgents();

  // ── Global defaults — the policy in CLAUDE.md "Harnesses and session modes" ─
  // The rule lives in `core/assignments/global-default-policy.ts` — shared with
  // the Execution page's "apply the default policy" action, so a seeded dev
  // stack and a hand-fixed prod agree. Filled in only where no global row
  // exists; never changes one that does.
  // eslint-disable-next-line security/detect-object-injection -- a literal constant
  const raw = process.env[DEFAULT_HARNESS_VAR];
  const policy = globalDefaultPolicy(readDefaultHarness(raw), process.env['ROGO_ASK_MODEL']);
  const { realRig, headless, defaultAgentFor } = policy;
  // Live types only: a dead one gets no assignment (`ensureGlobalDefaults`).
  let { filled, kept } = await ensureGlobalDefaults(db, ACTIVITIES, defaultAgentFor);
  // The steps whose MODE follows the triage's routing carry a level-keyed row
  // as well (`levelledDefaults`) — see the policy.
  for (const row of policy.levelledDefaults) {
    const created = await ensureGlobalAssignment(
      db,
      row.activityType,
      row.agentId,
      row.assuranceLevel,
    );
    if (created) filled += 1;
    else kept += 1;
  }
  const fidelity = [
    headless === null
      ? `headless steps on Null — ${DEFAULT_HARNESS_VAR} unset, the hermetic pipeline`
      : `headless steps on ${headless.label}`,
    realRig
      ? 'the designs, the developer and the conversations on Opus, every other step on Sol, integration_review a person in the UI'
      : 'no person-worked defaults',
  ].join('; ');
  log.info(
    `  activity_agents: ${String(filled)} global defaults filled in, ${String(kept)} existing kept (system for ${String(SYSTEM_ACTIVITIES.length)}; ${fidelity})`,
  );

  // The repositories this environment governs: the ones seeded above, or —
  // where the seed writes none of Rogo's — every repository present, so one
  // registered after the seed gets the same setup at the next start.
  const presentRepositories =
    seeding.assignOver === 'every'
      ? await db.repository.findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })
      : [];
  const governedRepositoryIds = assignmentRepositoryIds(seeding, {
    seeded: seededRepositoryIds,
    present: presentRepositories.map((repository) => repository.id),
  });
  if (seeding.assignOver === 'every') {
    log.info(
      `  activity_agents: subscription assignments over every repository present (${String(governedRepositoryIds.length)}; ${SEED_ROGO_REPOSITORIES_VAR}=false)`,
    );
  }
  for (const repositoryId of governedRepositoryIds) {
    await seedSubscriptionAssignments(repositoryId);
  }

  // No workflow definitions: the pipeline definition is code
  // (src/change-requests/core/pipeline/step-tables.ts) and each CR freezes its own copy at
  // /start (architecture-review Phase 6).

  log.info('done.');
}

async function seedRogoRepositories(
  clientId: string,
  repos: readonly RogoRepository[],
): Promise<string[]> {
  if (repos.length === 0) return [];
  const customer = await db.customer.upsert({
    where: { clientId_name: { clientId, name: 'shyfox' } },
    update: {},
    create: { clientId, name: 'shyfox', description: "Shyfox's own repositories" },
  });
  const product = await db.product.upsert({
    where: { customerId_name: { customerId: customer.id, name: 'rogo-core' } },
    update: {},
    create: { customerId: customer.id, name: 'rogo-core', description: 'Rogo Core' },
  });
  const ids: string[] = [];
  for (const repo of repos) {
    const project = await db.project.upsert({
      where: { productId_name: { productId: product.id, name: repo.name } },
      update: {},
      create: { productId: product.id, name: repo.name, description: repo.projectDescription },
    });
    const repository = await db.repository.upsert({
      where: { projectId_name: { projectId: project.id, name: repo.name } },
      update: {},
      create: {
        projectId: project.id,
        name: repo.name,
        description: repo.description,
        repoUrl: `git@github-johann1120:johann1120/${repo.name}.git`,
        defaultBranch: 'develop',
        clonePath: composeClonePath('shyfox', 'rogo-core', repo.name),
      },
    });
    log.info(`  repository: ${repo.name} -> github.com/johann1120/${repo.name}`);
    await ensureStopPoint(db, repository.id);
    ids.push(repository.id);
  }
  return ids;
}

async function seedSampleRepository(): Promise<void> {
  if (process.env['ROGO_SEED_SAMPLE_REPO'] !== 'true') {
    log.info(
      '  repository: sample-repo skipped — the e2e stack alone seeds it (ROGO_SEED_SAMPLE_REPO)',
    );
    return;
  }
  const dataDir = process.env['DATA_DIR'] ?? '/data/rogo';
  const fixturePath = `${dataDir}/fixtures/sample-repo.git`;
  // Path is derived from a trusted env var, not user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!existsSync(fixturePath)) {
    log.info(
      `  repository: sample-repo skipped — no fixture at ${fixturePath} (the e2e stack builds it)`,
    );
    return;
  }

  // The smoke fixtures run unattended through implementation. State that choice explicitly
  // instead of depending on the product's default stop; keep any later test/operator override.
  for (const [setting, value] of [
    [DISPATCH_STOP_AFTER, 'none'],
    [DISPATCH_DECISION, 'hold'],
  ] as const) {
    const row = await db.settingOverride.findFirst({
      where: { key: setting.key, scopeLevel: GLOBAL_SCOPE.level, scopeId: GLOBAL_SCOPE.id },
    });
    if (row === null)
      await setOverrideInTx(db, setting.key, GLOBAL_SCOPE, value, MODEL_USE_SEED_ACTOR);
  }

  const client = await db.client.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Test Client',
      description: 'Seeded by prisma/seed.ts',
    },
  });

  const customer = await db.customer.upsert({
    where: { clientId_name: { clientId: client.id, name: 'Test Customer' } },
    update: {},
    create: {
      clientId: client.id,
      name: 'Test Customer',
      description: 'Seeded',
    },
  });

  const product = await db.product.upsert({
    where: { customerId_name: { customerId: customer.id, name: 'Test Product' } },
    update: {},
    create: {
      customerId: customer.id,
      name: 'Test Product',
      description: 'Seeded',
    },
  });

  const project = await db.project.upsert({
    where: { productId_name: { productId: product.id, name: 'Test Project' } },
    update: {},
    create: {
      productId: product.id,
      name: 'Test Project',
      description: 'Seeded',
    },
  });

  // Human-readable clone root, mirroring the org tree (see slug.ts). Set here
  // too because the seed upserts directly, bypassing the repo service.
  const clonePath = composeClonePath(customer.name, product.name, 'sample-repo');
  await db.repository.upsert({
    where: { projectId_name: { projectId: project.id, name: 'sample-repo' } },
    update: { repoUrl: `file://${fixturePath}`, defaultBranch: 'develop', clonePath },
    create: {
      projectId: project.id,
      name: 'sample-repo',
      description: 'Local bare-repo fixture for driving workflows without GitHub.',
      repoUrl: `file://${fixturePath}`,
      defaultBranch: 'develop',
      clonePath,
    },
  });
  log.info(`  repository: sample-repo -> file://${fixturePath}`);
  log.info(`  org tree: ${client.name} -> ${customer.name} -> ${product.name} -> ${project.name}`);
}

// Fill in a global assignment where none exists; never change one that does.
// Composite unique on (activityType, scopeLevel, scopeId) treats NULL scopeId
// as distinct, so findFirst + create. Returns true when a row was created.
// The `shyfox` client — the operator's real tree, under which Rogo's own
// repository, the manual rig and the client repos all hang. Its own client,
// deliberately: it is not a variant of the seeded "Test Client" fixture, and
// mixing the two would put a real GitHub repo under a project the automated
// suites walk.
//
// Fixed uuid so re-seeding is idempotent and so a clone path stays stable
// across resets — a worktree on disk outlives the database row that named it.
async function seedShyfoxClient(): Promise<string> {
  const client = await db.client.upsert({
    where: { id: '00000000-0000-4000-8000-000000000101' },
    update: {},
    create: {
      id: '00000000-0000-4000-8000-000000000101',
      name: 'shyfox',
      description: 'Shyfox AI LLC',
    },
  });
  return client.id;
}

// Rogo's own systems (detailed-design-stage4.md, 11): the Dispatcher and Review follow-ups, built
// in, with no Auth0 client id and no customer, so the Systems page lists it and no token can ever name it.
// Every environment, production included. Fixed uuid so re-seeding is idempotent; `update`
// keeps its name and keeps it active, the rest is the row's.
async function seedBuiltInSystems(): Promise<void> {
  const DISPATCHER_SYSTEM_ID = '00000000-0000-4000-8000-000000000301';
  await db.system.upsert({
    where: { id: DISPATCHER_SYSTEM_ID },
    update: { name: 'Dispatcher', builtIn: true, active: true },
    create: {
      id: DISPATCHER_SYSTEM_ID,
      name: 'Dispatcher',
      auth0ClientId: null,
      customerId: null,
      builtIn: true,
      active: true,
      createdBy: 'seed',
    },
  });
  // Review follow-ups (design-review-convergence 8.5): the System an out-of-scope review finding
  // is proposed as — a pending Tech debt proposal in the change request's own customer.
  await db.system.upsert({
    where: { id: REVIEW_FOLLOW_UPS_SYSTEM_ID },
    update: { name: REVIEW_FOLLOW_UPS_SYSTEM_NAME, builtIn: true, active: true },
    create: {
      id: REVIEW_FOLLOW_UPS_SYSTEM_ID,
      name: REVIEW_FOLLOW_UPS_SYSTEM_NAME,
      auth0ClientId: null,
      customerId: null,
      builtIn: true,
      active: true,
      createdBy: 'seed',
    },
  });
  log.info('  systems: the built-in Dispatcher and Review follow-ups');
}

// The retrospective analyst's identity in each customer it posts for
// (_plans/cr-retro/detailed-design.md §5.2, step 0.6): one System named "Postmortems" per
// seeded customer, everywhere but production — `shyfox`'s on local, develop and e2e, the
// Test Customer's only where the e2e stack seeds it (ROGO_SEED_SAMPLE_REPO). On a bypass
// stack the analyst acts as one with `x-rogo-dev-system: <client id>`; in production each
// customer's is registered on /systems with a real Auth0 machine client. Fixed uuids and
// client ids, so re-seeding is idempotent; `update` keeps the name and keeps it active.
async function seedPostmortemsSystems(shyfoxClientId: string): Promise<void> {
  const wanted: { id: string; clientId: string; customerId: string | undefined }[] = [];
  const shyfox = await db.customer.findUnique({
    where: { clientId_name: { clientId: shyfoxClientId, name: 'shyfox' } },
    select: { id: true },
  });
  wanted.push({
    id: '00000000-0000-4000-8000-000000000302',
    clientId: 'postmortems-shyfox-dev',
    customerId: shyfox?.id,
  });
  if (process.env['ROGO_SEED_SAMPLE_REPO'] === 'true') {
    const test = await db.customer.findFirst({
      where: { name: 'Test Customer', client: { name: 'Test Client' } },
      select: { id: true },
    });
    wanted.push({
      id: '00000000-0000-4000-8000-000000000303',
      clientId: 'postmortems-test-dev',
      customerId: test?.id,
    });
  }
  const seeded: string[] = [];
  for (const system of wanted) {
    if (system.customerId === undefined) continue;
    await db.system.upsert({
      where: { id: system.id },
      update: { name: 'Postmortems', active: true },
      create: {
        id: system.id,
        name: 'Postmortems',
        auth0ClientId: system.clientId,
        customerId: system.customerId,
        builtIn: false,
        active: true,
        createdBy: 'seed',
      },
    });
    seeded.push(system.clientId);
  }
  log.info(`  systems: Postmortems ${seeded.join(', ') || '(no customer to seed it for)'}`);
}

// The operations System's fixed id: its row and its hook (seedOperationsHook) name it.
const OPERATIONS_SYSTEM_ID = '00000000-0000-4000-8000-000000000304';

// The operator's ops bots' identity (_plans/cr-retro/hermes-bot-platform.md, 4.1): one operations
// System — a client id and no customer — served the `ops` toolset at `/api/mcp/ops` and nothing
// else. Everywhere but production: on a bypass stack the bots act as it with
// `x-rogo-dev-system: rogo-ops-dev`; in production it is registered on /systems with a real
// Auth0 machine client. Fixed uuid and client id, so re-seeding is idempotent. Its work item
// proposals go to shyfox (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.2), set only
// while unset, so a choice made on the Systems page survives the seed that runs on every boot.
async function seedOperationsSystem(shyfoxClientId: string): Promise<void> {
  const shyfox = await db.customer.findUnique({
    where: { clientId_name: { clientId: shyfoxClientId, name: 'shyfox' } },
    select: { id: true },
  });
  await db.system.upsert({
    where: { id: OPERATIONS_SYSTEM_ID },
    update: { name: 'Rogo ops bots', active: true },
    create: {
      id: OPERATIONS_SYSTEM_ID,
      name: 'Rogo ops bots',
      auth0ClientId: 'rogo-ops-dev',
      customerId: null,
      proposesForCustomerId: shyfox?.id ?? null,
      builtIn: false,
      active: true,
      createdBy: 'seed',
    },
  });
  if (shyfox !== null) {
    await db.system.updateMany({
      where: { id: OPERATIONS_SYSTEM_ID, proposesForCustomerId: null },
      data: { proposesForCustomerId: shyfox.id },
    });
  }
  log.info('  systems: Rogo ops bots (rogo-ops-dev), proposing into shyfox');
}

// The operations System's hook to rogo-bots' receiver, for every `cr.signal.*` and `work.signal.*`
// type (_plans/change-request-agent-interface.md, 7.7; _plans/work-tracking-agent-interface.md,
// 5.4; `seed-ops-hook.ts`): on local and develop
// only, never e2e (`opsHookStackOf` checks every signal). Made once with a stable secret;
// re-seeding leaves it as it is.
async function seedOperationsHook(): Promise<void> {
  const seeded = await seedOpsHook(db, process.env, OPERATIONS_SYSTEM_ID);
  if (seeded.outcome === 'skipped') {
    log.info(`  bot hooks: operations hook skipped — ${seeded.reason}`);
    return;
  }
  log.info(
    `  bot hooks: operations hook ${seeded.outcome} for ${seeded.stack} -> ${OPS_HOOK_RECEIVER_URL}` +
      ' (secret: pnpm ops-hook:secret)',
  );
  if (seeded.missing.length > 0) {
    log.warn(
      `  bot hooks: the operations hook does not take ${seeded.missing.join(', ')} — add them on the Systems page`,
    );
  }
}

// The provider and model entry rows (`seed-agents.ts`), before the agents that
// name them. `update` is empty: from the moment a row exists its URL, label,
// family and window are the environment's to edit (D15), never the seed's.
async function seedProvidersAndEntries(): Promise<void> {
  for (const p of SEED_PROVIDERS) {
    await db.provider.upsert({ where: { id: p.id }, update: {}, create: { ...p } });
  }
  const modelEntries = seedModelEntries();
  for (const e of modelEntries) {
    await db.modelEntry.upsert({
      where: { id: e.id },
      update: {},
      create: {
        ...e,
        levels: [...e.levels],
        preset: e.preset === null ? Prisma.JsonNull : (e.preset as Prisma.InputJsonValue),
        settings: e.settings as Prisma.InputJsonValue,
      },
    });
  }
  log.info(
    `  providers: ${String(SEED_PROVIDERS.length)} rows, ${String(modelEntries.length)} model entries`,
  );
  await copyEnvProviderUrls();
  await seedModelUses();
}

// Each catalog model use on its default (_plans/jev/jev-pilots-implementation.md 2.13): the
// entry and fallbacks `modelUseDefaults` names. `seedUseChange` says what
// to do with each row: a use with no row gets one; a row only the seed ever set follows the
// default; a row an operator changed (`updated_by` not the seed) is never touched.
async function seedModelUses(): Promise<void> {
  const entries = await db.modelEntry.findMany({
    select: { id: true, providerId: true, servedName: true },
  });
  const idOf = new Map(entries.map((e) => [`${e.providerId}/${e.servedName}`, e.id]));
  const defaults = modelUseDefaults();
  let created = 0;
  let moved = 0;
  for (const use of MODEL_USES) {
    const target = defaults.get(use.id);
    if (target?.entry == null) {
      // No default now: a row only the seed ever set is cleared (the Ask uses it once set to
      // Splash, dispatcher-keeps-work-moving 1.2); an operator's row is theirs.
      const row = await db.modelUse.findUnique({ where: { useId: use.id } });
      if (row !== null && row.updatedBy === MODEL_USE_SEED_ACTOR && row.entryId !== null) {
        await db.modelUse.update({
          where: { useId: use.id },
          data: { entryId: null, fallbackEntryIds: [] },
        });
        moved += 1;
      }
      continue;
    }
    const refs = [target.entry, ...target.fallbacks];
    const ids = refs.flatMap((ref) => idOf.get(ref) ?? []);
    const [entryId, ...fallbackEntryIds] = ids;
    if (entryId === undefined || ids.length < refs.length) {
      const missing = refs.filter((ref) => !idOf.has(ref)).join(', ');
      log.warn(`  model uses: '${use.id}' default ${missing} names no entry; left unset`);
      continue;
    }
    const resolved = { entryId, fallbackEntryIds };
    const row = await db.modelUse.findUnique({ where: { useId: use.id } });
    const change = seedUseChange(row, resolved);
    if (change === 'create') {
      await db.modelUse.create({
        data: { useId: use.id, ...resolved, updatedBy: MODEL_USE_SEED_ACTOR },
      });
      created += 1;
    } else if (change === 'move') {
      await db.modelUse.update({ where: { useId: use.id }, data: resolved });
      moved += 1;
    }
  }
  log.info(
    `  model uses: ${String(MODEL_USES.length)} (${String(created)} created, ${String(moved)} moved to their default)`,
  );
}

// One subscription row per harness whose declaration owns its model access and
// signs in with a subscription (_plans/subscription-fallback/design.md, D1) —
// read off the declarations, never a list of ids. Create-only: from the moment
// a row exists, its settings are the operator's.
async function seedSubscriptions(): Promise<void> {
  const harnesses = subscriptionHarnesses();
  await db.subscription.createMany({
    data: harnesses.map((harness) => ({ harness })),
    skipDuplicates: true,
  });
  log.info(`  subscriptions: ${harnesses.join(', ') || '(none)'}`);
}

// The one-time copy of a box's `ROGO_PROVIDER_<ID>_URL` into its provider row
// (D2, D14). Only a row with no URL takes one: a row that has a URL keeps it,
// whatever the env says now, and the env value is never read again for it. An
// env URL with no provider row is unused. Each copy is recorded.
async function copyEnvProviderUrls(): Promise<void> {
  const urls = envProviderUrls(process.env);
  const empty = await db.provider.findMany({ where: { baseUrl: null }, orderBy: { id: 'asc' } });
  for (const row of empty) {
    const url = urls.get(row.id);
    if (url === undefined) continue;
    await db.provider.update({ where: { id: row.id }, data: { baseUrl: url } });
    const event = {
      eventId: randomUUID(),
      eventType: 'provider.url_changed',
      entityType: 'provider',
      entityId: null,
      changeRequestId: null,
      correlationId: null,
      userId: 'seed',
      occurredAt: new Date(),
      eventData: {
        providerId: row.id,
        before: null,
        after: url,
        source: `ROGO_PROVIDER_${row.id.toUpperCase()}_URL`,
      },
    };
    await appendEventIn(db, streamForEvent(event), event);
    log.info(`  providers: '${row.id}' URL copied from ROGO_PROVIDER_${row.id.toUpperCase()}_URL`);
  }
}

// Each seeded preset entry's preset, brought to its row on the provider
// (`seed-presets.ts`: read the designated version, write only when it
// differs). After the seed has committed, so no row waits on the network, in a
// transaction of its own holding the seed's lock, so the api's boot and the
// worker's never both find a difference and both write. Never fails the boot.
async function syncPresetsAtBoot(): Promise<void> {
  const ids = seedModelEntries()
    .filter((e) => e.preset !== null)
    .map((e) => e.id);
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEED_LOCK_KEY})`;
        const rows = await tx.modelEntry.findMany({
          where: { id: { in: ids } },
          include: { provider: true },
          orderBy: { id: 'asc' },
        });
        const seeded = rows.flatMap((row): SeededPreset[] => {
          const preset = entryPresetSchema.safeParse(row.preset);
          const kind = providerKindSchema.safeParse(row.provider.kind);
          if (!preset.success || !kind.success) return [];
          const { id, keyed, baseUrl } = row.provider;
          return [
            {
              entryId: row.id,
              provider: { id, kind: kind.data, keyed, baseURL: baseUrl },
              preset: preset.data,
            },
          ];
        });
        const stores = providerPresetsByKind({ env: process.env, timeoutMs: 10_000 });
        await syncSeededPresets(seeded, (kind) => stores.get(kind), log);
      },
      { maxWait: 120_000, timeout: 120_000 },
    );
  } catch (error) {
    log.warn(`  presets: not synced: ${errorMessage(error)}`);
  }
}

// What each seeded entry's model takes, as its provider publishes it
// (`seed-supported.ts`, plan 5b.3): one catalogue read per provider whose kind
// publishes it, and a row written — and recorded — only when its set moved.
// After the seed has committed, under the seed's lock as the preset sync is.
// Never fails the boot: a catalogue that cannot be read keeps the stored set.
async function readSupportedAtBoot(): Promise<void> {
  const ids = seedModelEntries().map((e) => e.id);
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEED_LOCK_KEY})`;
        const rows = await tx.modelEntry.findMany({
          where: { id: { in: ids } },
          include: { provider: true },
          orderBy: { id: 'asc' },
        });
        const discovery = new HttpProviderDiscovery({ env: process.env, timeoutMs: 10_000 });
        const providerIds = [...new Set(rows.map((row) => row.providerId))];
        for (const providerId of providerIds) {
          const own = rows.filter((row) => row.providerId === providerId);
          const provider = own[0]?.provider;
          const kind = providerKindSchema.safeParse(provider?.kind);
          if (provider?.baseUrl == null || !kind.success || !publishes(kind.data)) continue;
          const entries = own.map((row): SeededEntry => {
            const preset = entryPresetSchema.safeParse(row.preset);
            const supported = Array.isArray(row.supportedSettings)
              ? row.supportedSettings.filter((key): key is string => typeof key === 'string')
              : null;
            return {
              entryId: row.id,
              kind: kind.data,
              wire: wireSchema.parse(row.wire ?? provider.wire),
              servedName: row.servedName,
              preset: preset.success ? preset.data : null,
              supportedSettings: supported,
            };
          });
          const catalogue = await discovery.models({
            id: provider.id,
            keyed: provider.keyed,
            kind: kind.data,
            wire: wireSchema.parse(provider.wire),
            baseURL: provider.baseUrl,
          });
          for (const move of supportedMoves(entries, catalogue)) {
            await tx.modelEntry.update({
              where: { id: move.entryId },
              data: { supportedSettings: move.after ?? Prisma.DbNull },
            });
            const event = {
              eventId: randomUUID(),
              eventType: 'model_entry.supported_settings_changed',
              entityType: 'model_entry',
              entityId: move.entryId,
              changeRequestId: null,
              correlationId: null,
              userId: 'seed',
              occurredAt: new Date(),
              eventData: {
                providerId,
                entryId: move.entryId,
                before: move.before === null ? null : [...move.before],
                after: move.after,
              },
            };
            await appendEventIn(tx, streamForEvent(event), event);
            log.info(`  model entries: ${move.entryId} takes ${(move.after ?? []).join(', ')}`);
          }
        }
      },
      { maxWait: 120_000, timeout: 120_000 },
    );
  } catch (error) {
    log.warn(`  model entries: what the models take was not read: ${errorMessage(error)}`);
  }
}

// The provider, model entry and agent rows (`seed-agents.ts`).
async function seedAgents(): Promise<void> {
  await seedProvidersAndEntries();
  await seedSubscriptions();
  // Every agent row is keyed on its own fixed id (`seed-agents.ts`). `update`
  // on purpose, not `{}`: it brings a row seeded under older rules up to date —
  // a Null row from before the structured path carries no `nullScenario`, and a
  // structured activity on that row throws rather than guessing. A model row's
  // `update` restates its type and lineage as well, and every row's
  // `description`, so a re-profiled row never keeps describing its old model
  // (an operator's description edit on a seeded row does not survive a boot —
  // the header's trade-off). The budgets go in `create` only: an operator's
  // edit to them stands.
  for (const a of SEED_AGENTS) await upsertSeedAgent(db, a);
  log.info(
    `  agents: ${String(SEED_AGENTS.length)} rows — Null, System, a person, and Opus 5.5 ⇄ GPT-6.3 Astra, GPT-6.3 Astra low for the fast steps (per repository too where ${SUBSCRIPTION_ASSIGNMENTS_VAR} is on)`,
  );
}

// The Claude ⇄ GPT pairs on the governed repository
// (`subscription-chain-policy.ts`), where the environment switches them on.
// Enforced, unlike the global defaults: the table is the source, so a row that
// names another agent or other panel members — an earlier table's, or one the
// operator changed on the Activities page — is set back to the table's on every
// boot (four-subscription-pairs.md, review-panels 6.2). Rows the table does not
// name are left alone. The same switch lists the design consolidators and developer in the
// repository's `workflow.askPerson.activities`.
async function seedSubscriptionAssignments(repositoryId: string): Promise<void> {
  // eslint-disable-next-line security/detect-object-injection -- a literal constant
  if (!readSubscriptionAssignments(process.env[SUBSCRIPTION_ASSIGNMENTS_VAR])) {
    log.info(
      `  activity_agents: no subscription assignments (${SUBSCRIPTION_ASSIGNMENTS_VAR} off)`,
    );
    return;
  }
  const counts = { created: 0, changed: 0, unchanged: 0 };
  for (const row of subscriptionChainAssignments()) {
    counts[await setRepositoryAssignment(db, row, repositoryId)] += 1;
  }
  log.info(
    `  activity_agents: Claude ⇄ GPT on repository ${repositoryId} — ${String(counts.created)} created, ${String(counts.changed)} set back to the table, ${String(counts.unchanged)} unchanged`,
  );
  // The design consolidators and developer may ask the person: a union
  // on every boot; `workflow.askPerson.maxPerStep = 0` is the operator's off switch.
  const ask = await ensureAskPersonActivities(db, repositoryId, SUBSCRIPTION_ASK_PERSON_ACTIVITIES);
  log.info(
    `  setting_overrides: workflow.askPerson.activities on repository ${repositoryId} holds ${SUBSCRIPTION_ASK_PERSON_ACTIVITIES.join(', ')} (${ask})`,
  );
}

try {
  await main();
} catch (error: unknown) {
  log.error(error);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
