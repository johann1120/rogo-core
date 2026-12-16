// "What is in force at scope X, for every activity type at once" — the
// Execution page's one call (admin-ui-execution-and-defaults Phase 0).
//
// `IEffectiveAgentResolver` (EffectiveAgentResolver.port.ts) answers this for
// ONE activity type and mandates a `repositoryId`, so it only cleanly covers
// `repository` and `change_request` scope. This composes the same building
// block that resolver is built on — `pickAtLevel`, the one precedence rule
// between rows at a level — over a chain built for ANY scope level,
// including `global` / `client` / `customer`, which have no repository at
// all. One bulk query (`listByScopeRefs`) answers every activity type at
// once instead of one resolver call per type.

import { liveActivityTypes } from '../../../change-requests/core/activities/activity-types.js';
import type { ActivityStage } from '../../../change-requests/core/activities/definition.js';
import { ASSURANCE_LEVELS } from '../../../change-requests/core/domain/assurance-level.js';
import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getClientService } from '../../../organization/core/ports/ClientService.port.js';
import { getCustomerService } from '../../../organization/core/ports/CustomerService.port.js';
import { getProductService } from '../../../organization/core/ports/ProductService.port.js';
import { getProjectService } from '../../../organization/core/ports/ProjectService.port.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type {
  ActivityAgent,
  AssignmentLevel,
  ScopeLevel,
} from '../../../shared/core/domain/types.js';
import {
  getActivityAssignmentService,
  type ScopeRef,
} from '../ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../ports/AgentService.port.js';
import { pickAtLevel } from './pick-at-level.js';
import { toldAssuranceLevel } from './resolve-for-change-request.js';

export interface EffectiveAssignment {
  // The winning row's own id — "Clear this override" deletes by id, and only
  // shows when `from === scope`, so IDs-only still needs to carry this one.
  id: string;
  // null = the row explicitly skips (no agent), or names an agent that no
  // longer exists — NOT the same as the row not existing at all. `id`/`from`
  // still say which row is in force and where, so clearing an explicit skip
  // keeps working.
  agentId: string | null;
  from: ScopeLevel;
  // The row's review-panel members, in order (_plans/review-panels.md, 2.2):
  // empty for a single agent, and whenever `agentId` reads null — a row nobody
  // runs has no panel either. With members, `agentId` is the consolidator.
  panelMemberIds: string[];
}

// What is in force AT one assurance level, when that is a DIFFERENT row from
// the every-level winner (five-signal-design-triage Phase 3). `effective` is
// null on the same terms as the base row's: a row that explicitly skips still
// reports non-null.
export interface LevelledAssignment {
  level: AssignmentLevel;
  effective: EffectiveAssignment | null;
}

export interface EffectiveRow {
  activityType: string;
  stage: ActivityStage;
  effective: EffectiveAssignment | null;
  // The levels whose winner differs from `effective` — empty for the steps
  // that run the same agent whatever the triage resolves, which is most of
  // them. See `levelVariants`.
  levels: LevelledAssignment[];
}

export interface EffectiveForScopeResult {
  chain: ScopeLevel[];
  // The level the CR's triage resolved, when the scope IS a change request
  // and the triage has run. null everywhere else — at a scope above a CR
  // there is no level yet, which is exactly why `levels` exists there.
  toldLevel: AssignmentLevel | null;
  rows: EffectiveRow[];
}

// The ordered scope chain for a requested scope, most specific first,
// always ending in `global`. null = the named scope entity does not exist.
// One helper per level keeps this a plain dispatch — the existence checks
// and org-path walks live in the helpers, not here.
export async function chainForScope(
  scopeLevel: ScopeLevel,
  scopeId: string | null,
): Promise<ScopeRef[] | null> {
  switch (scopeLevel) {
    case 'global': {
      return [{ scopeLevel: 'global', scopeId: null }];
    }
    case 'client': {
      return scopeId === null ? null : chainForClient(scopeId);
    }
    case 'customer': {
      return scopeId === null ? null : chainForCustomer(scopeId);
    }
    case 'repository': {
      return scopeId === null ? null : chainForRepository(scopeId);
    }
    case 'change_request': {
      return scopeId === null ? null : chainForChangeRequest(scopeId);
    }
  }
}

