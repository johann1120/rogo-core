// The work tracking agent interface (_plans/work-tracking-agent-interface.md, 2.2), mounted at
// `/api/work-items/agent-interface/mcp`: the MCP SDK's streamable HTTP, stateless — one server and
// transport per POST, on the helpers in `platform/features/mcp/stateless-server.ts` the change
// request interface and the bots' toolsets are served with. Rogo's operations System only: a
// customer's System is refused `OPERATIONS_ONLY` by `allowsSystems({ operations: true })`, a
// person `SYSTEMS_ONLY` here — the codes `/api/mcp/ops` returns. Every tool names the customer it
// reads; one Rogo does not know is refused NOT_FOUND. A refusal is a tool error carrying the
// status and code the work item routes answer with.
//
// The tools are the catalog's `rogo-work` rows (_plans/mvp-rework/11-rogo-toolsets.md, R3), which
// the composition root registers with this file's `workErrorOf`.

import { type Router as ExpressRouter, Router } from 'express';
import {
  getToolset,
  registerToolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { systemTools } from '../../../platform/features/mcp/catalog-tool.js';
import {
  type OperationsSystem,
  operationsSystemOf,
  refusalOf,
  serve,
  statelessServer,
} from '../../../platform/features/mcp/stateless-server.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { UnknownCustomerError } from '../../core/agent-interface/reads.js';
import { httpErrorOf } from '../work-items/http-errors.js';
import { workToolset } from './tools.js';

export const workAgentInterfaceRouter: ExpressRouter = Router();

// The work item routes' own mapping of domain errors, and an unknown customer; anything else is a
// 500, whose message stays in the log.
export const workErrorOf = refusalOf((error) => {
  if (error instanceof HttpError) return error;
  if (error instanceof UnknownCustomerError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  const http = httpErrorOf(error);
  return http instanceof HttpError ? http : null;
});

// The `rogo-work` rows into the catalog — from the composition root and the integration harness.
export function registerWorkToolset(): void {
  registerToolset(workToolset(workErrorOf));
}

workAgentInterfaceRouter.post('/mcp', allowsSystems({ operations: true }), async (req, res) => {
  const toolset = getToolset('rogo-work');
  const server = statelessServer<OperationsSystem>({
    name: 'rogo-work',
    system: operationsSystemOf(req, 'The work tracking agent interface'),
    tools: systemTools(toolset.tools, viewerOf(res)),
    errorOf: toolset.errorOf,
    failedEvent: 'work_agent_interface.failed',
  });
  await serve(server, req, res);
});
