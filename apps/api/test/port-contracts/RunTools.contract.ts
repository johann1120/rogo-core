// The run tool table's shared contract (model-step-tools 1.1): every implementation of
// `IRunTools` binds the named entries in the order named, hands each only the facts it declared,
// and refuses — naming the tool and the fact — a name it does not hold, a name given twice, or a
// fact the run lacks. A name registered twice stops the construction.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { SessionToolContext } from '../../src/agent-execution/core/ports/session-tools.js';
import {
  type IRunTools,
  RunToolBindError,
  type RunToolEntry,
  runTool,
} from '../../src/agent-execution/core/run-tools/RunTools.port.js';

interface Facts {
  changeRequestId?: string;
  worktreePath?: string;
  phaseId?: string;
}

const CTX = {} as SessionToolContext;
const tool = runTool<Facts>();

export const ENTRIES: RunToolEntry<Facts>[] = [
  tool({
    name: 'where',
    description: 'Says the worktree.',
    inputShape: { path: z.string().optional() },
    needs: ['worktreePath'],
    bind: (facts) => (input) => Promise.resolve({ facts, input }),
  }),
  tool({
    name: 'which',
    description: 'Says the change request and phase.',
    inputShape: {},
    needs: ['changeRequestId', 'phaseId'],
    bind: (facts) => () => Promise.resolve({ facts }),
  }),
];

export function describeRunToolsContract(
  name: string,
  make: (entries: readonly RunToolEntry<Facts>[]) => IRunTools<Facts>,
): void {
  describe(`RunTools contract — ${name}`, () => {
    it('lists its names in registration order', () => {
      expect(make(ENTRIES).names()).toEqual(['where', 'which']);
    });

    it('binds the named entries in the order named, each with its schema and description', () => {
      const bound = make(ENTRIES).bind(['which', 'where'], {
        changeRequestId: 'cr-1',
        worktreePath: '/w',
        phaseId: 'p-1',
      });
      expect(bound.map((t) => t.name)).toEqual(['which', 'where']);
      expect(bound[1]?.description).toBe('Says the worktree.');
      expect(Object.keys(bound[1]?.inputSchema ?? {})).toEqual(['path']);
    });

    it('hands an entry only the facts it declared (I)', async () => {
      const [where] = make(ENTRIES).bind(['where'], {
        changeRequestId: 'cr-1',
        worktreePath: '/w',
        phaseId: 'p-1',
      });
      await expect(where?.handler({ path: 'a' }, CTX)).resolves.toEqual({
        facts: { worktreePath: '/w' },
        input: { path: 'a' },
      });
    });

    it('refuses a fact the run lacks, naming the tool and the fact', () => {
      expect(() => make(ENTRIES).bind(['which'], { changeRequestId: 'cr-1' })).toThrow(
        new RunToolBindError('run tool "which" needs phaseId, which this run does not have'),
      );
    });

    it('leaves an optional entry out where the run lacks its fact', () => {
      const optional = ENTRIES.map((entry) => ({ ...entry, optional: true as const }));
      const bound = make(optional).bind(['where', 'which'], { worktreePath: '/w' });
      expect(bound.map((tool) => tool.name)).toEqual(['where']);
    });

    it('refuses a name it does not hold, and a name given twice', () => {
      expect(() => make(ENTRIES).bind(['nope'], {})).toThrow(/run tool "nope" is not registered/u);
      expect(() => make(ENTRIES).bind(['where', 'where'], { worktreePath: '/w' })).toThrow(
        /names one run tool twice/u,
      );
    });

    it('binds nothing for no names', () => {
      expect(make(ENTRIES).bind([], {})).toEqual([]);
    });

    it('a name registered twice stops the construction', () => {
      expect(() => make([...ENTRIES, ...ENTRIES.slice(0, 1)])).toThrow(/registered twice/u);
    });
  });
}
