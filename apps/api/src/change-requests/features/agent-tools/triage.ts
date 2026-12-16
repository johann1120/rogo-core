// The design triage's run tools (model-step-tools 9.5): `triage_floors` — the depth floors and the
// level the gate holds a draft to (`activities/design-triage/floors.ts`) — and `area_files` — an
// area's files with each folder's policy file, paged (`code-map-driven-governance/read-scope.ts`),
// in place of the read scope the prompt carried inline. Presentation only.

import { z } from 'zod';

import { pageItems } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');

export const triageFloorsTool = crRunTool({
  name: 'triage_floors',
  description:
    "The depth floors the gate holds this triage to, computed by the gate's own functions: each " +
    "classified area's compiled rigor (what Rogo fills as `rigor`, the strictest over every " +
    'folder the area covers — reading `rigor:` in a YAML cannot give it), the floor the areas ' +
    'set and which areas set it; and, from the draft facts you pass, the floors they raise (a ' +
    'required analysis, a `migration` risk, a `one_way` decision: each `full`), whether your ' +
    '`depth` passes, the routing and the assurance level it would hoist (or the operator’s pin).',
  inputShape: {
    depth: z.enum(['minimal', 'full']).optional(),
    requiredAnalyses: z
      .array(z.object({ kind: z.string().min(1).max(80) }).loose())
      .max(50)
      .optional(),
    risks: z
      .array(z.object({ kind: z.string().min(1).max(80), location: z.string().max(300) }).loose())
      .max(100)
      .optional(),
    decisions: z
      .array(
        z.object({ title: z.string().max(300), reversibility: z.string().min(1).max(20) }).loose(),
      )
      .max(100)
      .optional(),
  },
  needs: ['triageFloors'],
  bind: (facts) => (input) => Promise.resolve(facts.triageFloors(input)),
});

export const areaFilesTool = crRunTool({
  name: 'area_files',
  description:
    'The files a functional area covers, with the folders it covers and each folder’s policy ' +
    'file, paged — build output left out. With no `area`, the change request’s own areas (all ' +
    'files when it has none yet); `prefix` keeps the files under one folder. A starting point, ' +
    'not a boundary: read anything else you need with `read_file`.',
  inputShape: {
    area: z.string().min(1).max(64).optional(),
    prefix: z.string().min(1).max(300).optional(),
    page: PAGE,
  },
  needs: ['areaFiles', 'responseLimit'],
  bind: (facts) => async (input) => {
    const listed = await facts.areaFiles({
      ...(typeof input['area'] === 'string' && { area: input['area'] }),
      ...(typeof input['prefix'] === 'string' && { prefix: input['prefix'] }),
    });
    // Whole paths per page: the folders and the counts on every page, the files paged.
    return pageItems(listed.files, {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      render: (piece) => ({
        areas: listed.areas,
        unscoped: listed.unscoped,
        folders: listed.folders,
        totalFiles: listed.files.length,
        excluded: listed.excluded,
        files: piece.items,
        next: piece.next,
      }),
    });
  },
});

export const triageRunTools = [triageFloorsTool, areaFilesTool];
