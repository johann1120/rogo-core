// The test seam for Rogo toolsets in conversations (_plans/mvp-rework/11-rogo-toolsets.md, R1): a
// spec can make a session call a chosen tool of a mounted toolset. The in-process fake
// (`FakeAgentSessionRunner.invokeTool`) finds the session's own tools by bare name, as every
// existing spec calls them, and a mounted toolset's by wire name only — bare names collide across
// toolsets (`work_item_propose` is in `rogo` and `rogo-ops`). The scripted hosted runner on the e2e
// stack (`ScriptedAgentSessionRunner`) takes a toolset wire name in a `tool` step, calls it through
// the mounted handler and shows the wire name on the tool row.

/* eslint-disable security/detect-non-literal-fs-filename -- paths under a per-test temp dir */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { ScriptedAgentSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/scripted/ScriptedAgentSessionRunner.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';

interface Call {
  readonly server: string;
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

// A server whose every tool records the call and answers with where it ran.
function server(serverName: string, names: readonly string[], calls: Call[]): SessionToolServer {
  return {
    serverName,
    tools: names.map((name) => ({
      name,
      description: `${serverName} ${name}`,
      inputSchema: { id: z.string().optional() },
      handler: (input: Record<string, unknown>) => {
        calls.push({ server: serverName, tool: name, input });
        return Promise.resolve({ ran: `${serverName}/${name}` });
      },
    })),
  };
}

interface Mounts {
  readonly calls: Call[];
  readonly sessionTools: SessionToolServer;
  readonly toolsets: SessionToolServer[];
}

function mounts(): Mounts {
  const calls: Call[] = [];
  return {
    calls,
    sessionTools: server('rogo_target_chat', ['submit_draft'], calls),
    toolsets: [
      server('rogo-work', ['explain_work_item', 'list_work_items'], calls),
      server('rogo', ['runs_recent', 'work_item_propose'], calls),
      server('rogo-ops', ['system_status', 'work_item_propose'], calls),
    ],
  };
}

function params(m: Mounts, over: Partial<AgentSessionParams> = {}): AgentSessionParams {
  return {
    cwd: '/tmp',
    initialPrompt: 'Help with WI-1.',
    model: 'scripted',
    permissionMode: 'default',
    authMode: 'none',
    sessionKey: 'target-chat:conv-1',
    sessionTools: m.sessionTools,
    toolsets: m.toolsets,
    ...over,
  };
}

describe('FakeAgentSessionRunner.invokeTool', () => {
  it('finds the session tools by bare name, as today', async () => {
    const m = mounts();
    const runner = new FakeAgentSessionRunner();
    await runner.open(params(m));
    const outcome = await runner.lastSession?.invokeTool('submit_draft', { id: 'd1' });
    expect(outcome).toEqual({ outcome: 'result', value: { ran: 'rogo_target_chat/submit_draft' } });
    expect(m.calls).toEqual([
      { server: 'rogo_target_chat', tool: 'submit_draft', input: { id: 'd1' } },
    ]);
  });

  it("finds a mounted toolset's tool by its wire name", async () => {
    const m = mounts();
    const runner = new FakeAgentSessionRunner();
    await runner.open(params(m));
    const outcome = await runner.lastSession?.invokeTool('mcp__rogo-work__explain_work_item', {
      id: 'WI-1',
    });
    expect(outcome).toEqual({ outcome: 'result', value: { ran: 'rogo-work/explain_work_item' } });
    expect(m.calls).toEqual([
      { server: 'rogo-work', tool: 'explain_work_item', input: { id: 'WI-1' } },
    ]);
  });

  it('a colliding bare name resolves by the toolset the wire name names', async () => {
    const m = mounts();
    const runner = new FakeAgentSessionRunner();
    await runner.open(params(m));
    await runner.lastSession?.invokeTool('mcp__rogo-ops__work_item_propose', {});
    await runner.lastSession?.invokeTool('mcp__rogo__work_item_propose', {});
    expect(m.calls.map((c) => `${c.server}/${c.tool}`)).toEqual([
      'rogo-ops/work_item_propose',
      'rogo/work_item_propose',
    ]);
  });

  it("refuses a toolset tool named bare, and the session's own tool on a toolset's wire name", async () => {
    const m = mounts();
    const runner = new FakeAgentSessionRunner();
    await runner.open(params(m));
    const session = runner.lastSession;
    await expect(session?.invokeTool('explain_work_item', {})).rejects.toThrow(
      'no session tool named explain_work_item',
    );
    await expect(session?.invokeTool('mcp__rogo-work__submit_draft', {})).rejects.toThrow(
      'no session tool named mcp__rogo-work__submit_draft',
    );
    expect(m.calls).toEqual([]);
  });

  it('a session with no toolsets finds no wire name', async () => {
    const m = mounts();
    const runner = new FakeAgentSessionRunner();
    await runner.open({
      cwd: '/tmp',
      initialPrompt: 'Help.',
      model: 'scripted',
      permissionMode: 'default',
      authMode: 'none',
      sessionTools: m.sessionTools,
    });
    await expect(
      runner.lastSession?.invokeTool('mcp__rogo-work__explain_work_item', {}),
    ).rejects.toThrow('no session tool named');
  });
});

function collect(session: AgentSession): SessionEventBody[] {
  const events: SessionEventBody[] = [];
  void (async () => {
    for await (const event of session.events()) events.push(event);
  })();
  return events;
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('ScriptedAgentSessionRunner — a `tool` step naming a toolset', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'rogo-toolset-seam-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  async function writeScript(name: string, script: unknown): Promise<void> {
    const dir = path.join(dataDir, 'e2e-scripts', 'sessions');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${name}.json`), JSON.stringify(script));
  }

  it('calls the mounted handler and shows the wire name on the tool row', async () => {
    const m = mounts();
    await writeScript('target-chat', {
      turns: [
        {
          on: 'open',
          steps: [
            { tool: 'mcp__rogo-work__explain_work_item', input: { id: 'WI-1' } },
            { tool: 'mcp__rogo-ops__work_item_propose' },
            { say: 'WI-1 is blocked by WI-2.' },
          ],
        },
      ],
    });
    const runner = new ScriptedAgentSessionRunner({ dataDir, production: false });
    const session = await runner.open(params(m));
    const events = collect(session);
    await until(
      () => events.some((e) => e.kind === 'session.status' && e.status === 'idle'),
      'the turn',
    );

    expect(m.calls).toEqual([
      { server: 'rogo-work', tool: 'explain_work_item', input: { id: 'WI-1' } },
      { server: 'rogo-ops', tool: 'work_item_propose', input: {} },
    ]);
    const started = events.flatMap((e) => (e.kind === 'tool.started' ? [e.toolName] : []));
    expect(started).toEqual([
      'mcp__rogo-work__explain_work_item',
      'mcp__rogo-ops__work_item_propose',
    ]);
    const ended = events.find((e) => e.kind === 'tool.ended');
    expect(ended).toMatchObject({
      outcome: 'ok',
      summary: '{"ran":"rogo-work/explain_work_item"}',
    });
    await session.close();
  });

  it("refuses at open a toolset tool named bare, listing the toolsets' wire names", async () => {
    const m = mounts();
    await writeScript('target-chat', {
      turns: [{ on: 'open', steps: [{ tool: 'explain_work_item', input: { id: 'WI-1' } }] }],
    });
    const runner = new ScriptedAgentSessionRunner({ dataDir, production: false });
    await expect(runner.open(params(m))).rejects.toThrow(
      /names tool 'explain_work_item', which the session does not host \(hosted: submit_draft, mcp__rogo-work__explain_work_item,/,
    );
    expect(m.calls).toEqual([]);
  });

  it('refuses at open a toolset wire name the session did not mount', async () => {
    const m = mounts();
    await writeScript('target-chat', {
      turns: [{ on: 'open', steps: [{ tool: 'mcp__rogo-cr__explain_cr', input: { id: 'x' } }] }],
    });
    const runner = new ScriptedAgentSessionRunner({ dataDir, production: false });
    await expect(runner.open(params(m))).rejects.toThrow(
      "names tool 'mcp__rogo-cr__explain_cr', which the session does not host",
    );
  });
});
