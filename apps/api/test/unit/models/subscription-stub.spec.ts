// The e2e failover spec's scripted harnesses (subscription-fallback D13): refused
// in production, off when unset, and each run takes its harness's next step.

/* eslint-disable security/detect-non-literal-fs-filename -- temporary worktrees under the OS tmpdir */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PlanFile } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  parseSubscriptionStub,
  stubLogin,
  stubRunner,
} from '../../../src/models/infrastructure/agents/subscriptions/StubSubscriptionRunners.js';

describe('SUBSCRIPTION_STUB', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'subscription-stub-'));
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  function params(): RunParams {
    return { cwd, model: 'claude-sonnet-5-5' } as unknown as RunParams;
  }

  it('is off when unset or blank, and refused in production', () => {
    expect(parseSubscriptionStub(undefined, false)).toBeNull();
    expect(parseSubscriptionStub('  ', false)).toBeNull();
    expect(() => parseSubscriptionStub('{}', true)).toThrow(/production/);
    expect(() => parseSubscriptionStub('{', false)).toThrow(/not valid JSON/);
    expect(() => parseSubscriptionStub('{"login":["nope"]}', false)).toThrow();
  });

  it('logs in only the harnesses it names', async () => {
    const stub = parseSubscriptionStub('{"login":["codex"]}', false);
    if (stub === null) throw new Error('parsed to null');
    expect(await stubLogin(stub, 'codex').hasLogin()).toBe(true);
    expect(await stubLogin(stub, 'claude_code').hasLogin()).toBe(false);
  });

  it('runs its steps in order, the last one again once spent', async () => {
    const stub = parseSubscriptionStub(
      JSON.stringify({
        script: {
          claude_code: [
            { write: { path: 'a/half.txt', content: 'half' }, fail: 'exhausted' },
            { fail: 'bad_request' },
          ],
        },
      }),
      false,
    );
    if (stub === null) throw new Error('parsed to null');
    const runner = stubRunner(stub, 'claude_code');

    const first = await runner.run(params()).catch((error: unknown) => error);
    expect(first).toBeInstanceOf(HeadlessRunError);
    const exhausted = first as HeadlessRunError;
    expect(exhausted.errorClass).toBe('exhausted');
    expect(exhausted.resetsAt?.getTime()).toBeGreaterThan(Date.now());
    expect(await readFile(path.join(cwd, 'a/half.txt'), 'utf8')).toBe('half');

    for (let run = 0; run < 2; run += 1) {
      const error = await runner.run(params()).catch((e: unknown) => e);
      expect((error as HeadlessRunError).errorClass).toBe('bad_request');
    }
  });

  it('a harness with no script ends its run without a submit', async () => {
    const stub = parseSubscriptionStub('{}', false);
    if (stub === null) throw new Error('parsed to null');
    const result = await stubRunner(stub, 'grok').run(params());
    expect(result.sessionId).toBe('stub-grok-1');
  });

  // design-levels-adoption 7.2: the coder's canned submit is held, at its plan's last phase, to the
  // specs its design names — so the stub writes those its plan names, as the Null coder does.
  it("a coder's submit writes the specs the plan names first, never over one the tree has", async () => {
    registerActivityContracts();
    const docs = path.join(cwd, '_rogo/change-requests/CR-1-x');
    await mkdir(docs, { recursive: true });
    // The plan as the worktree holds it: the store's export (one-cr-store 9.2), what an agent reads.
    const plan: PlanFile = {
      version: 1,
      cr: 'CR-1',
      summary: 'Specs first',
      status: 'planned',
      phases: [
        {
          id: 'P1',
          title: 'One',
          status: 'pending',
          satisfies: ['R1'],
          files: ['src/P1.ts', 'src/P1.spec.ts'],
          beyondCode: [],
          steps: [
            {
              id: 'S1',
              title: 'Do it',
              does: ['It'],
              files: ['src/P1.ts', 'src/P1.spec.ts', 'src/P2.spec.ts'],
              doneMeans: ['Done'],
              after: [],
              status: 'pending',
            },
          ],
        },
      ],
    };
    await writeFile(path.join(docs, 'plan.yaml'), stringifyYaml(plan));
    await mkdir(path.join(cwd, 'src'), { recursive: true });
    await writeFile(path.join(cwd, 'src/P2.spec.ts'), 'kept\n');
    const submitted: unknown[] = [];
    const stub = parseSubscriptionStub(
      JSON.stringify({ script: { codex: [{ submit: true }] } }),
      false,
    );
    if (stub === null) throw new Error('parsed to null');
    await stubRunner(stub, 'codex').run({
      ...params(),
      submitTool: 'submit_file_changes',
      sessionTools: {
        serverName: 'developer',
        tools: [
          {
            name: 'submit_file_changes',
            description: '',
            inputSchema: {},
            handler: (input: Record<string, unknown>) => {
              submitted.push(input);
              return Promise.resolve({});
            },
          },
        ],
      },
    });
    expect(submitted).toHaveLength(1);
    expect(await readFile(path.join(cwd, 'src/P1.spec.ts'), 'utf8')).toContain('//');
    expect(await readFile(path.join(cwd, 'src/P2.spec.ts'), 'utf8')).toBe('kept\n');
    await expect(readFile(path.join(cwd, 'src/P1.ts'), 'utf8')).rejects.toThrow();
  });

  it('a reply step ends its run with its text as the final answer', async () => {
    const stub = parseSubscriptionStub(
      JSON.stringify({ script: { codex: [{ reply: '{"a":1}' }, { reply: '{"b":2}' }] } }),
      false,
    );
    if (stub === null) throw new Error('parsed to null');
    const runner = stubRunner(stub, 'codex');
    expect((await runner.run(params())).finalText).toBe('{"a":1}');
    expect((await runner.run(params())).finalText).toBe('{"b":2}');
    expect((await runner.run(params())).finalText).toBe('{"b":2}');
    expect(() =>
      parseSubscriptionStub(
        JSON.stringify({ script: { codex: [{ reply: 'x', submit: true }] } }),
        false,
      ),
    ).toThrow(/reply step/);
  });
});
