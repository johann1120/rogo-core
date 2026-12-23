import {
  effectiveAssignmentsQuerySchema,
  idParamSchema,
  resolveAssignmentParamsSchema,
  resolveAssignmentQuerySchema,
  type UpsertActivityAssignmentBody,
  upsertActivityAssignmentBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { activityTypeDefinition } from '../../../change-requests/core/activities/activity-types.js';
import { newPanelRefusal } from '../../../change-requests/core/activities/review-panel.js';
import {
  type AgentIdentity,
  agentIdentityOf,
} from '../../../change-requests/core/domain/independence.js';
import { env } from '../../../env.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import type { ScopeLevel } from '../../../shared/core/domain/types.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { serialiseActivityAgent } from '../../../shared/features/_shared/serialise.js';
import {
  familyRuleSourceFromPorts,
  independenceBreak,
} from '../../core/assignments/family-rule-check.js';
import { unassignedGlobalActivityTypes } from '../../core/assignments/global-coverage.js';
import {
  globalDefaultPolicy,
  readDefaultHarness,
} from '../../core/assignments/global-default-policy.js';
import {
  resolveEffectiveAssignment,
  resolveEffectiveForScope,
} from '../../core/assignments/resolve-effective-for-scope.js';
import { resolveAssignmentForChangeRequest } from '../../core/assignments/resolve-for-change-request.js';
import { agentConfigForAssignment } from '../../core/domain/mapAgentToConfig.js';
import { getActivityAssignmentService } from '../../core/ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../../core/ports/AgentService.port.js';
import { getEffectiveAgentResolver } from '../../core/ports/EffectiveAgentResolver.port.js';

export const activityAssignmentsRouter: ExpressRouter = Router();

// An activity worked only as a hosted session or headless (`hostedOnly`, e.g.
// change request intake) cannot be given to a person's own editor: 422, named,
// rather than a step that could never deliver.
async function refuseEditorForHostedOnly(
  activityType: string,
  agentId: string | null,
): Promise<void> {
  if (agentId === null || activityTypeDefinition(activityType)?.hostedOnly !== true) return;
  const agent = await getAgentService().findById(agentId);
  if (agent === null) return;
  if (agentConfigForAssignment(agent).mode !== 'user_session') return;
  throw new HttpError(
    422,
    'USER_SESSION_NOT_ALLOWED',
    `${activityType} runs as a hosted session or headless — it cannot be worked from an editor`,
  );
}

// A row with panel members (_plans/review-panels.md, 2.4): every member and
// the consolidator must exist (404, nothing written), and the panel must be
// one `newPanelRefusal` lets through — 422 `PANEL_REFUSED`, naming the rule.
// A review takes no new panel, by its contract's capabilities
// (obligation-list-review-and-scoped-revision 1.4). A row without members is
// one agent and is not a panel's business.
async function refuseBadPanel(
  activityType: string,
  agentId: string | null,
  memberIds: readonly string[],
): Promise<void> {
  if (memberIds.length === 0) return;
  const members: AgentIdentity[] = [];
  for (const id of memberIds) members.push(await existingAgentIdentity(id));
  const consolidator = agentId === null ? null : await existingAgentIdentity(agentId);
  const refusal = newPanelRefusal(activityType, consolidator, members);
  if (refusal !== null) throw new HttpError(422, 'PANEL_REFUSED', refusal);
}

async function existingAgentIdentity(id: string): Promise<AgentIdentity> {
  const agent = await getAgentService().findById(id);
  if (agent === null) throw notFound('Agent', id);
  return agentIdentityOf(agent);
}

// The independence policy on save (_plans/review-independence-setting.md): a reviewer row that
// breaks what the policy at its scope demands — the family rule under `family`, a seat on its
// producer's panel under `agent` or `family` — is refused with the reason the UI shows
// (`FAMILY_RULE`, `PANEL_SEAT`). A row the policy does not judge, or cannot (no producer, no
// agent), goes through — and so does a change-request pin: it is not a configured row.
// `same_agent` and `unknown_family` stay run-time matters.
async function refuseIndependenceBreak(
  body: UpsertActivityAssignmentBody,
  memberIds: readonly string[],
): Promise<void> {
  const found = await independenceBreak(
    {
      activityType: body.activityType,
      scopeLevel: body.scopeLevel,
      scopeId: body.scopeId,
      assuranceLevel: body.assuranceLevel ?? null,
      agentId: body.agentId,
      panelMemberIds: memberIds,
    },
    familyRuleSourceFromPorts(),
  );
  if (found !== null) throw new HttpError(422, found.code, found.reason);
}

activityAssignmentsRouter.get('/by-repository/:repositoryId', async (req, res) => {
  const repositoryId = req.params.repositoryId;
  const repo = await getRepositoryService().findById(repositoryId);
  if (!repo) throw notFound('Repository', repositoryId);
  const rows = await getActivityAssignmentService().listForRepository(repositoryId);
  res.json({ data: rows.map((row) => serialiseActivityAgent(row)) });
});

// "What is in force at this scope, for every live activity type" — the
// Execution page's one call (admin-ui-execution-and-defaults Phase 0).
// Declared as a literal path segment, so route order relative to
// `/resolve/:repositoryId/:activityType` doesn't matter.
activityAssignmentsRouter.get(
  '/effective',
  validate({ query: effectiveAssignmentsQuerySchema }),
  async (req, res) => {
    const { scopeLevel, scopeId } = req.query as { scopeLevel: ScopeLevel; scopeId?: string };
    const resolved = await resolveEffectiveForScope(scopeLevel, scopeId ?? null);
    if (!resolved) throw notFound(scopeLevel, scopeId ?? 'global');
    res.json({
      data: resolved.rows.map((row) => ({
        ...row,
        chain: resolved.chain,
        toldAssuranceLevel: resolved.toldLevel,
      })),
    });
  },
);

// "Apply the default policy" at global scope — the one action that makes a
// `down` system correctable (`_plans/system-processing-status.md` Phase 2).
// The `assignments.global` readiness check names up to 29 activities with no
// global row; a fix link into a page that upserts one row per `PUT` is not a
// fix, so this writes every missing one in a single call.
//
// Only ever FILLS a gap: an activity that already has a global row is left
// exactly as it is, whoever wrote it. Same policy the seed applies in dev and
// test (`core/assignments/global-default-policy.ts`), so a hand-fixed prod and
// a freshly seeded dev end up with the same defaults.
activityAssignmentsRouter.post('/apply-global-defaults', async (_req, res) => {
  const service = getActivityAssignmentService();
  const existing = await service.listByScopeRefs([{ scopeLevel: 'global', scopeId: null }]);
  const policy = globalDefaultPolicy(
    readDefaultHarness(env.ROGO_DEFAULT_HARNESS),
    env.ROGO_ASK_MODEL,
  );

  const created: string[] = [];
  for (const activityType of unassignedGlobalActivityTypes(existing)) {
    await service.upsert({
      activityType,
      agentId: policy.defaultAgentFor(activityType),
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: null,
    });
    created.push(activityType);
  }

  // The level-keyed rows the policy also declares (today: the escalated
  // architect on the rig). Not coverage — `unassignedGlobalActivityTypes`
  // ignores them — but part of "the default policy", so applied on the same
  // fill-only terms.
  for (const row of policy.levelledDefaults) {
    const present = existing.some(
      (r) => r.activityType === row.activityType && r.assuranceLevel === row.assuranceLevel,
    );
    if (present) continue;
    await service.upsert({
      activityType: row.activityType,
      agentId: row.agentId,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: row.assuranceLevel,
    });
    created.push(`${row.activityType}@L${String(row.assuranceLevel)}`);
  }

  res.json({ data: { created, keptExisting: existing.length } });
});

export async function setActivityAssignment(body: UpsertActivityAssignmentBody) {
  // A PUT replaces the row: absent or [] members means one agent, and
  // clears any panel the row had.
  const panelMemberIds = body.panelMemberIds ?? [];
  await refuseEditorForHostedOnly(body.activityType, body.agentId);
  await refuseBadPanel(body.activityType, body.agentId, panelMemberIds);
  await refuseIndependenceBreak(body, panelMemberIds);
  const row = await getActivityAssignmentService().upsert({ ...body, panelMemberIds });
  return serialiseActivityAgent(row);
}

activityAssignmentsRouter.put(
  '/',
  validate({ body: upsertActivityAssignmentBodySchema }),
  async (req, res) => {
    res.status(200).json({ data: await setActivityAssignment(req.body) });
  },
);

activityAssignmentsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  await getActivityAssignmentService().delete(id);
  res.status(204).send();
});

activityAssignmentsRouter.get(
  '/resolve/:repositoryId/:activityType',
  validate({
    params: resolveAssignmentParamsSchema,
    query: resolveAssignmentQuerySchema,
  }),
  async (req, res) => {
    const { repositoryId, activityType } = req.params as {
      repositoryId: string;
      activityType: string;
    };
    const { changeRequestId } = req.query as { changeRequestId?: string };
    const repo = await getRepositoryService().findById(repositoryId);
    if (!repo) throw notFound('Repository', repositoryId);

    // With a CR the told assurance level joins the cascade (Phase 3); without
    // one only every-level rows apply.
    const resolved =
      changeRequestId === undefined
        ? await getEffectiveAgentResolver().resolve({ activityType, repositoryId })
        : await resolveAssignmentForChangeRequest({ activityType, repositoryId, changeRequestId });
    if (!resolved) {
      res.json({ data: null });
      return;
    }
    res.json({
      data: {
        assignment: serialiseActivityAgent(resolved.assignment),
        resolvedFrom: resolved.resolvedFrom,
        effective: await resolveEffectiveAssignment(resolved.assignment),
      },
    });
  },
);
