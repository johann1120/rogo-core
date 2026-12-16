// The no-op agent. Two jobs, chosen by DATA on the context (P7-D3), never by
// activity type:
//
//  • legacy activities (`structuredContract === null`) → the historic
//    auto-approved output, so the full executor pipeline still runs
//    end-to-end with no LLM;
//  • structured activities → the contract's CANNED payload for the declared
//    scenario, pushed through the same schema, the same gate, the same
//    renderers and the same `toOutput` a real run uses (design-stage
//    machinery §1.6). A canned payload that would not survive the gate is an
//    LSP violation, so this path throws rather than papering over it — that
//    is exactly what makes the hermetic per-depth e2e worth running.

import type { ContractScenario } from '../../../change-requests/core/structured-contract/index.js';
import {
  createNullHost,
  getStructuredContract,
  isContractScenario,
  scenarioFor,
} from '../../../change-requests/core/structured-contract/index.js';
import { runContractActivity } from '../../../change-requests/infrastructure/agents/execution/contract-run.js';
import type { AgentContext, AgentResult } from '../../core/domain/agent.js';
import { BaseAgent } from './base-agent.js';

export class NullAgent extends BaseAgent {
  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    if (context.structuredContract !== null) {
      return await this.executeStructured(context, context.structuredContract);
    }
    return {
      status: 'success',
      outputData: {
        shape: 'auto_approved',
        summary: 'Null agent — review level inactive',
        reason: 'Null agent — review level inactive',
      },
      artifacts: [],
      session: emptySession(),
    };
  }

  private async executeStructured(context: AgentContext, contractId: string): Promise<AgentResult> {
    const contract = getStructuredContract(contractId);
    const scenario = this.resolveScenario(contract.scenarios);
    // The same engine, the same gate, the same renderers a real run uses; the
    // only thing this host contributes is the canned payload for the depth.
    const outcome = await runContractActivity(context, createNullHost(scenario), this.config.id);
    // A canned payload that would not survive its own schema or gate is an
    // LSP violation — this path throws rather than papering over it.
    if (!outcome.delivered) {
      const what =
        outcome.reason === 'invalid' ? `fails its own ${outcome.cause}` : 'did not deliver';
      throw new Error(
        `Null payload for ${contract.id} scenario "${scenario}" ${what}: ${outcome.message}`,
      );
    }
    return {
      status: 'success',
      outputData: outcome.output,
      artifacts: outcome.artifacts,
      session: emptySession(),
    };
  }

  // Explicit, or it throws. `nullScenario` is how the hermetic branch
  // scenarios pick a depth; an absent or misspelt value must not silently
  // become 'full' and quietly test the wrong path. A known scenario the
  // contract does not declare runs as its stand-in where it declares that
  // (`scenarioFor`: `dispute` is a reviewer's, every other contract runs it as
  // `full`), so one agent carrying it can work a whole run.
  private resolveScenario(declared: ContractScenario[]): ContractScenario {
    const raw = this.config.parameters['nullScenario'];
    if (!isContractScenario(raw)) {
      throw new Error(
        `Null agent "${this.config.name}" runs a structured activity but has no valid ` +
          `\`nullScenario\` parameter (got ${JSON.stringify(raw)}); ` +
          `set it to one of: ${declared.join(', ')}.`,
      );
    }
    const scenario = scenarioFor(raw, declared);
    if (scenario === null) {
      throw new Error(
        `Null agent "${this.config.name}" asks for scenario "${raw}", but this contract ` +
          `declares only: ${declared.join(', ')}.`,
      );
    }
    return scenario;
  }
}

function emptySession(): NonNullable<AgentResult['session']> {
  return {
    tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    estimatedCost: 0,
    model: null,
  };
}
