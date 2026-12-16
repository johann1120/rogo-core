// IPlanFileStore over the CR store (_plans/one-cr-store.md, 9.2, 9.3): the plan is the change
// request's latest revision of `<CR folder>/plan.yaml` in the store — read there, parsed and
// validated by `planFileSchema` on every call, never cached, so a write earlier in the same run is
// what the very next read sees. A write goes to the store first and then out to the worktree, whose
// `plan.yaml` is the export the developer agent reads (`ICrDocumentRetention.write`). Nothing here
// reads the worktree: a change request whose worktree is gone still answers with its plan.

import path from 'node:path';

import type { PlanFile } from '@rogo/api-schemas';
import { planFileSchema } from '@rogo/api-schemas';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import { getLogger } from '../../../logger.js';
import {
  getCrDocumentRetention,
  type ICrDocumentRetention,
} from '../ports/CrDocumentRetention.port.js';
import type { IPlanFileStore } from '../ports/PlanFileStore.port.js';
import {
  getProducedDocumentRepository,
  type IProducedDocumentRepository,
} from '../ports/ProducedDocumentRepository.port.js';
import { PLAN_FILE_YAML } from './layout.js';

export class CrStorePlanFileStore implements IPlanFileStore {
  constructor(
    private readonly documents: () => Pick<
      IProducedDocumentRepository,
      'latest'
    > = getProducedDocumentRepository,
    private readonly retention: () => Pick<ICrDocumentRetention, 'write'> = getCrDocumentRetention,
  ) {}

  async read(
    worktreePath: string,
    crDocsDir: string,
    changeRequestId: string,
  ): Promise<PlanFile | null> {
    const file = planPathOf(worktreePath, crDocsDir);
    let raw: string | null;
    try {
      const stored = await this.documents().latest(changeRequestId, file);
      raw = stored?.content ?? null;
    } catch (error) {
      getLogger().warn({ changeRequestId, path: file, err: error }, 'plan_file.read_failed');
      return null;
    }
    return raw === null ? null : parsePlanFile(raw, file);
  }

  async write(
    worktreePath: string,
    crDocsDir: string,
    plan: PlanFile,
    changeRequestId: string,
  ): Promise<void> {
    // Validated at the point of writing, same discipline as the renderer.
    planFileSchema.parse(plan);
    await this.retention().write({
      changeRequestId,
      activityRecordId: null,
      worktreePath,
      path: planPathOf(worktreePath, crDocsDir),
      content: stringifyYaml(plan),
    });
  }

  async update(
    worktreePath: string,
    crDocsDir: string,
    mutate: (plan: PlanFile) => PlanFile,
    changeRequestId: string,
  ): Promise<PlanFile> {
    const current = await this.read(worktreePath, crDocsDir, changeRequestId);
    if (current === null) {
      throw new Error(`plan.yaml missing or invalid under ${crDocsDir} — nothing to update`);
    }
    const next = mutate(current);
    await this.write(worktreePath, crDocsDir, next, changeRequestId);
    return next;
  }
}

// The plan file's text parsed and validated; null when it is not YAML or not a plan (logged, as
// every reader of the file has always taken it). `where` names it in the line.
export function parsePlanFile(raw: string, where: string): PlanFile | null {
  let obj: unknown;
  try {
    obj = parseYaml(raw);
  } catch (error) {
    getLogger().warn({ path: where, err: error }, 'plan_file.parse_failed');
    return null;
  }
  const result = planFileSchema.safeParse(obj);
  if (!result.success) {
    getLogger().warn({ path: where, err: result.error }, 'plan_file.validate_failed');
    return null;
  }
  return result.data;
}

// `<CR folder>/plan.yaml`, repository relative: `crDocsDir` may be absolute or relative to the
// worktree.
function planPathOf(worktreePath: string, crDocsDir: string): string {
  const folder = path.isAbsolute(crDocsDir) ? path.relative(worktreePath, crDocsDir) : crDocsDir;
  return path.posix.join(folder.split(path.sep).join('/'), PLAN_FILE_YAML);
}
