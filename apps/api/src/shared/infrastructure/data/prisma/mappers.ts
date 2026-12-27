// Row → domain mappers. Each one peels Prisma's Json type into the
// Record<string, unknown> the domain advertises.

import type { Prisma } from '@prisma/client';

import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import type {
  Effort,
  HarnessId,
  Mode,
  ProfileAuthMode,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  type AgentEntryLabel,
  disabledReasonOf,
} from '../../../../agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import { parseSubscriptionLinks } from '../../../../models/core/domain/subscriptions/chain.js';
import type { Carried } from '../../../../work-tracking/core/domain/carried.js';
import type {
  Activity,
  ActivityAgent,
  Agent,
  ChangeRequest,
  Client,
  Customer,
  Product,
  Project,
  Repository,
  ScopeLevel,
} from '../../../core/domain/types.js';
import { isAssignmentLevel, isAssignmentSource } from '../../../core/domain/types.js';

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' ? (value as JsonRecord) : {};
}

export function mapClient(row: {
  id: string;
  name: string;
  description: string | null;
  settings: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Client {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    settings: asRecord(row.settings),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapCustomer(row: {
  id: string;
  clientId: string;
  name: string;
  description: string | null;
  settings: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Customer {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    description: row.description,
    settings: asRecord(row.settings),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapProduct(row: {
  id: string;
  customerId: string;
  name: string;
  description: string | null;
  settings: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Product {
  return {
    id: row.id,
    customerId: row.customerId,
    name: row.name,
    description: row.description,
    settings: asRecord(row.settings),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapProject(row: {
  id: string;
  productId: string;
  name: string;
  description: string | null;
  settings: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Project {
  return {
    id: row.id,
    productId: row.productId,
    name: row.name,
    description: row.description,
    settings: asRecord(row.settings),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRepository(row: {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  repoUrl: string;
  defaultBranch: string;
  clonePath: string | null;
  settings: unknown;
  allowDirectMerge: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Repository {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    repoUrl: row.repoUrl,
    defaultBranch: row.defaultBranch,
    clonePath: row.clonePath,
    settings: asRecord(row.settings),
    allowDirectMerge: row.allowDirectMerge,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// The model word of the computed name is the row's model entry's label, on
// the entry's provider (`row.modelEntry`, joined by the caller with
// `AGENT_ENTRY_SELECT`). A row with no entry is named from its model id.
export function mapAgent(row: {
  id: string;
  description: string | null;
  type: string;
  family: string | null;
  harness: string;
  model: string | null;
  mode: string | null;
  effort: string | null;
  fast?: boolean;
  maxBudgetUsd: unknown;
  taskBudgetTokens: number | null;
  permissionMode: string | null;
  authMode: string | null;
  contextWindow: number | null;
  modelEntryId?: string | null;
  fallbackEntryIds?: readonly string[];
  subscriptionFallbacks?: unknown;
  modelEntry?: AgentEntryLabel | null;
  configuration: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Agent {
  const modelLabel = row.modelEntry?.label ?? null;
  const subscriptionFallbacks = parseSubscriptionLinks(row.subscriptionFallbacks);
  return {
    id: row.id,
    // Computed from the row's own attributes plus its entry's provider and
    // label — see `core/domain/agent-name.ts`. Never a stored column.
    name: computeAgentName({
      ...row,
      modelLabel,
      modelProvider: row.modelEntry?.providerId ?? null,
      subscriptionFallbacks,
    }),
    description: row.description,
    type: row.type,
    family: row.family,
    harness: row.harness as HarnessId,
    model: row.model,
    modelEntryId: row.modelEntryId ?? null,
    fallbackEntryIds: row.fallbackEntryIds ?? [],
    subscriptionFallbacks,
    modelLabel,
    disabledReason: disabledReasonOf(row.modelEntry),
    mode: row.mode as Mode | null,
    effort: row.effort as Effort | null,
    fast: row.fast ?? false,
    maxBudgetUsd: row.maxBudgetUsd === null ? null : Number(row.maxBudgetUsd),
    taskBudgetTokens: row.taskBudgetTokens,
    permissionMode: row.permissionMode,
    authMode: row.authMode as ProfileAuthMode | null,
    contextWindow: row.contextWindow,
    configuration: asRecord(row.configuration),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// `structuredContract` is `string | null` in the domain — `undefined` is not a
// third state, it means the generated Prisma client predates the
// `structured_contract` column and is silently dropping it. Left alone that
// `undefined` sails past every `!== null` guard into
// `getStructuredContract(undefined)`, and past every `== null` guard as "this
// is a legacy prose activity" — which downgrades a contract step to the prose
// path and lets a design step succeed having produced no design. Fail here,
// naming the fix, rather than anywhere downstream.
//
// The parameter is optional on purpose: the type says the field is always
// there, and the whole point of this guard is that a stale client makes the
// type a lie. A non-optional parameter would let the compiler erase the check.
function requireStructuredContract(row: {
  activityType: string;
  structuredContract?: string | null;
}): string | null {
  if (row.structuredContract === undefined) {
    throw new Error(
      `Activity "${row.activityType}" came back without a structuredContract field. ` +
        `The generated Prisma client is behind the schema — run \`prisma generate\` ` +
        `(in the api container too) and restart.`,
    );
  }
  return row.structuredContract;
}

export function mapActivity(row: {
  activityType: string;
  displayName: string;
  description: string | null;
  mode: string;
  role: string;
  outputShape: string;
  contextRequirements: unknown;
  structuredContract: string | null;
  promptTemplatePath: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
}): Activity {
  return {
    activityType: row.activityType,
    displayName: row.displayName,
    description: row.description,
    mode: row.mode,
    role: row.role,
    outputShape: row.outputShape,
    contextRequirements: asRecord(row.contextRequirements),
    structuredContract: requireStructuredContract(row),
    promptTemplatePath: row.promptTemplatePath,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export function mapChangeRequest(row: {
  id: string;
  repositoryId: string;
  crNumber: number;
  slug: string;
  title: string;
  description: string | null;
  status: string;
  kind: string | null;
  targetBranch: string;
  autoMerge: boolean;
  featureBranchName: string | null;
  worktreePath: string | null;
  prUrl: string | null;
  createdBy: string | null;
  metadata?: unknown;
  requirements?: string | null;
  originKey?: string | null;
  briefSha?: string | null;
  baseSha?: string | null;
  startedBy?: string | null;
  carried?: unknown;
  // The stop point (_plans/mvp-rework/10-cr-orchestration.md).
  stopAfter?: string | null;
  stoppedAt?: Date | null;
  releasedBy?: string | null;
  releasedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  revision: number;
}): ChangeRequest {
  const metadata =
    row.metadata !== null && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : undefined;
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    crNumber: row.crNumber,
    slug: row.slug,
    title: row.title,
    description: row.description,
    status: row.status,
    kind: row.kind,
    targetBranch: row.targetBranch,
    autoMerge: row.autoMerge,
    featureBranchName: row.featureBranchName,
    worktreePath: row.worktreePath,
    prUrl: row.prUrl,
    createdBy: row.createdBy,
    ...(metadata !== undefined && { metadata }),
    ...(row.requirements !== undefined && { requirements: row.requirements }),
    ...(row.originKey !== undefined && { originKey: row.originKey }),
    ...(row.briefSha !== undefined && { briefSha: row.briefSha }),
    ...(row.baseSha !== undefined && { baseSha: row.baseSha }),
    ...(row.startedBy !== undefined && { startedBy: row.startedBy }),
    // Written only by start, from `Carried`.
    ...(row.carried !== undefined && { carried: row.carried as Carried | null }),
    // Its stop point: the release service, `recover_cr` and the page read it off the row.
    ...(row.stopAfter !== undefined && { stopAfter: row.stopAfter }),
    ...(row.stoppedAt !== undefined && { stoppedAt: row.stoppedAt }),
    ...(row.releasedBy !== undefined && { releasedBy: row.releasedBy }),
    ...(row.releasedAt !== undefined && { releasedAt: row.releasedAt }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revision: row.revision,
  };
}

// What every `activity_agents` read includes, so a row maps with its panel
// members in order (_plans/review-panels.md, 2.2).
export const WITH_PANEL_MEMBERS = {
  panelMembers: { orderBy: { position: 'asc' } },
} as const satisfies Prisma.ActivityAgentInclude;

export function mapActivityAgent(row: {
  id: string;
  activityType: string;
  agentId: string | null;
  scopeLevel: string;
  scopeId: string | null;
  assuranceLevel: number | null;
  source: string;
  clientId: string | null;
  customerId: string | null;
  repositoryId: string | null;
  changeRequestId: string | null;
  createdAt: Date;
  updatedAt: Date;
  // Required: a read that forgot `WITH_PANEL_MEMBERS` does not compile, rather
  // than mapping a panel as a single agent.
  panelMembers: readonly { agentId: string; position: number }[];
}): ActivityAgent {
  return {
    id: row.id,
    activityType: row.activityType,
    // A value outside the vocabulary is a row nothing can address — read as
    // the every-level row rather than crash the resolver on a stray write.
    assuranceLevel: isAssignmentLevel(row.assuranceLevel) ? row.assuranceLevel : null,
    // Same defensive read as the level — a stray value reads as the default
    // rather than crashing the resolver.
    source: isAssignmentSource(row.source) ? row.source : 'operator',
    agentId: row.agentId,
    scopeLevel: row.scopeLevel as ScopeLevel,
    scopeId: row.scopeId,
    clientId: row.clientId,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    changeRequestId: row.changeRequestId,
    panelMemberIds: row.panelMembers
      .toSorted((a, b) => a.position - b.position)
      .map((member) => member.agentId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
