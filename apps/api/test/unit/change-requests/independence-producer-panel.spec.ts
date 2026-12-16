// Who sat on a producer's panel (_plans/mvp-rework/09-design-panel.md, "Independence", Implement
// 7): the agents a reviewer at L2+ must not be. The union of every successful consolidator record
// of the producing type since the step's latest redo, and the members each names — so a revised
// design (whose record names no members) and a consolidator whose assignment changed between
// cycles still name the cycle-1 panel. A redo starts the producer over.

import { describe, expect, it } from 'vitest';

import {
  type ProducerRecordRow,
  producerPanelSeats,
} from '../../../src/change-requests/core/domain/producer-panel.js';

let clock = 0;
function at(): Date {
  clock += 1;
  return new Date(Date.parse('2026-10-19T10:00:00.000Z') + clock * 60_000);
}

function execution(agentId: string) {
  return { agentId, mode: 'headless', family: 'anthropic' };
}

function member(id: string, key: string, agentId: string, over: Partial<ProducerRecordRow> = {}) {
  return {
    id,
    status: 'success',
    createdAt: at(),
    inputData: { panel: { role: 'member', key }, execution: execution(agentId) },
    trigger: { trigger: 'first' },
    ...over,
  } satisfies ProducerRecordRow;
}

function consolidator(
  id: string,
  agentId: string,
  memberRecordIds: string[],
  over: Partial<ProducerRecordRow> = {},
): ProducerRecordRow {
  return {
    id,
    status: 'success',
    createdAt: at(),
    inputData: {
      panel: {
        role: 'consolidator',
        keys: memberRecordIds.map((_, i) => `m${String(i + 1)}`),
        memberRecordIds,
        assignmentId: 'row-design',
        level: 2,
      },
      execution: execution(agentId),
    },
    trigger: { trigger: memberRecordIds.length === 0 ? 'send_back' : 'first' },
    ...over,
  };
}

function single(id: string, agentId: string): ProducerRecordRow {
  return {
    id,
    status: 'success',
    createdAt: at(),
    inputData: { execution: execution(agentId) },
    trigger: { trigger: 'first' },
  };
}

describe('producerPanelSeats', () => {
  it('a single producer has no panel: the single check is unchanged', () => {
    expect(producerPanelSeats([single('r1', 'opus')])).toEqual([]);
  });

  it('cycle 1: the consolidator and every member it names, each by its seat', () => {
    const records = [
      member('m1', 'm1', 'opus'),
      member('m2', 'm2', 'sol-low'),
      consolidator('c1', 'opus', ['m1', 'm2']),
    ];
    expect(producerPanelSeats(records)).toEqual([
      { agentId: 'opus', seat: 'consolidator' },
      { agentId: 'opus', seat: 'm1' },
      { agentId: 'sol-low', seat: 'm2' },
    ]);
  });

  it('cycle 2: the revise names no members, and the cycle-1 panel is still read', () => {
    const records = [
      member('m1', 'm1', 'opus'),
      member('m2', 'm2', 'sol-low'),
      consolidator('c1', 'opus', ['m1', 'm2']),
      consolidator('c2', 'opus', []),
    ];
    expect(producerPanelSeats(records).map((seat) => seat.agentId)).toContain('sol-low');
  });

  it('a consolidator changed between cycles: both consolidators and the members', () => {
    const records = [
      member('m1', 'm1', 'opus'),
      member('m2', 'm2', 'sol-low'),
      consolidator('c1', 'opus', ['m1', 'm2']),
      consolidator('c2', 'sonnet', []),
    ];
    expect(producerPanelSeats(records)).toEqual([
      { agentId: 'opus', seat: 'consolidator' },
      { agentId: 'opus', seat: 'm1' },
      { agentId: 'sol-low', seat: 'm2' },
      { agentId: 'sonnet', seat: 'consolidator' },
    ]);
  });

  it('a redo starts over: the panel before it is not read', () => {
    const records = [
      member('m1', 'm1', 'opus'),
      member('m2', 'm2', 'sol-low'),
      consolidator('c1', 'opus', ['m1', 'm2']),
      member('m1b', 'm1', 'opus', { trigger: { trigger: 'redo', redoNumber: 1 } }),
      member('m2b', 'm2', 'grok', { trigger: { trigger: 'redo', redoNumber: 1 } }),
      consolidator('c2', 'opus', ['m1b', 'm2b'], { trigger: { trigger: 'redo', redoNumber: 1 } }),
    ];
    const agents = producerPanelSeats(records).map((seat) => seat.agentId);
    expect(agents).toContain('grok');
    expect(agents).not.toContain('sol-low');
  });

  it('a failed consolidator, and a record with no execution, name nobody', () => {
    const records = [
      member('m1', 'm1', 'opus'),
      member('m2', 'm2', 'sol-low'),
      consolidator('c1', 'opus', ['m1', 'm2'], { status: 'failed' }),
      { ...consolidator('c2', 'opus', ['m1']), inputData: { panel: { role: 'consolidator' } } },
    ];
    expect(producerPanelSeats(records)).toEqual([]);
  });
});
