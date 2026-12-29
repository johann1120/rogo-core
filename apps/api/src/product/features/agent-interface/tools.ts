import { PRODUCT_READ_INPUTS as inputs } from '@rogo/api-schemas';
import type { ZodObject, z } from 'zod';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import {
  type CatalogTool,
  registerToolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { catalogTool } from '../../../platform/features/mcp/catalog-tool.js';
import { refusalOf } from '../../../platform/features/mcp/stateless-server.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getProductReadService } from '../../core/subjects/ProductReadService.js';
import { getPlanFilingService } from '../../core/work/PlanFilingService.js';
import { productErrorOf } from '../product/http-errors.js';
import { areaActs } from './area-acts.js';
import { argsOf, refOf } from './common.js';
import { contentActs } from './content-acts.js';
import { fileActs, fileReads } from './file-tools.js';
import { planActs } from './plan-acts.js';
import { recordActs } from './record-acts.js';
import { siteActs } from './site-acts.js';

const read = { effect: 'read' as const, card: false, callers: 'any' as const };
function readTool<S extends ZodObject>(
  name: string,
  entry: {
    description: string;
    run: (caller: ToolCaller, args: z.infer<S>, viewer: Viewer) => Promise<unknown>;
  },
  schema: S,
) {
  return catalogTool(name, read, entry, schema);
}
function reads(): CatalogTool[] {
  return [
    readTool(
      'product_tree',
      {
        description: 'The nested product area tree, ideas, unique work and delivery activity.',
        run: (_caller, args, viewer: Viewer) =>
          getProductReadService().tree(args.customerId, args.productId, viewer),
      },
      inputs.product_tree,
    ),
    readTool(
      'product_work_area_options',
      {
        description:
          'Existing product areas with stable ids, full paths and descriptions for a work draft. Suggest only these ids with short reasons; the person confirms the selection before creating or editing work.',
        run: (_caller, args, viewer: Viewer) =>
          getProductReadService().workAreaOptions(args.customerId, args.productId, viewer),
      },
      inputs.product_work_area_options,
    ),
    readTool(
      'explain_area',
      {
        description: 'Read an area, its content, descendant work and delivery.',
        run: (_caller, args, viewer: Viewer) =>
          getProductReadService().subject(args.customerId, 'area', args.areaId, viewer),
      },
      inputs.explain_area,
    ),
    readTool(
      'explain_idea',
      {
        description: 'Read an idea and all its captured context.',
        run: (_caller, args, viewer: Viewer) =>
          getProductReadService().subject(args.customerId, 'idea', args.ideaId, viewer),
      },
      inputs.explain_idea,
    ),
    readTool(
      'subject_read',
      {
        description:
          'Read a product, project, area or idea and its description, history, notes and files.',
        run: (_caller, args, viewer: Viewer) => {
          const ref = refOf(args);
          return getProductReadService().subject(args.customerId, ref.kind, ref.id, viewer);
        },
      },
      inputs.subject_read,
    ),
    readTool(
      'search_product',
      {
        description:
          'Find subjects by title, notes, documents or linked work reference, scoped to the customer.',
        run: async (_caller, args, viewer: Viewer) => {
          const rows = await getProductReadService().destinations(args.customerId, viewer);
          const found = [];
          const query = args.query.toLocaleLowerCase();
          for (const row of rows) {
            const page = await getProductReadService().subject(
              args.customerId,
              row.kind,
              row.id,
              viewer,
            );
            if (args.productId !== undefined && page.subject.productId !== args.productId) continue;
            const text = [
              row.label,
              page.description?.body,
              ...page.notes.map((note) => note.body),
              ...page.productWorkItems.flatMap((work) => [
                work.item.displayNumber,
                work.item.title,
              ]),
            ]
              .join(' ')
              .toLocaleLowerCase();
            if (text.includes(query)) found.push(row);
          }
          return found;
        },
      },
      inputs.search_product,
    ),
    // A plan written in Rogo's work units (_plans/plans-in-rogo-work-units.md, Phase 4).
    readTool(
      'plan_context',
      {
        description:
          "The repository's product and execution project, nested product area ids/paths/descriptions/open work, participating repositories, enforced mapping depth, published mappings and code-map revisions. Use this context for a version 2 plan's Product area definitions and each work item's Product areas links; repository functional areas are separate.",
        run: (_caller, args, viewer: Viewer) =>
          getPlanFilingService().context(args.customerId, args.repositoryId, viewer),
      },
      inputs.plan_context,
    ),
    readTool(
      'plan_grid_check',
      {
        description:
          'Check the whole text/path of a Rogo format: 2 plan: independent Product area definitions, standalone Work item sections with complete Product areas sets, and a grid with one row per phase. Rules validate scope, hierarchy, kind, criteria and dependencies; the model judges area reuse and work cohesion/deliverability. A work item section names its uploaded files on a `Files:` line, by id (file_upload gives each id); the check keeps them for 30 days, and filing attaches them. Multiple product area links never demand splitting by themselves. A clean stored check with fit.status: checked can be filed by plan_file. The fit judge is a model call; identical text and context reuse the kept check. Checks and context have versioned digests; old checks remain history.',
        run: (_caller, args, viewer: Viewer) => getPlanFilingService().check(args, viewer),
      },
      inputs.plan_grid_check,
    ),
    readTool(
      'plan_history',
      {
        description:
          'Read retained checks and filings for one plan path, with explicit format versions. Legacy payloads are history and cannot be filed by the native owner.',
        run: (_caller, args) =>
          getPlanFilingService().history(args.customerId, args.repositoryId, args.planPath),
      },
      inputs.plan_history,
    ),
  ];
}
async function ideaCaptureDestinations(customerId: string, viewer: Viewer) {
  const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
  return products.flatMap((product) =>
    product.projects.map((project) => ({
      label: `Idea in ${product.name} / ${project.name}`,
      args: { customerId, projectId: project.id },
      textArg: 'body',
      titleArg: 'title',
    })),
  );
}
async function noteCaptureDestinations(customerId: string, viewer: Viewer) {
  const rows = await getProductReadService().destinations(customerId, viewer);
  return rows.map((row) => ({
    label: `Note on ${row.label}`,
    args: { customerId, ...argsOf(row) },
    textArg: 'body',
  }));
}
const SITE_ONLY: ReadonlySet<string> = new Set([
  'site_file_attach',
  'site_file_detach',
  'site_note_add',
  'site_note_remove',
  'site_request_start',
  'site_request_hold',
  'site_request_resume',
  'site_request_cancel',
  'site_request_release',
  'site_request_close',
  'site_proposal_accept',
  'site_proposal_decline',
]);

function productActs() {
  return [
    ...recordActs(),
    ...areaActs(),
    ...contentActs(),
    ...fileActs(),
    ...planActs(),
    ...siteActs(),
  ];
}

export function registerProductToolset(questionTools: readonly CatalogTool[]) {
  const acts = productActs();
  const tools = [
    ...reads(),
    ...fileReads(),
    ...questionTools,
    ...acts.map((entry) => {
      if (entry.tool.name === 'product_work_edit' || SITE_ONLY.has(entry.tool.name))
        return { ...entry.tool, siteOnly: true };
      if (entry.tool.name === 'idea_capture')
        return { ...entry.tool, capture: { destinations: ideaCaptureDestinations } };
      if (entry.tool.name === 'note_add')
        return { ...entry.tool, capture: { destinations: noteCaptureDestinations } };
      return entry.tool;
    }),
  ];
  registerToolset({
    id: 'product',
    tools,
    errorOf: refusalOf((error) => {
      const mapped = productErrorOf(error);
      return mapped instanceof HttpError ? mapped : null;
    }),
  });
}

export function registerProductActExecutors() {
  for (const entry of productActs()) entry.register();
}