async function chainForClient(clientId: string): Promise<ScopeRef[] | null> {
  const client = await getClientService().findById(clientId);
  if (!client) return null;
  return [
    { scopeLevel: 'client', scopeId: clientId },
    { scopeLevel: 'global', scopeId: null },
  ];
}

async function chainForCustomer(customerId: string): Promise<ScopeRef[] | null> {
  const customer = await getCustomerService().findById(customerId);
  if (!customer) return null;
  return [
    { scopeLevel: 'customer', scopeId: customerId },
    { scopeLevel: 'client', scopeId: customer.clientId },
    { scopeLevel: 'global', scopeId: null },
  ];
}

async function chainForRepository(repositoryId: string): Promise<ScopeRef[] | null> {
  const above = await chainAboveRepository(repositoryId);
  if (!above) return null;
  return [{ scopeLevel: 'repository', scopeId: repositoryId }, ...above];
}

async function chainForChangeRequest(changeRequestId: string): Promise<ScopeRef[] | null> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) return null;
  const above = await chainAboveRepository(cr.repositoryId);
  if (!above) return null;
  return [
    { scopeLevel: 'change_request', scopeId: changeRequestId },
    { scopeLevel: 'repository', scopeId: cr.repositoryId },
    ...above,
  ];
}

// customer → client → global above a repository. Walks
// Repository.projectId → Project.productId → Product.customerId →
// Customer.clientId, the same org path `listForRepository` walks — there is
// no direct Repository → Customer/Client port.
async function chainAboveRepository(repositoryId: string): Promise<ScopeRef[] | null> {
  const repo = await getRepositoryService().findById(repositoryId);
  if (!repo) return null;
  const project = await getProjectService().findById(repo.projectId);
  if (!project) return null;
  const product = await getProductService().findById(project.productId);
  if (!product) return null;
  const customer = await getCustomerService().findById(product.customerId);
  if (!customer) return null;
  return [
    { scopeLevel: 'customer', scopeId: customer.id },
    { scopeLevel: 'client', scopeId: customer.clientId },
    { scopeLevel: 'global', scopeId: null },
  ];
}

// One row per LIVE activity type: what is in force at this scope, and where
// it came from. null = the scope entity itself does not exist.
export async function resolveEffectiveForScope(
  scopeLevel: ScopeLevel,
  scopeId: string | null,
): Promise<EffectiveForScopeResult | null> {
  const chainRefs = await chainForScope(scopeLevel, scopeId);
  if (!chainRefs) return null;

  // The told assurance level joins the cascade only when the scope itself IS a
  // change request — the one place `resolveAssignmentForChangeRequest` folds
  // it in today (five-signal-design-triage Phase 3).
  const level =
    scopeLevel === 'change_request' && scopeId !== null
      ? await toldAssuranceLevel(scopeId)
      : undefined;

  const allRows = await getActivityAssignmentService().listByScopeRefs(chainRefs);
  const byType = new Map<string, ActivityAgent[]>();
  for (const row of allRows) {
    const forType = byType.get(row.activityType);
    if (forType) forType.push(row);
    else byType.set(row.activityType, [row]);
  }

  const rows: EffectiveRow[] = [];
  for (const def of liveActivityTypes()) {
    const forType = byType.get(def.type) ?? [];
    const picked = pickAlongChain(forType, chainRefs, level);
    const effective = picked ? await resolveEffectiveAssignment(picked) : null;
    // Only where no level has been told. Once the triage has spoken there is
    // ONE answer for this CR and `effective` already is it — listing the
    // other two as if they were live would misreport the step.
    const levels = level === undefined ? await levelVariants(forType, chainRefs, picked) : [];
    rows.push({ activityType: def.type, stage: def.stage, effective, levels });
  }

  return { chain: chainRefs.map((ref) => ref.scopeLevel), toldLevel: level ?? null, rows };
}

