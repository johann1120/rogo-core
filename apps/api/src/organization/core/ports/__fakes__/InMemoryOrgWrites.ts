import { randomUUID } from 'node:crypto';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { InMemoryStore } from '../../../../shared/core/ports/__fakes__/store.js';
import {
  type IOrgWrites,
  OrgWriteError,
  type ProjectCreate,
  type ProjectRename,
  type WrittenProject,
} from '../OrgWrites.port.js';

export class InMemoryOrgWrites implements IOrgWrites {
  private readonly receipts = new Map<string, { digest: string; answer: WrittenProject }>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: Pick<InMemoryStore, 'products' | 'projects'>) {}
  createProject(input: ProjectCreate) {
    return this.write('create', input, () => {
      const product = this.store.products.get(input.productId);
      if (product?.customerId !== input.customerId)
        throw new OrgWriteError('NOT_FOUND', 'Product not found');
      if (
        [...this.store.projects.values()].some(
          (p) => p.productId === input.productId && p.name === input.name,
        )
      )
        throw new OrgWriteError('NAME_TAKEN', 'Project name is already used');
      const now = new Date();
      const id = randomUUID();
      this.store.projects.set(id, {
        id,
        productId: input.productId,
        name: input.name,
        version: 1,
        description: null,
        settings: {},
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      return {
        id,
        customerId: input.customerId,
        productId: input.productId,
        name: input.name,
        version: 1,
      };
    });
  }
  renameProject(input: ProjectRename) {
    return this.write('rename', input, () => {
      const project = this.store.projects.get(input.projectId);
      if (
        project === undefined ||
        this.store.products.get(project.productId)?.customerId !== input.customerId
      )
        throw new OrgWriteError('NOT_FOUND', 'Project not found');
      if ((project.version ?? 1) !== input.baseVersion)
        throw new OrgWriteError('STALE', 'Project changed');
      if (
        [...this.store.projects.values()].some(
          (p) => p.id !== project.id && p.productId === project.productId && p.name === input.name,
        )
      )
        throw new OrgWriteError('NAME_TAKEN', 'Project name is already used');
      const version = (project.version ?? 1) + 1;
      this.store.projects.set(project.id, {
        ...project,
        name: input.name,
        version,
        updatedAt: new Date(),
      });
      return {
        id: project.id,
        customerId: input.customerId,
        productId: project.productId,
        name: input.name,
        version,
      };
    });
  }
  private write(
    command: string,
    input: ProjectCreate | ProjectRename,
    change: () => WrittenProject,
  ): Promise<WrittenProject> {
    const result = this.tail.then(() => {
      const key = `${input.customerId}:${input.opId}`;
      const digest = sha256(canonicalJson({ command, input }));
      const receipt = this.receipts.get(key);
      if (receipt !== undefined) {
        if (receipt.digest !== digest)
          throw new OrgWriteError(
            'OP_MISMATCH',
            'Operation id was used with another project write',
          );
        return structuredClone(receipt.answer);
      }
      const answer = change();
      this.receipts.set(key, { digest, answer: structuredClone(answer) });
      return answer;
    });
    this.tail = result.catch(() => null);
    return result;
  }
}
