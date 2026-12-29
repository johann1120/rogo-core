import { z } from 'zod';
import { RogoToolRefused } from '../../../agent-execution/core/ports/RogoTools.port.js';
import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import {
  SessionToolImage,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

const page = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer returned.');

async function refusable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RogoToolRefused) {
      throw new ToolCallRefusedError(`${error.code}: ${error.message}`);
    }
    throw error;
  }
}

const matches = (words: string, find: string): boolean =>
  words.toLowerCase().includes(find.toLowerCase());

export const rogoToolsTool = crRunTool({
  name: 'rogo_tools',
  description:
    'The tools Rogo itself offers you beyond this step’s own: change requests and their records, ' +
    'logs and transcripts, work items, products, intakes, runs, settings. With no input, each by ' +
    'name with one line; `find` narrows by a word; `names` answers those in full with the input ' +
    'each takes. Call one with `rogo_call`.',
  inputShape: {
    find: z.string().min(1).max(100).optional(),
    names: z.array(z.string().min(1).max(100)).min(1).max(20).optional(),
    page,
  },
  needs: ['rogoTools', 'responseLimit'],
  bind: (facts) => async (input) => {
    const names = input['names'] as string[] | undefined;
    const find = input['find'] as string | undefined;
    const tools = await refusable<readonly { tool: string; says: string }[]>(() =>
      names === undefined ? facts.rogoTools.list() : facts.rogoTools.describe(names),
    );
    return pagedResult(
      {
        tools:
          find === undefined
            ? tools
            : tools.filter(({ tool, says }) => matches(`${tool} ${says}`, find)),
      },
      facts.responseLimit,
      (input['page'] as string | undefined) ?? null,
    );
  },
});

export const rogoCallTool = crRunTool({
  name: 'rogo_call',
  description:
    'Call one of the tools `rogo_tools` lists: `tool` by its name, `args` as its input says. A ' +
    'read answers at once. An act either runs or answers `needs_approval`: a person then decides ' +
    'it, so do not wait for it. A long answer is paged: the same call with `page` set to `next` ' +
    'reads on and never runs the tool again.',
  inputShape: {
    tool: z.string().min(1).max(100),
    args: z.record(z.string(), z.unknown()).optional(),
    page,
  },
  needs: ['rogoTools', 'responseLimit'],
  bind: (facts) => {
    let last: { call: string; answer: unknown } | null = null;
    return async (input) => {
      const tool = input['tool'] as string;
      const args = (input['args'] as Record<string, unknown> | undefined) ?? {};
      const cursor = (input['page'] as string | undefined) ?? null;
      const call = JSON.stringify([tool, args]);
      if (cursor !== null) {
        if (last?.call !== call) {
          throw new ToolCallRefusedError(
            'Only the last call’s answer can be read on: make the call without `page` first.',
          );
        }
        return pagedResult(last.answer, facts.responseLimit, cursor);
      }
      const answer = await refusable(() => facts.rogoTools.call(tool, args));
      if (answer instanceof SessionToolImage) return answer;
      last = { call, answer };
      return pagedResult(answer, facts.responseLimit, null);
    };
  },
});
