// A checked native plan files its areas, product work items and dependencies as one approved act.
// A confirmed act is pinned to its check and context; filing starts no intake.

import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';

import { registerApprovalExecutor } from '../../../platform/core/agent-approvals/executors.js';
import type { CatalogTool } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { personAct } from '../../../platform/features/agent-interface/act-tool.js';
import { catalogTool } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { getPlanFilingService } from '../../core/work/PlanFilingService.js';
import { productReply } from '../product/http-errors.js';
import { personOf } from './common.js';

const NAME = 'plan_file';

const DESCRIPTION =
  "File a plan into Rogo as one act, by the `checkId` of a clean `plan_grid_check` (no errors, `fit.status: checked`): creates its new product areas (with their descriptions and parents through repository alignment), creates each work item — or, where the plan names one on an `Existing:` line, replaces that work item’s text and areas — with its complete product area set with its \"Done when\" lines, functional areas and the phases' steps as its proposed approach, and writes the dependencies between them. Files the payload that check stored — never a grid you send. Refused when the check has errors, or the product or code map changed since it (STALE: check again), or an earlier version of the same plan file has open work items this one does not update, or a work item it updates already has a change request. A repeat returns what was filed. Starts no intake: each work item's intake is the person's next step. Always asks a person first.";

type Args = ReturnType<typeof inputs.plan_file.parse>;

const summaryOf = (args: Args, viewer: Viewer) =>
  productReply(() => getPlanFilingService().filingSummary(args.customerId, args.checkId, viewer));

function words(facts: Record<string, unknown> | undefined, args: Args): string {
  const fact = new Map(Object.entries(facts ?? {}));
  const title = fact.get('title');
  if (typeof title !== 'string') return `File plan check ${args.checkId}.`;
  const count = (key: string, one: string, many: string): string => {
    const n = Number(fact.get(key) ?? 0);
    return `${String(n)} ${n === 1 ? one : many}`;
  };
  const areas = fact.get('newFunctionalAreas');
  const named = Array.isArray(areas) ? areas.map(String) : [];
  const noun = named.length === 1 ? 'area' : 'areas';
  const added =
    named.length > 0
      ? `, ${String(named.length)} new functional ${noun} (${named.join(', ')})`
      : '';
  const updates = fact.get('updatedWorkItems');
  const replaced = (Array.isArray(updates) ? updates : []).map(
    (row: { displayNumber: string; title: string }) => `${row.displayNumber} "${row.title}"`,
  );
  const replaces =
    replaced.length === 0
      ? ''
      : ` Replaces the title, description, “Done when”, proposed approach and areas of ${replaced.join(', ')}.`;
  return `File plan ${title}: ${count('workItems', 'new work item', 'new work items')}, ${count('newProductAreas', 'new product area', 'new product areas')}${added}, ${count('dependencies', 'dependency', 'dependencies')}.${replaces}`;
}

const run = (caller: ToolCaller, args: Args, viewer: Viewer) =>
  productReply(() =>
    getPlanFilingService().file(args.customerId, args.checkId, personOf(caller), viewer),
  );

export function planActs(): { tool: CatalogTool; register: () => void }[] {
  const handle = personAct({
    name: NAME,
    input: inputs.plan_file,
    run,
    subjectOf: async (_caller, args, viewer: Viewer) => {
      const summary = await summaryOf(args, viewer);
      return { kind: 'project', id: summary.projectId };
    },
    gather: async (_caller, args, viewer: Viewer) => {
      const summary = await summaryOf(args, viewer);
      return {
        checkId: summary.checkId,
        title: summary.title,
        workItems: summary.workItems,
        updatedWorkItems: summary.updatedWorkItems,
        newProductAreas: summary.newProductAreas,
        newFunctionalAreas: summary.newFunctionalAreas,
        dependencies: summary.dependencies,
        contextDigest: summary.contextDigest,
      };
    },
    describe: (args, facts) => words(facts, args),
  });
  return [
    {
      tool: catalogTool(
        NAME,
        { effect: 'act', card: true, callers: 'any' },
        { description: DESCRIPTION, run, catalog: handle.catalog },
        inputs.plan_file,
      ),
      register: () => {
        registerApprovalExecutor(NAME, handle.executor);
      },
    },
  ];
}
