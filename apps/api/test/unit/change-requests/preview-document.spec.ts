// `preview_document` (model-step-tools 3.2): the documents the submit would write for a draft —
// the design contract's own renderer on the run's gate context — with line numbers, every citable
// section and the names two sections share; nothing saved, a long answer paged.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import {
  createNullHost,
  getStructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';

import { type ReviseWorld, RUN, reviseEngine, reviseWorld, runContext } from './_revise-fixture.js';

const CTX = {} as SessionToolContext;

let world: ReviseWorld;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld();
});

afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});

interface Preview {
  kind: string;
  refused: string | null;
  documents: { path: string; lines: string[]; sections: { name: string }[]; repeated: string[] }[];
}

async function previewTool() {
  const contract = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
  const prepared = await reviseEngine(world).prepare(
    { contract, activityRole: 'designer' },
    createNullHost('full'),
    runContext(world, { stepParameters: { cycle: 1 } }),
  );
  const tool = prepared.session.sessionTools.tools.find((t) => t.name === 'preview_document');
  if (tool === undefined) throw new Error('no preview_document');
  return { tool, prepared };
}

describe('preview_document', () => {
  it('renders the draft with numbered lines and its sections, nothing saved', async () => {
    const { tool, prepared } = await previewTool();
    const before = structuredClone(world.store.activityRecords.get(RUN)?.outputData ?? null);
    const preview = (await tool.handler({ candidate: world.base }, CTX)) as Preview;
    expect(preview.kind).toBe('rendered');
    const design = preview.documents.find((doc) => doc.path.endsWith('/design/design.md'));
    expect(design?.lines[0]).toMatch(/^1: # /u);
    expect(design?.sections.map((section) => section.name)).toContain('Approach');
    expect(design?.repeated).toEqual([]);
    expect(world.store.activityRecords.get(RUN)?.outputData ?? null).toEqual(before);
    expect(prepared.session.state.submitted()).toBeUndefined();
  });

  it('names a heading two sections share', async () => {
    const { tool } = await previewTool();
    const approach = world.base['approach'] as Record<string, unknown>;
    const twice = {
      ...world.base,
      approach: {
        ...approach,
        narrative: `${String(approach['narrative'])}\n\n### Errors\n\nOne.\n\n### Errors\n\nTwo.`,
      },
    };
    const preview = (await tool.handler({ candidate: twice }, CTX)) as Preview;
    const design = preview.documents.find((doc) => doc.path.endsWith('/design/design.md'));
    expect(design?.repeated).toEqual(['Errors']);
  });

  it('a draft the schema refuses renders nothing, and says why', async () => {
    const { tool } = await previewTool();
    const preview = (await tool.handler({ candidate: { goals: 3 } }, CTX)) as { kind: string };
    expect(preview.kind).toBe('schema');
  });
});
