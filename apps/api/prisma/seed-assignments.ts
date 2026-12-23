// The seed's assignment writes: the global defaults it fills in
// (`src/agent-execution/core/assignments/global-default-policy.ts`), and the subscription
// table's rows on the governed repository
// (`src/agent-execution/core/assignments/subscription-chain-policy.ts`) with the ask setting
// the switch turns on beside them (mvp-rework 09), as the seed writes them on every boot. A module of its own so a spec can run them against
// Postgres (`test/e2e/agent-execution/seed-assignments.prisma.e2e.spec.ts`,
// `test/e2e/change-requests/l3-reviews-migration.prisma.e2e.spec.ts`); `seed.ts` hands them
// the seed's one transaction.

import type { Prisma } from '@prisma/client';

import type { ChainAssignment } from '../src/agent-execution/core/assignments/subscription-chain-policy.js';
import { MODEL_USE_SEED_ACTOR } from '../src/models/core/model-uses/catalog.js';
import { DISPATCH_STOP_AFTER } from '../src/platform/core/domain/settings/dispatcher.js';
import { ASK_PERSON_ACTIVITIES } from '../src/platform/core/domain/settings/workflow.js';
import {
  type SettingWriteTx,
  setOverrideInTx,
} from '../src/platform/infrastructure/data/prisma/PrismaSettingOverrides.js';

// What the write needs of a Prisma client: the seed's transaction, or a
// spec's.
export type AssignmentDb = Pick<
  Prisma.TransactionClient,
  'activityAgent' | 'activityAgentPanelMember'
>;

export type AssignmentWrite = 'created' | 'changed' | 'unchanged';

/**
 * A global default, filled in only where none exists: the global row for
 * `activityType` at `assuranceLevel` (null: every level) is created on
 * `agentId` when there is no such row, and an existing one is never changed —
 * whatever agent it names, null included. True when it created the row.
 *
 * So a default the policy stops naming does not leave a database by the seed:
 * a one-time data migration moves it (the L3 reviews, review-panels 6.2,
 * `20261010110000_l3_reviews_on_the_headless_reviewer`), and a later seed
 * keeps what that moved.
 */
export async function ensureGlobalAssignment(
  db: Pick<Prisma.TransactionClient, 'activityAgent'>,
  activityType: string,
  agentId: string,
  assuranceLevel: 1 | 2 | 3 | null = null,
): Promise<boolean> {
  const existing = await db.activityAgent.findFirst({
    where: { activityType, scopeLevel: 'global', scopeId: null, assuranceLevel },
  });
  if (existing) return false;
  await db.activityAgent.create({
    data: {
      activityType,
      agentId,
      scopeLevel: 'global',
      ...(assuranceLevel !== null && { assuranceLevel }),
    },
  });
  return true;
}

/**
 * The seed's every-level global fill: `ensureGlobalAssignment` for each activity the registry
 * still runs, on the agent the policy names for it. A dead type (`live: false`) gets none: no
 * step runs it, and a row filled in here would bring back on every boot what the migration that
 * retired it deleted (`20261017120000_retire_old_review_flow_activities`).
 */
export async function ensureGlobalDefaults(
  db: Pick<Prisma.TransactionClient, 'activityAgent'>,
  activities: readonly { activityType: string; live: boolean }[],
  defaultAgentFor: (activityType: string) => string,
): Promise<{ filled: number; kept: number }> {
  let filled = 0;
  let kept = 0;
  for (const a of activities) {
    if (!a.live) continue;
    const created = await ensureGlobalAssignment(
      db,
      a.activityType,
      defaultAgentFor(a.activityType),
    );
    if (created) filled += 1;
    else kept += 1;
  }
  return { filled, kept };
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b.at(i));
}

/**
 * A repository's assignment — every level's, or the one level the row names — made to be the table's row: its
 * agent — one agent, or a panel's consolidator — and its members in position
 * order, none for one agent (_plans/review-panels.md, 6.2).
 *
 * Compares `(agentId, ordered members)`. When either differs it sets the
 * agent and replaces every member with the table's, so a row the operator
 * changed on the Activities page, made a panel or unmade one, comes back to
 * the table's. When both match it writes nothing: the seed runs at every
 * container start under `set -euo pipefail`, and a second insert of a seat
 * would break the members' unique keys and stop api and worker.
 *
 * Run it inside one transaction (the seed's): the members' delete and insert
 * land together or not at all.
 */
