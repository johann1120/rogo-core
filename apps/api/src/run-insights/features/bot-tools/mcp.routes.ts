// The bots' MCP server (_plans/cr-retro/improvement-bot.md, 4.1; arch.bot-integration), mounted at
// `/api/mcp`: the MCP SDK's streamable HTTP, stateless — one server and transport per POST, the
// tools the same each time, on the helpers in `platform/features/mcp/stateless-server.ts`. Systems
// only: a person is refused, and the route lets a System of a customer through
// (`allowsSystems({ perCall })`) for each tool to check what its call names, the way the tool's
// route does. A refusal is a tool error carrying the route's status and code.
//
// `/api/mcp/ops` serves the ops toolset (_plans/cr-retro/hermes-bot-platform.md, 4.1) the same way:
// Rogo-wide reads for the operator's ops bots, to an operations System only — a person and a
// customer's System are refused.
//
// Both serve the catalog's rows (_plans/mvp-rework/11-rogo-toolsets.md, R3), `rogo` and `rogo-ops`,
// which the composition root registers with this file's `botErrorOf`.

import { type Router as ExpressRouter, type Request, Router } from 'express';
import {
  getToolset,
  registerToolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { systemTools } from '../../../platform/features/mcp/catalog-tool.js';
import {
  operationsSystemOf,
  refusalOf,
  serve,
  statelessServer,
} from '../../../platform/features/mcp/stateless-server.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { type OpsSystem, opsToolset } from './ops-tools.js';
import { type BotSystem, botToolset } from './tools.js';

export const botToolsRouter: ExpressRouter = Router();

function systemOf(req: Request): BotSystem {
  const actor = actorOf(req);
  if (actor.kind !== 'system' || actor.customerId === null) {
    throw new HttpError(
      403,
      'SYSTEMS_ONLY',
      'The bots’ toolset is for a customer’s System',
      undefined,
      {
        retriable: false,
      },
    );
  }
  return { ...actor, customerId: actor.customerId };
}

// What a refused call tells the bot: the route's code and status, and the problems when the
// arguments were refused.
export const botErrorOf = refusalOf((error) => (error instanceof HttpError ? error : null));

// The `rogo` and `rogo-ops` rows into the catalog — from the composition root and the integration
// harness.
export function registerBotToolsets(): void {
  registerToolset(botToolset(botErrorOf));
  registerToolset(opsToolset(botErrorOf));
}

botToolsRouter.post('/', allowsSystems({ perCall: true }), async (req, res) => {
  const toolset = getToolset('rogo');
  const server = statelessServer<BotSystem>({
    name: 'rogo',
    system: systemOf(req),
    tools: systemTools(toolset.tools, viewerOf(res)),
    errorOf: toolset.errorOf,
    failedEvent: 'bot_tools.failed',
  });
  await serve(server, req, res);
});

botToolsRouter.post('/ops', allowsSystems({ operations: true }), async (req, res) => {
  const toolset = getToolset('rogo-ops');
  const server = statelessServer<OpsSystem>({
    name: 'rogo-ops',
    system: operationsSystemOf(req, 'The ops toolset'),
    tools: systemTools(toolset.tools, viewerOf(res)),
    errorOf: toolset.errorOf,
    failedEvent: 'bot_tools.failed',
  });
  await serve(server, req, res);
});
