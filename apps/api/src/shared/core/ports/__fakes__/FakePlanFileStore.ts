// In-memory IPlanFileStore, keyed by `crDocsDir`. Mirrors the disk store's
// validate-on-write, throws-on-missing-update contract exactly, so the
// port-contract spec runs unmodified against both. `seedInvalid` stands in
// for a malformed `plan.yaml` on disk — the fake has no text to corrupt, so
// it marks the slot unreadable directly.

import path from 'node:path';
import type { PlanFile } from '@rogo/api-schemas';
import { planFileSchema } from '@rogo/api-schemas';
import { stringify } from 'yaml';
import {
  getCrDocumentRetention,
  type ICrDocumentRetention,
} from '../../../../change-requests/core/ports/CrDocumentRetention.port.js';

import type { IPlanFileStore } from '../../../../change-requests/core/ports/PlanFileStore.port.js';

const INVALID = Symbol('invalid plan.yaml');

export class FakePlanFileStore implements IPlanFileStore {
  private readonly files = new Map<string, PlanFile | typeof INVALID>();

  constructor(
    private readonly documents: () => Pick<ICrDocumentRetention, 'write'> = getCrDocumentRetention,
  ) {}

  seedInvalid(crDocsDir: string): void {
    this.files.set(crDocsDir, INVALID);
  }

  clear(): void {
    this.files.clear();
  }

  read(_worktreePath: string, crDocsDir: string): Promise<PlanFile | null> {
    const entry = this.files.get(crDocsDir);
    if (entry === undefined || entry === INVALID) return Promise.resolve(null);
    return Promise.resolve(structuredClone(entry));
  }

  async write(
    worktreePath: string,
    crDocsDir: string,
    plan: PlanFile,
    changeRequestId: string,
  ): Promise<void> {
    planFileSchema.parse(plan);
    await this.documents().write({
      changeRequestId,
      activityRecordId: null,
      worktreePath,
      path: path.join(path.relative(worktreePath, crDocsDir), 'plan.yaml'),
      content: stringify(plan),
    });
    this.files.set(crDocsDir, structuredClone(plan));
  }

  async update(
    worktreePath: string,
    crDocsDir: string,
    mutate: (plan: PlanFile) => PlanFile,
    changeRequestId: string,
  ): Promise<PlanFile> {
    const current = await this.read(worktreePath, crDocsDir);
    if (current === null) {
      throw new Error(`plan.yaml missing or invalid under ${crDocsDir} — nothing to update`);
    }
    const next = mutate(current);
    await this.write(worktreePath, crDocsDir, next, changeRequestId);
    return next;
  }
}
