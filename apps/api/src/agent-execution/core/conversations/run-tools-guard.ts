import { z } from 'zod';
import {
  type CatalogTool,
  type Toolset,
  toolsets,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import { PeopleBook } from '../domain/model-redaction.js';
import {
  type IRogoTools,
  type RogoToolDescription,
  RogoToolRefused,
  type RogoToolSummary,
  type RogoToolsRun,
} from '../ports/RogoTools.port.js';
import {
  callGuarded,
  exposedShape,
  offeredToRun,
  type RunWay,
  ToolErrorForModel,
  ToolRefusedError,
} from './tool-guard.js';

interface Offered {
  readonly toolset: Toolset;
  readonly tool: CatalogTool;
}

const nameOf = ({ toolset, tool }: Offered): string => `${toolset.id}.${tool.name}`;

async function offered(way: RunWay): Promise<Offered[]> {
  const rows = toolsets().flatMap((toolset) => toolset.tools.map((tool) => ({ toolset, tool })));
  const refs = await offeredToRun(
    way,
    rows.map(({ toolset, tool }) => ({ toolset: toolset.id, tool })),
  );
  const names = new Set(refs.map((ref) => `${ref.toolset}.${ref.tool}`));
  return rows.filter((row) => names.has(nameOf(row)));
}

function named(rows: readonly Offered[], name: string): Offered {
  const found = rows.filter((row) => nameOf(row) === name || row.tool.name === name);
  const [only, ...more] = found;
  if (only === undefined) {
    throw new RogoToolRefused('UNKNOWN_TOOL', `No tool ${name}. rogo_tools lists them.`);
  }
  if (more.length > 0) {
    const names = found.map((row) => nameOf(row)).join(', ');
    throw new RogoToolRefused('UNKNOWN_TOOL', `${name} names more than one tool: ${names}.`);
  }
  return only;
}

const summaryOf = (row: Offered): RogoToolSummary => ({
  tool: nameOf(row),
  effect: row.tool.effect,
  says: row.tool.description.split(/(?<=[.!?])\s/, 1)[0] ?? row.tool.description,
});

async function wayOf(run: RogoToolsRun): Promise<RunWay> {
  const customerId =
    run.changeRequestId === null
      ? run.customerId
      : await getSubjectCustomers().of('changeRequestId', run.changeRequestId);
  if (customerId === null || customerId === '') {
    throw new RogoToolRefused('NOT_FOUND', 'This run belongs to no customer.');
  }
  return {
    way: 'run',
    runId: run.runId,
    changeRequestId: run.changeRequestId,
    customerId,
    readOnly: run.readOnly,
  };
}

export class CatalogRogoTools implements IRogoTools {
  async list(run: RogoToolsRun): Promise<readonly RogoToolSummary[]> {
    const rows = await offered(await wayOf(run));
    return rows.map((row) => summaryOf(row));
  }

  async describe(
    run: RogoToolsRun,
    names: readonly string[],
  ): Promise<readonly RogoToolDescription[]> {
    const way = await wayOf(run);
    const rows = await offered(way);
    return names.map((name) => {
      const row = named(rows, name);
      return {
        ...summaryOf(row),
        says: row.tool.description,
        input: z.toJSONSchema(z.object(exposedShape(row.toolset.id, row.tool, way)), {
          io: 'input',
          unrepresentable: 'any',
        }),
      };
    });
  }

  async call(run: RogoToolsRun, name: string, input: Record<string, unknown>): Promise<unknown> {
    const way = await wayOf(run);
    const { toolset, tool } = named(await offered(way), name);
    try {
      return await callGuarded(toolset, tool, input, { way, book: new PeopleBook(null) });
    } catch (error) {
      if (error instanceof ToolRefusedError) throw new RogoToolRefused(error.code, error.message);
      if (error instanceof ToolErrorForModel) throw new RogoToolRefused(error.code, error.says);
      throw error;
    }
  }
}
