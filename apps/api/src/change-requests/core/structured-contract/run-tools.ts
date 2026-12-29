// A step's run tools on its session (model-step-tools 1.1): the entries its contract names
// (`stepTools`) bound from the run tool table to this run's facts, served on the contract's own
// server beside its submit tool, each wire name auto-allowed. Nothing else mounts a run tool, so
// none is ever listed by the HTTP MCP, the editor or a conversation.
//
// Refused before the run, never at the model's call: a contract that names run tools on an engine
// handed no table, a run tool named like one of the contract's own tools, and (from the table) a
// name not registered or a fact the run lacks.

import type { IRunTools } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import { isFeatureOwner, type RunOwner } from '../domain/run-owner.js';
import type { RogoToolsEnginePort } from '../run-tools/registry.js';
import type { CrRunFacts } from '../run-tools/run-facts.js';
import type { ComposedContractSession } from './build-config.js';
import { toolWireName } from './contract.js';

const ROGO_RUN_TOOLS = ['rogo_tools', 'rogo_call'] as const;

export function rogoToolsOf(
  port: RogoToolsEnginePort | undefined,
  owner: RunOwner,
): Pick<CrRunFacts, 'rogoTools'> {
  if (port === undefined || (isFeatureOwner(owner) && owner.customerId === '')) return {};
  const run = {
    runId: isFeatureOwner(owner) ? owner.id : owner.activityRecordId,
    changeRequestId: isFeatureOwner(owner) ? null : owner.changeRequestId,
    customerId: isFeatureOwner(owner) ? owner.customerId : null,
    readOnly: port.readOnly,
  };
  return {
    rogoTools: {
      list: () => port.tools.list(run),
      describe: (tools) => port.tools.describe(run, tools),
      call: (tool, args) => port.tools.call(run, tool, args),
    },
  };
}

export function withRunTools<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  contract: { id: string; serverName: string; stepTools?: readonly string[] },
  runTools: IRunTools<CrRunFacts> | undefined,
  facts: CrRunFacts,
): ComposedContractSession<TPayload, TToolsInput> {
  const names = [
    ...(contract.stepTools ?? []),
    ...(facts.rogoTools === undefined ? [] : ROGO_RUN_TOOLS),
  ];
  if (names.length === 0) return session;
  if (runTools === undefined)
    throw new Error(
      `${contract.id} mounts run tools (${names.join(', ')}) but this engine was handed no run tool table`,
    );
  const own = new Set(session.sessionTools.tools.map((tool) => tool.name));
  const clash = names.filter((name) => own.has(name));
  if (clash.length > 0)
    throw new Error(
      `${contract.id} builds its own ${clash.join(', ')}, which it also names as a run tool`,
    );
  const bound = runTools.bind(names, facts);
  return {
    ...session,
    sessionTools: { ...session.sessionTools, tools: [...session.sessionTools.tools, ...bound] },
    allowedTools: [
      ...session.allowedTools,
      ...bound.map(({ name }) => toolWireName(contract.serverName, name)),
    ],
  };
}
