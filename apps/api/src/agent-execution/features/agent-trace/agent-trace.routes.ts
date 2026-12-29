// G1 read surface for the per-turn agent trace (agent_turns), the AI-facing
// twin of the CR snapshot. Mounted behind the healthAuth machine secret BEFORE
// the Auth0 JWT (see server.ts) because it exposes captured agent activity;
// every read is tenant-gated + audited (G7) via authorizeTraceAccess.

import { idParamSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { getLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { AGENT_TRACE_RETENTION_DAYS } from '../../../platform/core/domain/settings/traces.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { questionTraceOwnerId } from '../../../shared/core/domain/question-history.js';
import { scrubValue } from '../../core/domain/agent-trace-redaction.js';
import { getAgentTraceRepository } from '../../core/ports/AgentTraceRepository.port.js';

import { authorizeTraceAccess } from './tenant-access.js';
import { DEFAULT_CR_TURN_LIMIT, requireCr, turnsOf } from './turns.js';

export async function toolCallsOf(changeRequestId: string, activityRecordId: string) {
  await requireCr(changeRequestId);
  const turns = await getAgentTraceRepository().listTurnsForActivity(activityRecordId);
  getLogger().info(
    { changeRequestId, activityRecordId, action: 'list_activity_tool_calls' },
    'agent_trace.access',
  );
  return {
    // An activity record id is addressed through its CR; a record of
    // another CR reads as no turns, never as that CR's calls.
    turns: turns
      .filter((turn) => turn.changeRequestId === changeRequestId)
      .map((turn) => ({
        agentSessionId: turn.agentSessionId,
        turnIndex: turn.turnIndex,
        startedAt: turn.startedAt,
        toolCalls: turn.toolCalls.map((call) => ({
          name: call.name,
          input: call.input,
          ...(call.isError !== undefined && { isError: call.isError }),
        })),
      })),
  };
}

export const agentTraceRouter: ExpressRouter = Router();

// All turns captured for a CR (across its activities), oldest first.
agentTraceRouter.get('/:id/turns', validate({ params: idParamSchema }), async (req, res, next) => {
  try {
    const { id } = req.params as { id: string };
    await requireCr(id);
    const scope = await authorizeTraceAccess(id, 'list_cr_turns', req);
    const rawLimit = req.query['limit'];
    const limit = typeof rawLimit === 'string' ? Number.parseInt(rawLimit, 10) : Number.NaN;
    // turnsOf checks the CR again: one more read, so the 404 still comes
    // before the tenant gate and the gate before any turn is read.
    const turns = await turnsOf(id, { limit });
    res.json({
      data: { tenant: { clientId: scope.clientId, customerId: scope.customerId }, turns },
    });
  } catch (error) {
    next(error);
  }
});

// Turns for a single activity record.
agentTraceRouter.get(
  '/:id/activities/:activityRecordId/turns',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id, activityRecordId } = req.params as { id: string; activityRecordId: string };
      await requireCr(id);
      await authorizeTraceAccess(id, 'list_activity_turns', req);
      const turns = await getAgentTraceRepository().listTurnsForActivity(activityRecordId);
      res.json({ data: { turns } });
    } catch (error) {
      next(error);
    }
  },
);

// G7 audited export — the full captured trace bundle for a CR. Same gate; the
// access audit line records action=export so an export is distinguishable from
// a read in the audit trail.
agentTraceRouter.get('/:id/export', validate({ params: idParamSchema }), async (req, res, next) => {
  try {
    const { id } = req.params as { id: string };
    await requireCr(id);
    const scope = await authorizeTraceAccess(id, 'export', req);
    const turns = await getAgentTraceRepository().listTurnsForCr(id, DEFAULT_CR_TURN_LIMIT);
    res.json({
      data: {
        changeRequestId: id,
        tenant: { clientId: scope.clientId, customerId: scope.customerId },
        exportedAt: new Date().toISOString(),
        turns,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ── The CR page's read: what each tool call touched ─────────────────────────
//
// The Transcript tab lists an activity's tool calls with what each one read,
// ran or searched. The routes above are the machine surface (health token,
// before Auth0), which a browser cannot reach, so the tab fell back to bare
// tool names. This one sits behind the user's own login like the rest of the
// CR page, and returns the least the tab needs: per turn, its session, order
// and start, and per call its name, the STORED input — already redacted when
// it was written (`agent-trace-redaction.ts`: file names and a command's first
// word unless CAPTURE_AGENT_CONTENT) — and whether it failed. No assistant
// text, no result summaries, no token counts.
export const agentToolCallsRouter: ExpressRouter = Router();

agentToolCallsRouter.get(
  '/:id/activities/:activityRecordId/tool-calls',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id, activityRecordId } = req.params as { id: string; activityRecordId: string };
      res.json({ data: await toolCallsOf(id, activityRecordId) });
    } catch (error) {
      next(error);
    }
  },
);

export const questionTraceRouter: ExpressRouter = Router();

const findingFields = new Set(['status', 'finding', 'uncertainty', 'evidence']);
const detailFields = new Set([
  'path',
  'file_path',
  'fromLine',
  'toLine',
  'offset',
  'limit',
  'pattern',
  'query',
  'startLine',
  'endLine',
  'lineCount',
]);

questionTraceRouter.get('/questions/:customerId', async (req, res, next) => {
  try {
    const { customerId } = req.params;
    const sessionId = req.query['owner'];
    if (sessionId === undefined) {
      res.json({ data: { customerId } });
      return;
    }
    if (typeof sessionId !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(sessionId)) {
      res.sendStatus(400);
      return;
    }
    const repositoryId = req.query['repositoryId'];
    const place =
      typeof repositoryId === 'string'
        ? await getOrgDirectory().placeOf('repository', repositoryId)
        : null;
    if (
      typeof repositoryId !== 'string' ||
      place?.customerId !== customerId ||
      !(await viewerOf(res).can('work.view', place))
    ) {
      res.sendStatus(404);
      return;
    }
    const turns = await getAgentTraceRepository().listTurnsByOwner(
      'repository-question',
      questionTraceOwnerId(sessionId, repositoryId),
    );
    const days = await getSettings().get(AGENT_TRACE_RETENTION_DAYS);
    const before = Date.now() - days * 86_400_000;
    const allowed =
      turns.length > 0 &&
      turns.every(
        (turn) =>
          turn.owner.customerId === customerId &&
          (days === 0 || Date.parse(turn.startedAt) >= before),
      );
    getLogger().info(
      { customerId, sessionId, allowed, action: 'question_calls' },
      'agent_trace.access',
    );
    if (!allowed) {
      res.sendStatus(404);
      return;
    }
    res.json({
      data: {
        customerId,
        turns: turns.map((turn) => ({
          agentSessionId: turn.agentSessionId,
          turnIndex: turn.turnIndex,
          startedAt: turn.startedAt,
          calls: turn.toolCalls.map((call) => ({
            callId: call.toolUseId,
            name: call.name,
            isError: call.isError,
            input: scrubValue(
              null,
              Object.fromEntries(
                Object.entries(call.input).filter(([key]) =>
                  (call.name.endsWith('submit_finding') ? findingFields : detailFields).has(key),
                ),
              ),
            ),
          })),
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});