export async function setRepositoryAssignment(
  db: AssignmentDb,
  row: ChainAssignment,
  repositoryId: string,
): Promise<AssignmentWrite> {
  const existing = await db.activityAgent.findFirst({
    where: {
      activityType: row.activityType,
      scopeLevel: 'repository',
      scopeId: repositoryId,
      assuranceLevel: row.assuranceLevel ?? null,
    },
    include: { panelMembers: { orderBy: { position: 'asc' }, select: { agentId: true } } },
  });
  const seats = row.members.map((agentId, position) => ({ position, agentId }));
  const panelMembers = seats.length > 0 ? { panelMembers: { create: seats } } : {};
  if (existing === null) {
    await db.activityAgent.create({
      data: {
        activityType: row.activityType,
        agentId: row.agentId,
        scopeLevel: 'repository',
        scopeId: repositoryId,
        repositoryId,
        ...(row.assuranceLevel !== undefined && { assuranceLevel: row.assuranceLevel }),
        ...panelMembers,
      },
    });
    return 'created';
  }
  const members = existing.panelMembers.map((member) => member.agentId);
  if (existing.agentId === row.agentId && sameOrder(members, row.members)) return 'unchanged';
  await db.activityAgentPanelMember.deleteMany({ where: { activityAgentId: existing.id } });
  await db.activityAgent.update({
    where: { id: existing.id },
    data: { agentId: row.agentId, ...panelMembers },
  });
  return 'changed';
}

/**
 * The ask setting on the governed repository, where the subscription switch is on
 * (_plans/mvp-rework/09-design-panel.md, "Assignments, seed, settings"): the repository-scope
 * `workflow.askPerson.activities` holds every type in `types` — the design consolidators and developer —
 * after every boot. Enforced as a union, like the rows the subscription table names: a type the
 * operator listed beside them stays, a required type they took out comes back on the next boot.
 * `workflow.askPerson.maxPerStep = 0` stays the operator's off switch; the seed never writes it.
 *
 * Written as the Settings page writes, with its history line (`setOverrideInTx`), by `seed`.
 * Run it in the seed's one transaction.
 */
export async function ensureAskPersonActivities(
  db: SettingWriteTx,
  repositoryId: string,
  types: readonly string[],
): Promise<AssignmentWrite> {
  const key = ASK_PERSON_ACTIVITIES.key;
  const row = await db.settingOverride.findFirst({
    where: { key, scopeLevel: 'repository', scopeId: repositoryId },
  });
  const listed = Array.isArray(row?.value)
    ? row.value.filter((v): v is string => typeof v === 'string')
    : [];
  const union = [...listed, ...types.filter((type) => !listed.includes(type))];
  if (row !== null && union.length === listed.length) return 'unchanged';
  await setOverrideInTx(
    db,
    key,
    { level: 'repository', id: repositoryId },
    union,
    MODEL_USE_SEED_ACTOR,
  );
  return row === null ? 'created' : 'changed';
}

// rogo-mvp's stop point (_plans/dispatcher-keeps-work-moving.md 6.1): its change requests stop after
// their detailed design's review, so a design is never paused mid-way and overlapping work is held
// at the release instead. Create-only: once the row exists, `dispatcher.stopAfter` at the
// repository is the operator's, whatever it says.
export async function ensureStopPoint(
  db: SettingWriteTx,
  repositoryId: string,
): Promise<AssignmentWrite> {
  const key = DISPATCH_STOP_AFTER.key;
  const row = await db.settingOverride.findFirst({
    where: { key, scopeLevel: 'repository', scopeId: repositoryId },
  });
  if (row !== null) return 'unchanged';
  await setOverrideInTx(
    db,
    key,
    { level: 'repository', id: repositoryId },
    DISPATCH_STOP_AFTER.default,
    MODEL_USE_SEED_ACTOR,
  );
  return 'created';
}
