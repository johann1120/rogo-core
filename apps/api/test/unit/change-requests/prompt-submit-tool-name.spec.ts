// pipeline-efficiency #1 — the prompt names the submit tool the way the model's
// tool list shows it. Both triages on CR-3 called the bare `submit_*_triage`
// first; dsh knows only `mcp__<server>__<tool>` and answered "unknown tool".

import pino from 'pino';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  listStructuredContracts,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { submitToolOf } from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { getLogger } from '../../../src/logger.js';

beforeAll(() => {
  registerActivityContracts();
});

describe('{submitTool} in a prompt', () => {
  it('is the wire name of the activity contract’s submit tool', () => {
    expect(submitToolOf({ structuredContract: 'design_triage@1' })).toBe(
      'mcp__rogo_design_triage__submit_design_triage',
    );
  });

  it('matches what the tool host registers, for every contract', () => {
    const contracts = listStructuredContracts();
    expect(contracts.length).toBeGreaterThan(5);
    for (const contract of contracts) {
      expect(submitToolOf({ structuredContract: contract.id })).toBe(
        toolWireName(contract.serverName, contract.submitTool),
      );
    }
  });

  it('is empty for a prose activity', () => {
    expect(submitToolOf({ structuredContract: null })).toBe('');
  });

  // run-logging 5.3: an unregistered contract still leaves the name empty, and says why.
  it('is empty for an unregistered contract, with a warn line carrying err', () => {
    const lines: Record<string, unknown>[] = [];
    const base = getLogger() as unknown as Record<symbol, unknown>;
    const original = base[pino.symbols.streamSym];
    const level = getLogger().level;
    getLogger().level = 'debug';
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => lines.push(JSON.parse(chunk) as Record<string, unknown>),
    };
    try {
      expect(submitToolOf({ structuredContract: 'no_such_contract@9' })).toBe('');
    } finally {
      base[pino.symbols.streamSym] = original;
      getLogger().level = level;
    }
    const line = lines.find((l) => l['msg'] === 'agent.prompt.submit_tool_unresolved');
    expect(line).toMatchObject({ level: 'warn', contract: 'no_such_contract@9' });
    expect((line?.['err'] as { message?: unknown } | undefined)?.message).toEqual(
      expect.any(String),
    );
  });
});
