// An MCP tool call runs in a frame with the ids its arguments name (run-logging-and-error-handling,
// 0.3): a line the tool writes carries the call's `changeRequestId` and `workItemId`, never an `id`
// argument, and a call naming none adds none.

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { getLogger } from '../../../src/logger.js';
import {
  type OperationsSystem,
  type StatelessTool,
  statelessServer,
  type ToolRefusal,
} from '../../../src/platform/features/mcp/stateless-server.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

const capture = {
  write: (chunk: string) => {
    lines.push(JSON.parse(chunk) as Line);
  },
};

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = capture;
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

const system: OperationsSystem = {
  kind: 'system',
  systemId: 'sys-ops',
  name: 'ops',
  customerId: null,
};

const noteTool: StatelessTool<OperationsSystem> = {
  name: 'note',
  description: 'Writes one line.',
  inputShape: {
    changeRequestId: z.string().optional(),
    workItemId: z.string().optional(),
    id: z.string().optional(),
  },
  run: () => {
    getLogger().info('tool.ran');
    return Promise.resolve({ ok: true });
  },
};

async function call(
  args: Record<string, unknown>,
  tool: StatelessTool<OperationsSystem> = noteTool,
  errorOf: (error: unknown) => ToolRefusal = () => ({
    code: 'INTERNAL',
    status: 500,
    message: 'failed',
  }),
): Promise<void> {
  const server = statelessServer<OperationsSystem>({
    name: 'rogo-test',
    system,
    tools: [tool],
    errorOf,
    failedEvent: 'test.tool.failed',
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  try {
    await client.callTool({ name: tool.name, arguments: args });
  } finally {
    await client.close();
    await server.close();
  }
}

describe('an MCP tool call in its frame', () => {
  it("writes the arguments' change request and work item on the tool's line", async () => {
    await call({ changeRequestId: 'cr-41', workItemId: 'wi-7', id: 'not-a-run-id' });
    const ran = lines.find((line) => line['msg'] === 'tool.ran');
    expect(ran).toMatchObject({ changeRequestId: 'cr-41', workItemId: 'wi-7' });
    expect(ran).not.toHaveProperty('id');
  });

  it('adds no id when the arguments name none', async () => {
    await call({ id: 'cr-41' });
    const ran = lines.find((line) => line['msg'] === 'tool.ran');
    expect(ran).toBeDefined();
    expect(ran).not.toHaveProperty('changeRequestId');
    expect(ran).not.toHaveProperty('workItemId');
  });
});

// Every call at debug, a refusal at warn, a thrown failure at error (run-logging 14.1).
const byMsg = (msg: string) => lines.filter((line) => line['msg'] === msg);

describe("an MCP tool call's own lines", () => {
  it('logs every call at debug with the tool, the server and the subject ids', async () => {
    await call({ changeRequestId: 'cr-41' });
    expect(byMsg('mcp.tool.called')).toEqual([
      expect.objectContaining({
        level: 'debug',
        server: 'rogo-test',
        tool: 'note',
        actor: expect.any(String),
        ok: true,
        changeRequestId: 'cr-41',
      }),
    ]);
    expect(byMsg('mcp.tool.refused')).toEqual([]);
  });

  it('logs a refused call at warn with the tool name and the refusal', async () => {
    const refusing: StatelessTool<OperationsSystem> = {
      ...noteTool,
      name: 'approve',
      run: () => Promise.reject(new Error('not controllable')),
    };
    await call({ changeRequestId: 'cr-41' }, refusing, () => ({
      code: 'CR_NOT_CONTROLLABLE',
      status: 409,
      message: 'The change request is not controllable.',
    }));
    expect(byMsg('mcp.tool.refused')).toEqual([
      expect.objectContaining({
        level: 'warn',
        tool: 'approve',
        code: 'CR_NOT_CONTROLLABLE',
        status: 409,
        message: 'The change request is not controllable.',
        changeRequestId: 'cr-41',
      }),
    ]);
    expect(byMsg('test.tool.failed')).toEqual([]);
  });

  it("logs an act tool's refused result at warn with what it says", async () => {
    const acting: StatelessTool<OperationsSystem> = {
      ...noteTool,
      name: 'cancel_session',
      run: () =>
        Promise.resolve({
          status: 'refused',
          decision: 'alone',
          says: 'nothing to cancel',
          output: { code: 'NO_SESSION', status: 409 },
        }),
    };
    await call({}, acting);
    expect(byMsg('mcp.tool.refused')).toEqual([
      expect.objectContaining({
        level: 'warn',
        tool: 'cancel_session',
        says: 'nothing to cancel',
        code: 'NO_SESSION',
      }),
    ]);
  });

  it('logs a tool that threw at error under its failed event, with err', async () => {
    const throwing: StatelessTool<OperationsSystem> = {
      ...noteTool,
      run: () => Promise.reject(new Error('connection terminated')),
    };
    await call({}, throwing);
    expect(byMsg('test.tool.failed')).toEqual([
      expect.objectContaining({
        level: 'error',
        tool: 'note',
        code: 'INTERNAL',
        err: expect.objectContaining({ message: 'connection terminated' }),
      }),
    ]);
    expect(byMsg('mcp.tool.refused')).toEqual([]);
  });
});
