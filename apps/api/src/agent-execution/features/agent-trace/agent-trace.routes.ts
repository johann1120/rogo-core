// G1 read surface for the per-turn agent trace (agent_turns), the AI-facing
// twin of the CR snapshot. Mounted behind the healthAuth machine secret BEFORE
// the Auth0 JWT (see server.ts) because it exposes captured agent activity;
// every read is tenant-gated + audited (G7) via authorizeTraceAccess.

import { idParamSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { getLogger } from '../../../logger.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { getAgentTraceRepository } from '../../core/ports/AgentTraceRepository.port.js';

import { authorizeTraceAccess } from './tenant-access.js';
import { DEFAULT_CR_TURN_LIMIT, requireCr, turnsOf } from './turns.js';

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
      await requireCr(id);
      const turns = await getAgentTraceRepository().listTurnsForActivity(activityRecordId);
      getLogger().info(
        { changeRequestId: id, activityRecordId, action: 'list_activity_tool_calls' },
        'agent_trace.access',
      );
      res.json({
        data: {
          // An activity record id is addressed through its CR; a record of
          // another CR reads as no turns, never as that CR's calls.
          turns: turns
            .filter((turn) => turn.changeRequestId === id)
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
        },
      });
    } catch (error) {
      next(error);
    }
  },
);