// What would be in force at each assurance level, for the levels that resolve
// to a different ROW than the every-level winner.
//
// Computed with `pickAlongChain` — the same function the base row and the
// executor's resolver both go through — so the table shows what will actually
// run rather than a second, drifting implementation of precedence. The
// comparison is on row ID and not on the agent: two rows naming the same agent
// are still two rows, and an operator clearing one needs to see it.
async function levelVariants(
  rowsForType: readonly ActivityAgent[],
  chainRefs: readonly ScopeRef[],
  base: ActivityAgent | null,
): Promise<LevelledAssignment[]> {
  const variants: LevelledAssignment[] = [];
  for (const level of ASSURANCE_LEVELS) {
    const picked = pickAlongChain(rowsForType, chainRefs, level);
    if ((picked?.id ?? null) === (base?.id ?? null)) continue;
    variants.push({
      level,
      effective: picked ? await resolveEffectiveAssignment(picked) : null,
    });
  }
  return variants;
}

// The row in force along a chain (most specific scope first): at each scope
// `pickAtLevel`, the first scope with a match wins. Exported for the L3 family
// rule (`family-rule-check.ts`), which resolves a producer's row at a validator
// row's own scope the same way.
export function pickAlongChain(
  rowsForType: readonly ActivityAgent[],
  chainRefs: readonly ScopeRef[],
  level?: AssignmentLevel,
): ActivityAgent | null {
  for (const ref of chainRefs) {
    const atLevel = rowsForType.filter(
      (row) => row.scopeLevel === ref.scopeLevel && row.scopeId === ref.scopeId,
    );
    const match = pickAtLevel(atLevel, level);
    if (match) return match;
  }
  return null;
}

// Always resolves — the row EXISTS (the caller already picked it), so `id`
// and `from` are always real, even when nobody runs it: an explicit skip
// (`agentId: null`) or a reference to a since-deleted agent both read as
// `agentId: null` here, never as an absent row. Exported so the existing
// `/resolve` route (ONE activity type, via `IEffectiveAgentResolver`) can
// report the same shape without a second implementation.
export async function resolveEffectiveAssignment(
  assignment: ActivityAgent,
): Promise<EffectiveAssignment> {
  const agent =
    assignment.agentId === null ? null : await getAgentService().findById(assignment.agentId);
  if (!agent) {
    return { id: assignment.id, agentId: null, from: assignment.scopeLevel, panelMemberIds: [] };
  }
  return {
    id: assignment.id,
    agentId: agent.id,
    from: assignment.scopeLevel,
    panelMemberIds: [...assignment.panelMemberIds],
  };
}

// One activity type's agent at customer scope (_plans/target-chat-and-attachments.md, 3.3): the
// precedence the Execution page shows there — customer, then client, then global, the every-level
// row at each — for a step with no repository (target chat). null when the customer does not
// exist or no row is in force; `agentId` null when the row in force skips the step or names an
// agent that is gone. `ResolveAgentInput` and the effective resolvers are not touched.
export async function resolveAgentForCustomer(
  activityType: string,
  customerId: string,
): Promise<EffectiveAssignment | null> {
  const chainRefs = await chainForScope('customer', customerId);
  if (!chainRefs) return null;
  const all = await getActivityAssignmentService().listByScopeRefs(chainRefs);
  const rows = all.filter((row) => row.activityType === activityType);
  // No level is told at customer scope: the every-level row at each.
  const picked = pickAlongChain(rows, chainRefs);
  return picked ? resolveEffectiveAssignment(picked) : null;
}
