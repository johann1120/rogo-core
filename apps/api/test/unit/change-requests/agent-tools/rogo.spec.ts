import { describe, expect, it, vi } from 'vitest';

import {
  type IRogoTools,
  RogoToolRefused,
} from '../../../../src/agent-execution/core/ports/RogoTools.port.js';
import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import {
  activityOwner,
  featureOwner,
} from '../../../../src/change-requests/core/domain/run-owner.js';
import type { CrRunFacts } from '../../../../src/change-requests/core/run-tools/run-facts.js';
import {
  rogoToolsOf,
  withRunTools,
} from '../../../../src/change-requests/core/structured-contract/run-tools.js';
import { runToolTable } from '../../../../src/infrastructure/run-tools.js';

const CTX = {} as SessionToolContext;
const OWNER = activityOwner('record-1', 'cr-1');
const CONTRACT = { id: 'c', serverName: 'step' };

function fakeTools(over: Partial<IRogoTools> = {}) {
  const describeTools = vi.fn<IRogoTools['describe']>().mockResolvedValue([]);
  return {
    list: vi.fn<IRogoTools['list']>().mockResolvedValue([
      { tool: 'rogo-cr.list_crs', effect: 'read', says: 'Lists change requests.' },
      { tool: 'product.note_add', effect: 'act', says: 'Adds a note.' },
    ]),
    describe: describeTools,
    describeTools,
    call: vi.fn<IRogoTools['call']>().mockResolvedValue({ ok: true }),
    ...over,
  };
}

function mounted(tools?: IRogoTools, owner: CrRunFacts['owner'] = OWNER) {
  const session = withRunTools(
    { sessionTools: { serverName: 'step', tools: [] }, allowedTools: [] } as never,
    CONTRACT,
    runToolTable(),
    {
      owner,
      activityType: 'developer',
      responseLimit: responseLimitOf(2000),
      ...rogoToolsOf(tools === undefined ? undefined : { tools, readOnly: false }, owner),
    },
  );
  const call = (name: string, input: Record<string, unknown>) => {
    const tool = session.sessionTools.tools.find((one) => one.name === name);
    if (tool === undefined) throw new Error(`no ${name}`);
    return tool.handler(input, CTX) as Promise<Record<string, unknown>>;
  };
  return { session, call };
}

describe('Rogo’s tools on a headless step', () => {
  it('are on every step handed the port, whatever its contract names, and on no other', () => {
    expect(mounted(fakeTools()).session.allowedTools).toEqual([
      'mcp__step__rogo_tools',
      'mcp__step__rogo_call',
    ]);
    expect(mounted().session.allowedTools).toEqual([]);
    expect(mounted(fakeTools(), featureOwner('f', 'id', '')).session.allowedTools).toEqual([]);
  });

  it('list, narrow and describe', async () => {
    const tools = fakeTools();
    const { call } = mounted(tools);
    expect((await call('rogo_tools', {}))['tools']).toHaveLength(2);
    expect((await call('rogo_tools', { find: 'NOTE' }))['tools']).toEqual([
      { tool: 'product.note_add', effect: 'act', says: 'Adds a note.' },
    ]);
    await call('rogo_tools', { names: ['note_add'] });
    expect(tools.describeTools).toHaveBeenCalledWith(
      { runId: 'record-1', changeRequestId: 'cr-1', customerId: null, readOnly: false },
      ['note_add'],
    );
  });

  it('a long answer is read on without running the tool again', async () => {
    const answer = { lines: Array.from({ length: 300 }, (_, at) => `line ${String(at)}`) };
    const run = vi.fn<IRogoTools['call']>().mockResolvedValue(answer);
    const { call } = mounted(fakeTools({ call: run }));
    let page = await call('rogo_call', { tool: 'x', args: { a: 1 } });
    let text = page['text'] as string;
    while (page['next'] !== null) {
      page = await call('rogo_call', { tool: 'x', args: { a: 1 }, page: page['next'] });
      text += page['text'] as string;
    }
    expect(JSON.parse(text)).toEqual(answer);
    expect(run).toHaveBeenCalledTimes(1);
    await expect(call('rogo_call', { tool: 'y', page: '0.1' })).rejects.toThrow(/without `page`/);
  });

  it('a refusal reaches the model with its code', async () => {
    const { call } = mounted(
      fakeTools({ call: () => Promise.reject(new RogoToolRefused('NOT_FOUND', 'Not found.')) }),
    );
    await expect(call('rogo_call', { tool: 'x' })).rejects.toThrow('NOT_FOUND: Not found.');
  });
});
