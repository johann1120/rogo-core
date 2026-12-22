// The change request agent interface (_plans/change-request-agent-interface.md, 1.2), mounted at
// `/api/change-requests/agent-interface/mcp`: the MCP SDK's streamable HTTP, stateless — one server
// and transport per POST, on the helpers in `platform/features/mcp/stateless-server.ts` the bots'
// toolsets are served with. Rogo's operations System only: a customer's System is refused
// `OPERATIONS_ONLY` by `allowsSystems({ operations: true })`, a person `SYSTEMS_ONLY` here — the
// codes `/api/mcp/ops` returns. A refusal is a tool error carrying the service's status and code.
//
// The tools are the catalog's `rogo-cr` rows (_plans/mvp-rework/11-rogo-toolsets.md, R3), which the
// composition root registers with this file's `crErrorOf`: one implementation for every way in.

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
import { toHttpError } from '../errors.js';
import { crToolset } from './tools.js';

export const agentInterfaceRouter: ExpressRouter = Router();

// The CR routes' own mapping of domain errors; anything it does not know is a 500, whose message
// stays in the log.
export const crErrorOf = refusalOf((error) => {
  const http = toHttpError(error);
  return http.code === 'INTERNAL_ERROR' ? null : http;
});

// The `rogo-cr` rows into the catalog — from the composition root and the integration harness.
export function registerCrToolset(): void {
  registerToolset(crToolset(crErrorOf));
}

agentInterfaceRouter.post('/mcp', allowsSystems({ operations: true }), async (req, res) => {
  const toolset = getToolset('rogo-cr');
  const server = statelessServer<OperationsSystem>({
    name: 'rogo-cr',
    system: operationsSystemOf(req, 'The change request agent interface'),
    tools: systemTools(toolset.tools, viewerOf(res)),
    errorOf: toolset.errorOf,
    failedEvent: 'agent_interface.failed',
  });
  await serve(server, req, res);
});
